import { describe, expect, it } from 'vitest';
import type {
  CallArgs,
  HandlerRideRequest,
  HandlerUpdateRidePaymentMethodRequest,
  ModelRide,
  OperationDescriptor,
} from '@ride-hailing/api-client';
import {
  initialRiderLifecycleState,
  riderLifecycleReducer,
  type RiderLifecycleState,
} from '../src/features/ride/state';
import {
  applyDefaultPaymentMethod,
  canChangeRidePayment,
  canRetryRidePayment,
  defaultPaymentMethodId,
  isRidePaymentConflict,
  mergeRidePaymentFields,
  paymentMethodDetail,
  paymentMethodErrorReloadsList,
  paymentMethodFromApi,
  paymentMethodLabel,
  paymentMethodRequestBody,
  paymentMethodsFromResponse,
  paymentPatchFromRideMessage,
  paymentRetryErrorState,
  paymentStatusFromRide,
  publicPaymentFailureCode,
  resolveRequestPaymentPaymentMethod,
  resolveSelectedPaymentMethodId,
  ridePaymentCopy,
  ridePaymentExpectedVersion,
  ridePaymentVersion,
  type RiderPaymentMethodView,
} from '../src/features/payments/payments';
import { runSetDefaultPaymentMethod } from '../src/features/payments/defaultPaymentFlow';
import { RiderApi } from '../src/services/api';

describe('payment method metadata safety', () => {
  it('projects only safe display metadata and strips sensitive/unknown fields', () => {
    const method = paymentMethodFromApi({
      id: 'pm-1',
      method_type: 'card',
      brand: 'visa',
      last4: '4242',
      exp_month: 12,
      exp_year: 2030,
      created_at: '2026-12-28T00:00:00Z',
      card_number: '4111111111111111',
      cvv: '123',
      provider_token: 'tok_secret',
    });

    expect(method).toEqual({
      id: 'pm-1',
      methodType: 'card',
      brand: 'visa',
      last4: '4242',
      expMonth: 12,
      expYear: 2030,
      createdAt: '2026-12-28T00:00:00Z',
      isDefault: false,
    });
    expect(JSON.stringify(method)).not.toContain('4111111111111111');
    expect(JSON.stringify(method)).not.toContain('123');
    expect(JSON.stringify(method)).not.toContain('tok_secret');
  });

  it('reads is_default strictly from API booleans only', () => {
    expect(paymentMethodFromApi({ id: 'pm-true', is_default: true })?.isDefault).toBe(true);
    expect(paymentMethodFromApi({ id: 'pm-false', is_default: false })?.isDefault).toBe(false);
    expect(paymentMethodFromApi({ id: 'pm-missing' })?.isDefault).toBe(false);
    expect(paymentMethodFromApi({ id: 'pm-string', is_default: 'true' } as never)?.isDefault).toBe(false);
    expect(paymentMethodFromApi({ id: 'pm-one', is_default: 1 } as never)?.isDefault).toBe(false);
    const list = paymentMethodsFromResponse({
      payment_methods: [
        { id: 'pm-1', method_type: 'card', is_default: true, provider_token: 'secret' },
        { id: 'pm-2', method_type: 'card', is_default: 'yes' },
      ],
    });
    expect(list.map((method) => [method.id, method.isDefault])).toEqual([
      ['pm-1', true],
      ['pm-2', false],
    ]);
    expect(JSON.stringify(list)).not.toContain('secret');
  });

  it('drops malformed rows and non-array responses without inventing methods', () => {
    expect(paymentMethodsFromResponse(null)).toEqual([]);
    expect(paymentMethodsFromResponse({ payment_methods: 'nope' })).toEqual([]);
    const methods = paymentMethodsFromResponse({
      payment_methods: [
        { id: 'pm-1', method_type: 'wallet', brand: 'wallet', last4: '', exp_month: null, exp_year: null, created_at: 't' },
        { id: '   ', method_type: 'card' },
        null,
        'nope',
      ],
    });
    expect(methods.map((method) => method.id)).toEqual(['pm-1']);
    expect(paymentMethodFromApi({ id: 'pm-2', method_type: 'card', exp_month: '12' })?.expMonth).toBeNull();
  });

  it('formats labels/details from API data only and never fakes missing values', () => {
    const card = paymentMethodFromApi({
      id: 'pm-1', method_type: 'card', brand: 'visa', last4: '4242',
      exp_month: 3, exp_year: 2030, created_at: 't',
    })!;
    expect(paymentMethodLabel(card)).toBe('Visa ending in 4242');
    expect(paymentMethodDetail(card)).toBe('Card · Expires 03/2030');

    const wallet = paymentMethodFromApi({
      id: 'pm-2', method_type: 'wallet', brand: '', last4: '12ab', exp_month: null, exp_year: null, created_at: 't',
    })!;
    expect(paymentMethodLabel(wallet)).toBe('Wallet');
    expect(paymentMethodLabel(wallet)).not.toContain('12ab');
    expect(paymentMethodDetail(wallet)).toBe('Wallet');

    const blank = paymentMethodFromApi({ id: 'pm-3', method_type: '', brand: '', last4: '', created_at: 't' })!;
    expect(paymentMethodLabel(blank)).toBe('Payment method');
    expect(paymentMethodDetail(blank)).toBeUndefined();
  });

  it('builds create bodies with safe fields only and omits empty optionals', () => {
    expect(paymentMethodRequestBody({
      methodType: ' CARD ',
      brand: ' visa ',
      last4: '4242',
      expMonth: '12',
      expYear: '2030',
      card_number: '4111111111111111',
      cvv: '123',
    } as never)).toEqual({
      method_type: 'card',
      brand: 'visa',
      last4: '4242',
      exp_month: 12,
      exp_year: 2030,
    });
    expect(paymentMethodRequestBody({
      methodType: 'wallet',
      brand: '',
      last4: '',
      expMonth: 'soon',
      expYear: 'later',
    })).toEqual({ method_type: 'wallet' });
  });

  it('resolves selection only while the method still exists', () => {
    const methods = paymentMethodsFromResponse({
      payment_methods: [{ id: 'pm-1', method_type: 'card', brand: 'visa', last4: '4242', exp_month: 1, exp_year: 2030, created_at: 't' }],
    });
    expect(resolveSelectedPaymentMethodId(methods, 'pm-1')).toBe('pm-1');
    expect(resolveSelectedPaymentMethodId(methods, 'pm-deleted')).toBeUndefined();
    expect(resolveSelectedPaymentMethodId(methods, undefined)).toBeUndefined();
    expect(resolveSelectedPaymentMethodId(methods, '')).toBeUndefined();
  });
});

function methodView(
  id: string,
  isDefault: boolean,
  extra: Partial<RiderPaymentMethodView> = {},
): RiderPaymentMethodView {
  return {
    id,
    methodType: 'card',
    brand: 'visa',
    last4: '4242',
    expMonth: 12,
    expYear: 2030,
    createdAt: '2026-12-28T00:00:00Z',
    isDefault,
    ...extra,
  };
}

describe('payment default selection and request preselect', () => {
  it('identifies the single server-confirmed default or none', () => {
    const none = [methodView('pm-1', false), methodView('pm-2', false)];
    expect(defaultPaymentMethodId(none)).toBeUndefined();
    expect(defaultPaymentMethodId([])).toBeUndefined();
    const methods = [methodView('pm-1', false), methodView('pm-2', true)];
    expect(defaultPaymentMethodId(methods)).toBe('pm-2');
  });

  it('resolves auto/none/method selections without fabricating a default', () => {
    const noDefault = [methodView('pm-1', false)];
    const withDefault = [methodView('pm-1', false), methodView('pm-2', true)];

    expect(resolveRequestPaymentPaymentMethod(noDefault, { kind: 'auto' })).toBeUndefined();
    expect(resolveRequestPaymentPaymentMethod(withDefault, { kind: 'auto' })).toBe('pm-2');
    expect(resolveRequestPaymentPaymentMethod(withDefault)).toBe('pm-2');

    // Explicit none stays none even when a default exists.
    expect(resolveRequestPaymentPaymentMethod(withDefault, { kind: 'none' })).toBeUndefined();

    // Explicit method is kept while it exists, including the non-default one.
    expect(resolveRequestPaymentPaymentMethod(withDefault, { kind: 'method', id: 'pm-1' }))
      .toBe('pm-1');
    // Deleted explicit method falls back to auto (default or none).
    expect(resolveRequestPaymentPaymentMethod(withDefault, { kind: 'method', id: 'pm-gone' }))
      .toBe('pm-2');
    expect(resolveRequestPaymentPaymentMethod(noDefault, { kind: 'method', id: 'pm-gone' }))
      .toBeUndefined();
    expect(resolveRequestPaymentPaymentMethod(withDefault, { kind: 'method', id: '' }))
      .toBe('pm-2');
  });

  it('reflects default changes for auto selection while preserving explicit choices', () => {
    const initial = [methodView('pm-1', true), methodView('pm-2', false)];
    const changed = applyDefaultPaymentMethod(initial, methodView('pm-2', true));
    expect(changed.map((method) => [method.id, method.isDefault])).toEqual([
      ['pm-1', false],
      ['pm-2', true],
    ]);
    expect(resolveRequestPaymentPaymentMethod(changed, { kind: 'auto' })).toBe('pm-2');
    expect(resolveRequestPaymentPaymentMethod(changed, { kind: 'none' })).toBeUndefined();
    expect(resolveRequestPaymentPaymentMethod(changed, { kind: 'method', id: 'pm-1' })).toBe('pm-1');

    // A server reply with is_default false never invents a marker or clears others.
    const unchanged = applyDefaultPaymentMethod(initial, methodView('pm-2', false));
    expect(unchanged.map((method) => [method.id, method.isDefault])).toEqual([
      ['pm-1', true],
      ['pm-2', false],
    ]);
  });

  it('classifies only 404/409 default failures as stale-list reloads', () => {
    expect(paymentMethodErrorReloadsList({ status: 404, message: 'not found' })).toBe(true);
    expect(paymentMethodErrorReloadsList({ status: 409, message: 'conflict' })).toBe(true);
    expect(paymentMethodErrorReloadsList({ status: 500, message: 'boom' })).toBe(false);
    expect(paymentMethodErrorReloadsList({ status: 422, message: 'bad' })).toBe(false);
    expect(paymentMethodErrorReloadsList(null)).toBe(false);
  });

  it('runs the default action only from the server reply and reloads on 404/409', async () => {
    const updated = await runSetDefaultPaymentMethod('pm-2', {
      setDefault: async () => ({
        message: 'ok',
        payment_method: {
          id: 'pm-2',
          method_type: 'card',
          brand: 'visa',
          last4: '4242',
          exp_month: 12,
          exp_year: 2030,
          created_at: 't',
          is_default: true,
        },
      }),
      failureFrom: () => ({ message: 'unexpected' }),
      isCurrent: () => true,
    });
    expect(updated).toEqual({
      kind: 'updated',
      method: methodView('pm-2', true, {
        createdAt: 't',
        last4: '4242',
      }),
    });

    const malformed = await runSetDefaultPaymentMethod('pm-2', {
      setDefault: async () => ({ message: 'ok', payment_method: { id: 'pm-other' } } as never),
      failureFrom: () => ({ message: 'unexpected' }),
      isCurrent: () => true,
    });
    expect(malformed).toEqual({ kind: 'reload' });

    const missing = await runSetDefaultPaymentMethod('pm-2', {
      setDefault: async () => {
        throw { status: 404, code: 'NOT_FOUND', message: 'Payment method not found.' };
      },
      failureFrom: (error) => error as { status: number; message: string },
      isCurrent: () => true,
    });
    expect(missing).toEqual({ kind: 'reload', message: 'Payment method not found.' });

    const conflict = await runSetDefaultPaymentMethod('pm-2', {
      setDefault: async () => {
        throw { status: 409, code: 'CONFLICT', message: 'Payment methods changed.' };
      },
      failureFrom: (error) => error as { status: number; message: string },
      isCurrent: () => true,
    });
    expect(conflict).toEqual({ kind: 'reload', message: 'Payment methods changed.' });

    const failed = await runSetDefaultPaymentMethod('pm-2', {
      setDefault: async () => {
        throw { status: 500, code: 'INTERNAL', message: 'Payment default failed.' };
      },
      failureFrom: (error) => error as { status: number; message: string },
      isCurrent: () => true,
    });
    expect(failed).toEqual({ kind: 'failed', message: 'Payment default failed.' });

    const stale = await runSetDefaultPaymentMethod('pm-2', {
      setDefault: async () => ({
        message: 'ok',
        payment_method: {
          id: 'pm-2',
          method_type: 'card',
          brand: 'visa',
          last4: '4242',
          exp_month: 12,
          exp_year: 2030,
          created_at: 't',
          is_default: true,
        },
      }),
      failureFrom: () => ({ message: 'unexpected' }),
      isCurrent: () => false,
    });
    expect(stale).toEqual({ kind: 'stale' });
  });
});

describe('ride payment status mapping', () => {
  it('renders API payment status honestly and maps only fixed failure codes', () => {
    expect(paymentStatusFromRide({ id: 'r1', payment_status: 'pending', payment_method_id: 'pm-1' } as ModelRide))
      .toEqual({ status: 'pending', methodId: 'pm-1' });
    expect(paymentStatusFromRide({ id: 'r1', payment_status: 'paid' } as ModelRide))
      .toEqual({ status: 'paid' });
    expect(paymentStatusFromRide({ id: 'r1' } as ModelRide)).toEqual({ status: 'unknown' });

    const failed = paymentStatusFromRide({
      id: 'r1', payment_status: 'failed', payment_failure_reason: 'card_declined',
    } as ModelRide);
    expect(ridePaymentCopy(failed)).toEqual({
      statusLabel: 'Payment failed',
      failed: true,
      failureLabel: 'Card declined',
    });

    const raw = paymentStatusFromRide({
      id: 'r1', payment_status: 'failed', payment_failure_reason: 'raw provider secret text',
    } as ModelRide);
    expect(raw.failureCode).toBeUndefined();
    const copy = ridePaymentCopy(raw);
    expect(copy.failureLabel).toBe('Payment could not be completed');
    expect(copy.failureLabel).not.toContain('raw provider');

    expect(publicPaymentFailureCode('payment_failed')).toBe('payment_failed');
    expect(publicPaymentFailureCode('unknown_code')).toBeUndefined();
    expect(ridePaymentCopy({ status: 'paid' })).toEqual({ statusLabel: 'Paid', failed: false });
    expect(ridePaymentCopy({ status: 'unknown' })).toEqual({ statusLabel: 'Not reported', failed: false });
  });

  it('allows changes only in the server window and retries only completed non-paid rides with a method', () => {
    for (const status of ['pending', 'accepted', 'driver_arrived', 'in_progress']) {
      expect(canChangeRidePayment(status, 'pending')).toBe(true);
    }
    // Resolved API rule: completed rides cannot switch payment method at all.
    expect(canChangeRidePayment('completed', 'pending')).toBe(false);
    expect(canChangeRidePayment('completed', 'failed')).toBe(false);
    expect(canChangeRidePayment('completed', 'paid')).toBe(false);
    expect(canChangeRidePayment('cancelled', 'pending')).toBe(false);
    expect(canChangeRidePayment(undefined, 'pending')).toBe(false);

    expect(canRetryRidePayment('completed', { status: 'failed', methodId: 'pm-1' })).toBe(true);
    expect(canRetryRidePayment('completed', { status: 'pending', methodId: 'pm-1' })).toBe(true);
    expect(canRetryRidePayment('completed', { status: 'paid', methodId: 'pm-1' })).toBe(false);
    expect(canRetryRidePayment('completed', { status: 'failed' })).toBe(false);
    expect(canRetryRidePayment('in_progress', { status: 'failed', methodId: 'pm-1' })).toBe(false);
  });

  it('marks only PAYMENT_UNAVAILABLE as non-retryable while preserving the API message', () => {
    expect(paymentRetryErrorState({
      code: 'PAYMENT_UNAVAILABLE',
      message: 'No payment processor is configured.',
    })).toEqual({
      message: 'No payment processor is configured.',
      nonRetryable: true,
    });
    expect(paymentRetryErrorState({
      code: 'CONFLICT',
      message: 'Ride already has an active payment attempt.',
    })).toEqual({
      message: 'Ride already has an active payment attempt.',
      nonRetryable: false,
    });
    expect(paymentRetryErrorState({
      code: 'INTERNAL',
      message: 'failed to create payment attempt',
    }).nonRetryable).toBe(false);
  });

  it('reads additive payment fields from completion messages and merges only payment fields', () => {
    expect(paymentPatchFromRideMessage({
      type: 'ride.updated',
      ride_id: 'r1',
      status: 'completed',
      payment_status: 'failed',
    })).toEqual({ payment_status: 'failed' });
    expect(paymentPatchFromRideMessage({
      type: 'ride.updated',
      ride: { payment_status: 'paid' },
    })).toEqual({ payment_status: 'paid' });
    expect(paymentPatchFromRideMessage({
      type: 'ride.updated',
      ride_id: 'r1',
      payment_status: 'bogus',
    } as unknown as Parameters<typeof paymentPatchFromRideMessage>[0])).toBeUndefined();

    const current = {
      id: 'r1',
      status: 'completed',
      payment_method_id: 'pm-1',
      payment_status: 'failed',
      payment_failure_reason: 'card_declined',
      total_fare: 12,
    } as ModelRide;
    const merged = mergeRidePaymentFields(current, {
      id: 'r1',
      status: 'in_progress',
      payment_method_id: null,
      payment_status: 'pending',
    } as ModelRide);
    expect(merged).toMatchObject({
      status: 'completed',
      total_fare: 12,
      payment_method_id: null,
      payment_status: 'pending',
    });
    expect(mergeRidePaymentFields(current, { id: 'r2', payment_status: 'paid' } as ModelRide)).toBe(current);

    const versioned = mergeRidePaymentFields(
      { ...current, version: 2 } as ModelRide,
      { id: 'r1', payment_status: 'paid', version: 3 } as ModelRide,
    );
    expect(versioned.version).toBe(3);
    const staleResponse = mergeRidePaymentFields(
      { ...current, version: 5, payment_status: 'paid', payment_method_id: 'pm-new' } as ModelRide,
      { id: 'r1', payment_status: 'failed', payment_method_id: 'pm-old', version: 4 } as ModelRide,
    );
    expect(staleResponse).toMatchObject({
      version: 5,
      payment_status: 'paid',
      payment_method_id: 'pm-new',
    });
    const malformedVersion = mergeRidePaymentFields(
      { ...current, version: 2 } as ModelRide,
      { id: 'r1', version: 'four' } as never,
    );
    expect(malformedVersion.version).toBe(2);
    expect(paymentPatchFromRideMessage({
      type: 'ride.updated',
      ride_id: 'r1',
      version: 5,
    })).toEqual({ version: 5 });
  });

  it('tracks ride payment versions and classifies only the payment-method conflict wording', () => {
    const ride = { id: 'r1', version: 4 } as ModelRide;
    expect(ridePaymentVersion(ride)).toBe(4);
    expect(ridePaymentExpectedVersion(ride)).toBe(4);
    expect(ridePaymentExpectedVersion({ id: 'r1', version: 0 } as ModelRide)).toBeUndefined();
    expect(ridePaymentExpectedVersion({ id: 'r1', version: -1 } as ModelRide)).toBeUndefined();
    expect(isRidePaymentConflict({
      status: 409,
      code: 'CONFLICT',
      message: 'payment method can no longer be changed',
    })).toBe(true);
    expect(isRidePaymentConflict({
      status: 409,
      code: 'CONFLICT',
      message: 'ride payment method was modified; refresh and retry',
    })).toBe(true);
    expect(isRidePaymentConflict({
      status: 409,
      code: 'CONFLICT',
      message: 'payment cannot be retried',
    })).toBe(false);
    expect(isRidePaymentConflict({
      status: 409,
      code: 'IDEMPOTENCY_KEY_REUSED',
      message: 'payment method can no longer be changed',
    })).toBe(false);
  });
});

describe('rider payment API facade and idempotency', () => {
  it('uses generated operations for explicit Cash/saved create and update bodies, attempts, and defaults', async () => {
    class RecordingApi extends RiderApi {
      readonly calls: Array<{ id: string; args: CallArgs }> = [];
      override async call<T>(operation: OperationDescriptor<T>, args: CallArgs = {}): Promise<T> {
        this.calls.push({ id: operation.id, args });
        return {} as T;
      }
    }
    const api = new RecordingApi();
    const pickup = { lat: 1, lng: 2 };
    const dropoff = { lat: 3, lng: 4 };
    const baseRide = {
      pickup_lat: pickup.lat,
      pickup_lng: pickup.lng,
      dropoff_lat: dropoff.lat,
      dropoff_lng: dropoff.lng,
    };
    const cashRideBody: HandlerRideRequest = { ...baseRide, payment_method_type: 'cash' };
    const savedRideBody: HandlerRideRequest = { ...baseRide, payment_method_id: 'pm-1' };
    const cashUpdateBody: HandlerUpdateRidePaymentMethodRequest = {
      payment_method_type: 'cash',
    };
    const savedUpdateBody: HandlerUpdateRidePaymentMethodRequest = {
      payment_method_id: 'pm-1',
    };

    await api.paymentMethods();
    await api.addPaymentMethod({ method_type: 'card', brand: 'visa', last4: '4242', exp_month: 12, exp_year: 2030 });
    await api.deletePaymentMethod('pm-1');
    await api.updateRidePaymentMethod('ride-1', { kind: 'method', id: 'pm-1' });
    await api.updateRidePaymentMethod('ride-1', { kind: 'cash' });
    await api.updateRidePaymentMethod('ride-1', { kind: 'method', id: 'pm-1' }, 3);
    await api.updateRidePaymentMethod('ride-1', {
      payment_method_type: 'cash',
      expected_version: 5,
    });
    await api.retryRidePayment('ride-1', 'retry-key');
    await api.requestRide({ pickup, dropoff, paymentMethodId: 'pm-1' }, 'request-key');
    await api.requestRide({ pickup, dropoff, paymentMethodType: 'cash' }, 'request-key-2');
    await api.setDefaultPaymentMethod('pm-1');
    await api.setDefaultPaymentMethod('pm-2', 'default-key');

    expect(api.calls.map((call) => call.id)).toEqual([
      'getRiderPaymentMethods',
      'postRiderPaymentMethods',
      'deleteRiderPaymentMethodsById',
      'putRidesByIdPayment',
      'putRidesByIdPayment',
      'putRidesByIdPayment',
      'putRidesByIdPayment',
      'postRidesByIdPaymentAttempts',
      'postRides',
      'postRides',
      'putRiderPaymentMethodsByIdDefault',
      'putRiderPaymentMethodsByIdDefault',
    ]);
    expect(api.calls[0]?.args).toEqual({});
    expect(api.calls[1]?.args).toEqual({
      body: {
        method_type: 'card', brand: 'visa', last4: '4242', exp_month: 12, exp_year: 2030,
      },
      headers: { 'Idempotency-Key': expect.any(String) },
    });
    expect(api.calls[2]?.args).toEqual({
      path: { id: 'pm-1' },
      headers: { 'Idempotency-Key': expect.any(String) },
    });
    expect(api.calls[3]?.args).toEqual({
      body: savedUpdateBody,
      path: { id: 'ride-1' },
      headers: { 'Idempotency-Key': expect.any(String) },
    });
    expect(api.calls[4]?.args).toEqual({
      body: cashUpdateBody,
      path: { id: 'ride-1' },
      headers: { 'Idempotency-Key': expect.any(String) },
    });
    expect(api.calls[5]?.args).toEqual({
      body: { payment_method_id: 'pm-1', expected_version: 3 },
      path: { id: 'ride-1' },
      headers: { 'Idempotency-Key': expect.any(String) },
    });
    expect(api.calls[6]?.args).toEqual({
      body: { payment_method_type: 'cash', expected_version: 5 },
      path: { id: 'ride-1' },
      headers: { 'Idempotency-Key': expect.any(String) },
    });
    expect(api.calls[7]?.args).toEqual({
      path: { id: 'ride-1' },
      headers: { 'Idempotency-Key': 'retry-key' },
    });
    expect(api.calls[8]?.args).toEqual({
      body: savedRideBody,
      headers: { 'Idempotency-Key': 'request-key' },
    });
    expect(api.calls[9]?.args).toEqual({
      body: cashRideBody,
      headers: { 'Idempotency-Key': 'request-key-2' },
    });
    expect(Object.keys(api.calls[8]?.args.body as object)).not.toContain('payment_method_type');
    expect(Object.keys(api.calls[9]?.args.body as object)).not.toContain('payment_method_id');
    expect(Object.keys(api.calls[3]?.args.body as object)).not.toContain('payment_method_type');
    expect(Object.keys(api.calls[4]?.args.body as object)).not.toContain('payment_method_id');
    // Attempts never invent expected_version.
    expect(api.calls[7]?.args.body).toBeUndefined();
    // Default action is a no-body PUT with an always-present Idempotency-Key.
    expect(api.calls[10]?.args).toEqual({
      path: { id: 'pm-1' },
      headers: { 'Idempotency-Key': expect.any(String) },
    });
    expect(api.calls[11]?.args).toEqual({
      path: { id: 'pm-2' },
      headers: { 'Idempotency-Key': 'default-key' },
    });
    expect('body' in (api.calls[10]?.args ?? {})).toBe(false);
    expect('body' in (api.calls[11]?.args ?? {})).toBe(false);
  });

  it('rejects omitted, mixed, blank, null, and non-Cash selections without issuing calls', async () => {
    class RecordingApi extends RiderApi {
      readonly calls: Array<{ id: string; args: CallArgs }> = [];
      override async call<T>(operation: OperationDescriptor<T>, args: CallArgs = {}): Promise<T> {
        this.calls.push({ id: operation.id, args });
        return {} as T;
      }
    }
    const api = new RecordingApi();
    const pickup = { lat: 1, lng: 2 };
    const dropoff = { lat: 3, lng: 4 };

    await expect(api.updateRidePaymentMethod('ride-1', null as never)).rejects.toThrow(TypeError);
    await expect(api.updateRidePaymentMethod('ride-1', { kind: 'method', id: '   ' }))
      .rejects.toThrow(TypeError);
    await expect(api.updateRidePaymentMethod('ride-1', {
      payment_method_type: 'cash',
      payment_method_id: 'pm-1',
    } as never)).rejects.toThrow(TypeError);
    await expect(api.updateRidePaymentMethod('ride-1', {
      payment_method_type: 'card',
    } as never)).rejects.toThrow(TypeError);
    await expect(api.requestRide({ pickup, dropoff } as never, 'key-1'))
      .rejects.toThrow(TypeError);
    await expect(api.requestRide({ pickup, dropoff, paymentMethodId: '   ' }, 'key-2'))
      .rejects.toThrow(TypeError);
    await expect(api.requestRide({
      pickup,
      dropoff,
      paymentMethodType: 'cash',
      paymentMethodId: 'pm-1',
    } as never, 'key-3')).rejects.toThrow(TypeError);
    expect(api.calls).toHaveLength(0);
  });
});

function makeRide(id: string, status: string, extra: Partial<ModelRide> = {}): ModelRide {
  return {
    id,
    rider_id: 'rider-1',
    status,
    pickup_lat: 9.93,
    pickup_lng: -84.08,
    dropoff_lat: 9.94,
    dropoff_lng: -84.09,
    ...extra,
  } as unknown as ModelRide;
}

function activeState(
  id = 'ride-1',
  status = 'accepted',
  extra: Partial<ModelRide> = {},
): RiderLifecycleState {
  let state = initialRiderLifecycleState('home');
  state = riderLifecycleReducer(state, {
    type: 'rideCreated',
    ride: makeRide(id, status, extra),
    stops: [],
  });
  return state;
}

describe('rider lifecycle payment recovery state', () => {
  it('tracks busy/errors per request and ignores stale responses', () => {
    let state = activeState('ride-1', 'accepted', { payment_status: 'pending' });
    state = riderLifecycleReducer(state, { type: 'paymentStarted', rideId: 'ride-1', requestId: 1 });
    expect(state.paymentBusy).toBe(true);
    expect(state.paymentRequestId).toBe(1);

    const staleFailure = riderLifecycleReducer(state, {
      type: 'paymentFailed',
      rideId: 'ride-1',
      requestId: 0,
      kind: 'change',
      message: 'stale',
    });
    expect(staleFailure).toBe(state);

    const failed = riderLifecycleReducer(state, {
      type: 'paymentFailed',
      rideId: 'ride-1',
      requestId: 1,
      kind: 'change',
      message: 'Ride payment is locked.',
    });
    expect(failed).toMatchObject({
      paymentBusy: false,
      paymentError: 'Ride payment is locked.',
      paymentErrorKind: 'change',
      paymentRetryNonRetryable: false,
    });

    let retry = riderLifecycleReducer(failed, {
      type: 'paymentStarted', rideId: 'ride-1', requestId: 2,
    });
    expect(retry.paymentError).toBeUndefined();
    retry = riderLifecycleReducer(retry, {
      type: 'paymentFailed',
      rideId: 'ride-1',
      requestId: 2,
      kind: 'retry',
      message: 'No payment processor is configured.',
      nonRetryable: true,
    });
    expect(retry).toMatchObject({
      paymentBusy: false,
      paymentError: 'No payment processor is configured.',
      paymentErrorKind: 'retry',
      paymentRetryNonRetryable: true,
    });

    const next = riderLifecycleReducer(retry, {
      type: 'paymentStarted', rideId: 'ride-1', requestId: 3,
    });
    expect(next.paymentRetryNonRetryable).toBe(false);
    expect(next.paymentError).toBeUndefined();
  });

  it('updates payment fields only from the matching response and never older ride/receipt state', () => {
    let state = activeState('ride-1', 'in_progress', {
      payment_status: 'pending',
      payment_method_id: 'pm-1',
      driver_id: 'driver-1',
    });
    state = riderLifecycleReducer(state, { type: 'paymentStarted', rideId: 'ride-1', requestId: 4 });
    const updated = riderLifecycleReducer(state, {
      type: 'paymentSucceeded',
      rideId: 'ride-1',
      requestId: 4,
      ride: makeRide('ride-1', 'in_progress', {
        payment_method_id: null,
        payment_status: 'pending',
      }),
    });
    expect(updated.paymentBusy).toBe(false);
    expect(updated.ride).toMatchObject({
      id: 'ride-1',
      status: 'in_progress',
      driver_id: 'driver-1',
      payment_method_id: null,
      payment_status: 'pending',
    });

    // A stale response for the previous request or another ride is ignored.
    const staleRequest = riderLifecycleReducer(updated, {
      type: 'paymentStarted', rideId: 'ride-1', requestId: 5,
    });
    const stale = riderLifecycleReducer(staleRequest, {
      type: 'paymentSucceeded',
      rideId: 'ride-1',
      requestId: 4,
      ride: makeRide('ride-1', 'in_progress', { payment_status: 'paid' }),
    });
    expect(stale).toBe(staleRequest);

    const mismatchedResponse = riderLifecycleReducer(staleRequest, {
      type: 'paymentSucceeded',
      rideId: 'ride-1',
      requestId: 5,
      ride: makeRide('ride-2', 'in_progress', { payment_status: 'paid' }),
    });
    expect(mismatchedResponse).toBe(staleRequest);

    const nextRide = riderLifecycleReducer(updated, {
      type: 'rideCreated',
      ride: makeRide('ride-2', 'pending'),
      stops: [],
    });
    const late = riderLifecycleReducer(nextRide, {
      type: 'paymentSucceeded',
      rideId: 'ride-1',
      requestId: 4,
      ride: makeRide('ride-1', 'in_progress', { payment_status: 'paid' }),
    });
    expect(late).toBe(nextRide);
    expect(late.ride?.id).toBe('ride-2');
  });

  it('reflects a declined attempt outcome and additive completion payment status on the receipt', () => {
    let state = activeState('ride-1', 'in_progress', {
      payment_status: 'pending',
      payment_method_id: 'pm-1',
    });
    state = riderLifecycleReducer(state, {
      type: 'paymentStarted', rideId: 'ride-1', requestId: 1,
    });
    state = riderLifecycleReducer(state, {
      type: 'paymentSucceeded',
      rideId: 'ride-1',
      requestId: 1,
      ride: makeRide('ride-1', 'in_progress', {
        payment_status: 'failed',
        payment_method_id: 'pm-1',
        payment_failure_reason: 'card_declined',
      }),
    });
    expect(paymentStatusFromRide(state.ride)).toEqual({
      status: 'failed',
      methodId: 'pm-1',
      failureCode: 'card_declined',
    });

    const completed = riderLifecycleReducer(state, {
      type: 'rideUpdated',
      message: {
        type: 'ride.updated',
        ride_id: 'ride-1',
        status: 'completed',
        payment_status: 'pending',
      },
    });
    expect(completed.stage).toBe('receipt');
    expect(completed.rideStatus).toBe('completed');
    expect(completed.ride?.payment_status).toBe('pending');

    // A status-less legacy payment patch must not mutate a completed terminal
    // ride; a real completion frame can still carry the additive paid status.
    const legacyLate = riderLifecycleReducer(completed, {
      type: 'rideUpdated',
      message: { type: 'ride.updated', ride_id: 'ride-1', payment_status: 'paid' },
    });
    expect(legacyLate).toBe(completed);
    expect(legacyLate.ride?.payment_status).toBe('pending');

    const paid = riderLifecycleReducer(completed, {
      type: 'rideUpdated',
      message: { type: 'ride.updated', ride_id: 'ride-1', status: 'completed', payment_status: 'paid' },
    });
    expect(paid.ride?.payment_status).toBe('paid');
    expect(paymentStatusFromRide(paid.ride).status).toBe('paid');
  });

  it('tracks confirmed ride versions on payment success and conflict retry state', () => {
    let state = activeState('ride-1', 'accepted', { payment_status: 'pending', version: 2 });
    state = riderLifecycleReducer(state, { type: 'paymentStarted', rideId: 'ride-1', requestId: 1 });
    state = riderLifecycleReducer(state, {
      type: 'paymentSucceeded',
      rideId: 'ride-1',
      requestId: 1,
      ride: makeRide('ride-1', 'accepted', {
        payment_method_id: 'pm-2',
        payment_status: 'pending',
        version: 3,
      }),
    });
    expect(state.ride?.version).toBe(3);

    let conflict = riderLifecycleReducer(state, {
      type: 'paymentStarted', rideId: 'ride-1', requestId: 2,
    });
    conflict = riderLifecycleReducer(conflict, {
      type: 'rideSynced',
      ride: makeRide('ride-1', 'accepted', {
        payment_method_id: 'pm-1',
        payment_status: 'pending',
        version: 4,
      }),
      paymentConflict: {
        message: 'payment method can no longer be changed',
        requestId: 2,
        retryChange: { kind: 'method', id: 'pm-2' },
      },
    });
    expect(conflict).toMatchObject({
      ride: { id: 'ride-1', version: 4 },
      paymentBusy: false,
      paymentError: 'payment method can no longer be changed',
      paymentErrorKind: 'change',
      paymentRetryChange: { kind: 'method', id: 'pm-2' },
    });
    const retryStarted = riderLifecycleReducer(conflict, {
      type: 'paymentStarted', rideId: 'ride-1', requestId: 3,
    });
    expect(retryStarted.paymentRetryChange).toBeUndefined();
    const retryDone = riderLifecycleReducer(retryStarted, {
      type: 'paymentSucceeded',
      rideId: 'ride-1',
      requestId: 3,
      ride: makeRide('ride-1', 'accepted', {
        payment_method_id: 'pm-2',
        payment_status: 'pending',
        version: 5,
      }),
    });
    expect(retryDone.ride?.version).toBe(5);
    expect(retryDone.paymentRetryChange).toBeUndefined();

    let cashConflict = riderLifecycleReducer(
      riderLifecycleReducer(state, { type: 'paymentStarted', rideId: 'ride-1', requestId: 6 }),
      {
        type: 'paymentFailed',
        rideId: 'ride-1',
        requestId: 6,
        kind: 'change',
        message: 'payment method was modified',
        retryChange: { kind: 'cash' },
      },
    );
    expect(cashConflict.paymentRetryChange).toEqual({ kind: 'cash' });
    cashConflict = riderLifecycleReducer(cashConflict, {
      type: 'paymentStarted',
      rideId: 'ride-1',
      requestId: 7,
    });
    expect(cashConflict.paymentRetryChange).toBeUndefined();
  });

  it('applies additive Cash payment updates on a completed receipt ride', () => {
    let state = activeState('ride-1', 'in_progress', {
      payment_status: 'pending',
      payment_method_type: 'cash',
    } as Partial<ModelRide>);
    state = riderLifecycleReducer(state, {
      type: 'rideUpdated',
      message: {
        type: 'ride.updated',
        ride_id: 'ride-1',
        status: 'completed',
        payment_status: 'pending',
        payment_method_type: 'cash',
      },
    });
    expect(state.stage).toBe('receipt');
    expect(paymentStatusFromRide(state.ride)).toEqual({
      status: 'pending',
      methodType: 'cash',
    });
    const confirmed = riderLifecycleReducer(state, {
      type: 'rideUpdated',
      message: {
        type: 'ride.updated',
        ride_id: 'ride-1',
        status: 'completed',
        payment_status: 'paid',
        payment_method_type: 'cash',
        version: 2,
      },
    });
    expect(paymentStatusFromRide(confirmed.ride)).toEqual({
      status: 'paid',
      methodType: 'cash',
    });
  });

  it('never regresses confirmed paid Cash through stale rideSynced replacements', () => {
    const paidCashState = activeState('ride-1', 'completed', {
      payment_status: 'paid',
      payment_method_type: 'cash',
      payment_paid_at: '2026-12-30T10:00:00Z',
      version: 6,
    } as Partial<ModelRide>);
    expect(paidCashState.stage).toBe('receipt');
    expect(paymentStatusFromRide(paidCashState.ride)).toEqual({
      status: 'paid',
      methodType: 'cash',
    });

    const stalePendingNoVersion = riderLifecycleReducer(paidCashState, {
      type: 'rideSynced',
      ride: makeRide('ride-1', 'completed', {
        payment_status: 'pending',
        payment_method_type: 'cash',
        payment_paid_at: null,
      }),
    });
    expect(stalePendingNoVersion.ride).toMatchObject({
      status: 'completed',
      payment_status: 'paid',
      payment_method_type: 'cash',
      payment_paid_at: '2026-12-30T10:00:00Z',
      version: 6,
    });
    expect(paymentStatusFromRide(stalePendingNoVersion.ride)).toEqual({
      status: 'paid',
      methodType: 'cash',
    });

    const staleFailedSameVersion = riderLifecycleReducer(paidCashState, {
      type: 'rideSynced',
      ride: makeRide('ride-1', 'completed', {
        payment_status: 'failed',
        payment_method_type: 'cash',
        payment_failure_reason: 'card_declined',
        version: 6,
      }),
    });
    expect(staleFailedSameVersion.ride).toMatchObject({
      payment_status: 'paid',
      payment_method_type: 'cash',
      payment_paid_at: '2026-12-30T10:00:00Z',
      version: 6,
    });
    expect(paymentStatusFromRide(staleFailedSameVersion.ride)).toEqual({
      status: 'paid',
      methodType: 'cash',
    });

    const staleCardUnknownMethod = riderLifecycleReducer(paidCashState, {
      type: 'rideSynced',
      ride: makeRide('ride-1', 'completed', {
        payment_status: 'paid',
        payment_method_type: 'card',
        payment_method_id: 'pm-stale',
        version: 7,
      } as Partial<ModelRide>),
    });
    expect(staleCardUnknownMethod.ride).toMatchObject({
      payment_status: 'paid',
      payment_method_type: 'cash',
      payment_paid_at: '2026-12-30T10:00:00Z',
      version: 7,
    });

    // A stale paymentSucceeded response also cannot reopen the confirmed ride.
    let busy = riderLifecycleReducer(paidCashState, {
      type: 'paymentStarted',
      rideId: 'ride-1',
      requestId: 10,
    });
    busy = riderLifecycleReducer(busy, {
      type: 'paymentSucceeded',
      rideId: 'ride-1',
      requestId: 10,
      ride: makeRide('ride-1', 'completed', {
        payment_status: 'pending',
        payment_method_type: 'cash',
      }),
    });
    expect(busy.ride).toMatchObject({
      payment_status: 'paid',
      payment_method_type: 'cash',
      payment_paid_at: '2026-12-30T10:00:00Z',
      version: 6,
    });
  });

  it('converges a refreshed ride without resurrecting an exited ride or clobbering a newer request', () => {
    let state = activeState('ride-1', 'in_progress', { version: 4 });
    state = riderLifecycleReducer(state, {
      type: 'setPendingDestination',
      destination: { id: 'p1', name: 'Plaza', lat: 1, lng: 2 },
    });
    const synced = riderLifecycleReducer(state, {
      type: 'rideSynced',
      ride: makeRide('ride-1', 'in_progress', {
        dropoff_lat: 10,
        dropoff_lng: 20,
        dropoff_address: 'Authoritative',
        version: 5,
      }),
      stops: [{ id: 's1', lat: 1, lng: 2, address: 'Stop' }] as never,
    });
    expect(synced.ride?.version).toBe(5);
    expect(synced.ride?.dropoff_address).toBe('Authoritative');
    expect(synced.rideStops).toEqual([{
      id: 's1',
      sequence: 1,
      kind: 'stop',
      lat: 1,
      lng: 2,
      address: 'Stop',
    }]);
    // A destination conflict refresh keeps the explicit selection for retry.
    expect(synced.pendingDestination).toEqual({ id: 'p1', name: 'Plaza', lat: 1, lng: 2 });

    // A stale conflict applies only to the current request.
    const staleConflict = riderLifecycleReducer(
      riderLifecycleReducer(synced, { type: 'paymentStarted', rideId: 'ride-1', requestId: 9 }),
      {
        type: 'rideSynced',
        ride: makeRide('ride-1', 'in_progress', { version: 6 }),
        paymentConflict: {
          message: 'old conflict',
          requestId: 8,
          retryChange: { kind: 'method', id: 'pm-1' },
        },
      },
    );
    expect(staleConflict.paymentError).toBeUndefined();
    expect(staleConflict.paymentRetryChange).toBeUndefined();

    const cancelled = riderLifecycleReducer(synced, {
      type: 'rideSynced',
      ride: makeRide('ride-1', 'cancelled', { version: 6 }),
    });
    expect(cancelled).toMatchObject({
      stage: 'home',
      ride: null,
      terminalRideId: 'ride-1',
      terminalStatus: 'cancelled',
    });
    // A late sync response for the exited ride is ignored.
    expect(riderLifecycleReducer(cancelled, {
      type: 'rideSynced',
      ride: makeRide('ride-1', 'accepted', { version: 7 }),
    })).toBe(cancelled);

    const completed = riderLifecycleReducer(synced, {
      type: 'rideSynced',
      ride: makeRide('ride-1', 'completed', { version: 6 }),
    });
    expect(completed).toMatchObject({
      stage: 'receipt',
      rideStatus: 'completed',
      terminalRideId: 'ride-1',
      terminalStatus: 'completed',
    });
  });

  it('clears payment busy/error state on ride done, cancel, restore, and sign out', () => {
    let state = activeState('ride-1', 'accepted', { payment_status: 'pending' });
    state = riderLifecycleReducer(state, { type: 'paymentStarted', rideId: 'ride-1', requestId: 7 });
    state = riderLifecycleReducer(state, {
      type: 'paymentFailed',
      rideId: 'ride-1',
      requestId: 7,
      kind: 'retry',
      message: 'nope',
      nonRetryable: true,
    });
    const cleared = riderLifecycleReducer(state, { type: 'rideDone' });
    expect(cleared).toMatchObject({
      ride: null,
      paymentBusy: false,
      paymentError: undefined,
      paymentErrorKind: undefined,
      paymentRetryNonRetryable: false,
      paymentRequestId: 0,
    });

    const signedOut = riderLifecycleReducer(state, { type: 'signOut' });
    expect(signedOut.stage).toBe('login');
    expect(signedOut.paymentBusy).toBe(false);
    expect(signedOut.paymentRequestId).toBe(0);

    const restored = riderLifecycleReducer(state, {
      type: 'rideRestored',
      ride: makeRide('ride-1', 'accepted', { payment_status: 'pending' }),
      stops: [],
    });
    expect(restored.paymentBusy).toBe(false);
    expect(restored.paymentRequestId).toBe(0);
  });
});
