import { describe, expect, it } from 'vitest';
import type { ModelRide, RideUpdatedMessage } from '@ride-hailing/api-client';
import {
  CASH_PAYMENT_COMPLETED_PENDING_COPY,
  CASH_PAYMENT_LABEL,
  CASH_PAYMENT_SUPPORTING_COPY,
  PAYMENT_DEFAULT_BADGE_LABEL,
  PAYMENT_RECEIVED_LABEL,
  RIDER_PAYMENT_COPY,
  SAVED_PAYMENT_METHOD_FALLBACK_LABEL,
  canChangeRidePayment,
  canRetryRidePayment,
  initialRequestPaymentMenuState,
  mergeRidePaymentFields,
  normalizeRequestPaymentSelection,
  parsePaymentFailedAt,
  parsePaymentMethodType,
  parsePaymentPaidAt,
  parsePaymentStatus,
  parsePaymentVersion,
  paymentChangeTargetFromResolved,
  paymentMethodTypeDisplayLabel,
  paymentMethodTypeFromReceiptPayment,
  paymentMethodTypeFromRide,
  paymentMethodTypeFromSnapshot,
  paymentPatchFromRideMessage,
  paymentStatusFromRide,
  receiptPaymentMethodSummary,
  receiptPaymentStatusCopyWithMethod,
  requestPaymentCreateBody,
  requestPaymentCreateBodyFromSubmit,
  requestPaymentMenuOptions,
  requestPaymentMenuReducer,
  resolveRequestPayment,
  ridePaymentChangeBody,
  ridePaymentCopy,
  savedPaymentMethodLabel,
  validPaymentMethodType,
  type RequestPaymentMenuState,
  type RequestPaymentSelection,
  type RiderPaymentMethodView,
} from '../src/features/payments/payments';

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

const AUTO: RequestPaymentSelection = { kind: 'auto' };
const CASH: RequestPaymentSelection = { kind: 'cash' };

describe('rider Cash payment copy', () => {
  it('exposes the exact approved Cash/saved/unknown strings', () => {
    expect(CASH_PAYMENT_LABEL).toBe('Cash');
    expect(CASH_PAYMENT_SUPPORTING_COPY).toBe(
      'Pay the driver directly. The app only records that payment was received.',
    );
    expect(CASH_PAYMENT_COMPLETED_PENDING_COPY).toBe(
      'Pay the driver directly. The driver confirms receipt in their app.',
    );
    expect(SAVED_PAYMENT_METHOD_FALLBACK_LABEL).toBe('Saved payment method');
    expect(PAYMENT_DEFAULT_BADGE_LABEL).toBe('Default');
    expect(PAYMENT_RECEIVED_LABEL).toBe('Payment received');
    expect(RIDER_PAYMENT_COPY.cash.label).toBe('Cash');
    expect(RIDER_PAYMENT_COPY.cash.supporting).toBe(CASH_PAYMENT_SUPPORTING_COPY);
    expect(RIDER_PAYMENT_COPY.cash.completedPending).toBe(CASH_PAYMENT_COMPLETED_PENDING_COPY);
    expect(RIDER_PAYMENT_COPY.cash.paidStatus).toBe('Payment received');
    expect(RIDER_PAYMENT_COPY.saved.fallbackLabel).toBe('Saved payment method');
    expect(RIDER_PAYMENT_COPY.unknown.methodLabel).toBe('Payment method');
    expect(RIDER_PAYMENT_COPY.unknown.statusLabel).toBe('Not reported');
    expect(paymentMethodTypeDisplayLabel('cash')).toBe('Cash');
    expect(paymentMethodTypeDisplayLabel('card')).toBe('Card');
    expect(paymentMethodTypeDisplayLabel('wallet')).toBe('Wallet');
    expect(paymentMethodTypeDisplayLabel('unknown')).toBe('Payment method');
    expect(savedPaymentMethodLabel(undefined)).toBe('Saved payment method');
    expect(savedPaymentMethodLabel(methodView('pm-1', false))).toBe('Visa ending in 4242');
  });
});

describe('request payment selection resolution', () => {
  const noDefault = [methodView('pm-1', false)];
  const withDefault = [methodView('pm-1', false), methodView('pm-2', true)];

  it('returns undefined while saved methods are loading or errored', () => {
    expect(resolveRequestPayment(AUTO, null)).toBeUndefined();
    expect(resolveRequestPayment(AUTO, undefined)).toBeUndefined();
    expect(resolveRequestPayment(AUTO, withDefault, { loading: true })).toBeUndefined();
    expect(resolveRequestPayment(AUTO, withDefault, { error: 'Load failed' })).toBeUndefined();
    expect(resolveRequestPayment(AUTO, withDefault, 'loading')).toBeUndefined();
    expect(resolveRequestPayment(AUTO, withDefault, 'error')).toBeUndefined();
    expect(resolveRequestPayment(AUTO, { methods: withDefault, loading: true }))
      .toBeUndefined();
    expect(resolveRequestPayment(AUTO, { methods: withDefault, error: 'Load failed' }))
      .toBeUndefined();
    expect(resolveRequestPayment(AUTO, { methods: withDefault, status: 'loading' }))
      .toBeUndefined();
    expect(resolveRequestPayment(AUTO, { methods: withDefault, status: 'error' }))
      .toBeUndefined();
    // A cached saved default never resolves (or becomes Cash) while loading.
    expect(resolveRequestPayment({ kind: 'method', id: 'pm-2' }, {
      methods: withDefault,
      loading: true,
    })).toBeUndefined();
    expect(resolveRequestPayment(AUTO, { methods: withDefault, status: 'loaded' }))
      .toEqual({
        kind: 'method',
        id: 'pm-2',
        label: 'Visa ending in 4242',
        detail: 'Card · Expires 12/2030',
        isDefault: true,
        submit: { paymentMethodId: 'pm-2' },
      });
  });

  it('resolves auto to the saved default card else Cash after settle', () => {
    expect(resolveRequestPayment(AUTO, [])).toEqual({
      kind: 'cash',
      label: 'Cash',
      detail: CASH_PAYMENT_SUPPORTING_COPY,
      isDefault: true,
      submit: { paymentMethodType: 'cash' },
    });
    expect(resolveRequestPayment(AUTO, noDefault)).toEqual({
      kind: 'cash',
      label: 'Cash',
      detail: CASH_PAYMENT_SUPPORTING_COPY,
      isDefault: true,
      submit: { paymentMethodType: 'cash' },
    });
    expect(resolveRequestPayment(AUTO, withDefault)).toEqual({
      kind: 'method',
      id: 'pm-2',
      label: 'Visa ending in 4242',
      detail: 'Card · Expires 12/2030',
      isDefault: true,
      submit: { paymentMethodId: 'pm-2' },
    });
    expect(resolveRequestPayment(undefined, withDefault)?.kind).toBe('method');
  });

  it('keeps explicit Cash even with a saved default, with derived Default marker', () => {
    const withCardDefault = resolveRequestPayment(CASH, withDefault);
    expect(withCardDefault).toEqual({
      kind: 'cash',
      label: 'Cash',
      detail: CASH_PAYMENT_SUPPORTING_COPY,
      isDefault: false,
      submit: { paymentMethodType: 'cash' },
    });
    expect(withCardDefault?.submit).toEqual({ paymentMethodType: 'cash' });
    expect('paymentMethodId' in (withCardDefault?.submit ?? {})).toBe(false);

    const noCardDefault = resolveRequestPayment(CASH, noDefault);
    expect(noCardDefault?.kind).toBe('cash');
    expect(noCardDefault?.isDefault).toBe(true);

    const empty = resolveRequestPayment(CASH, []);
    expect(empty?.kind).toBe('cash');
    expect(empty?.isDefault).toBe(true);
  });

  it('keeps an explicit saved method while it exists and marks only server defaults', () => {
    expect(resolveRequestPayment({ kind: 'method', id: 'pm-1' }, withDefault)).toEqual({
      kind: 'method',
      id: 'pm-1',
      label: 'Visa ending in 4242',
      detail: 'Card · Expires 12/2030',
      isDefault: false,
      submit: { paymentMethodId: 'pm-1' },
    });
    expect(resolveRequestPayment({ kind: 'method', id: 'pm-2' }, withDefault)?.isDefault)
      .toBe(true);
    // A malformed server default boolean never becomes a marker.
    const malformedDefault = [methodView('pm-1', 'yes' as never)];
    const resolved = resolveRequestPayment({ kind: 'method', id: 'pm-1' }, malformedDefault);
    expect(resolved?.kind).toBe('method');
    expect(resolved?.isDefault).toBe(false);
  });

  it('falls back a deleted explicit saved method to auto (default card else Cash)', () => {
    const deletedWithDefault = resolveRequestPayment(
      { kind: 'method', id: 'pm-gone' },
      withDefault,
    );
    expect(deletedWithDefault?.kind).toBe('method');
    if (deletedWithDefault?.kind === 'method') {
      expect(deletedWithDefault.id).toBe('pm-2');
      expect(deletedWithDefault.submit).toEqual({ paymentMethodId: 'pm-2' });
    }

    const deletedNoDefault = resolveRequestPayment(
      { kind: 'method', id: 'pm-gone' },
      noDefault,
    );
    expect(deletedNoDefault).toEqual({
      kind: 'cash',
      label: 'Cash',
      detail: CASH_PAYMENT_SUPPORTING_COPY,
      isDefault: true,
      submit: { paymentMethodType: 'cash' },
    });

    const blankId = resolveRequestPayment({ kind: 'method', id: '' }, withDefault);
    expect(blankId?.kind).toBe('method');
    if (blankId?.kind === 'method') expect(blankId.id).toBe('pm-2');
  });

  it('normalizes a deleted explicit method selection back to auto', () => {
    expect(normalizeRequestPaymentSelection({ kind: 'method', id: 'pm-1' }, withDefault))
      .toEqual({ kind: 'method', id: 'pm-1' });
    expect(normalizeRequestPaymentSelection({ kind: 'method', id: 'pm-gone' }, withDefault))
      .toEqual({ kind: 'auto' });
    expect(normalizeRequestPaymentSelection(CASH, withDefault)).toEqual({ kind: 'cash' });
    // Legacy runtime 'none' never silently resolves to Cash.
    expect(resolveRequestPayment({ kind: 'none' } as never, withDefault)).toBeUndefined();
  });

  it('builds exact explicit create/change payloads with no mixed/inferred fields', () => {
    const cash = resolveRequestPayment(CASH, [])!;
    const saved = resolveRequestPayment(AUTO, withDefault)!;
    expect(cash.submit).toEqual({ paymentMethodType: 'cash' });
    expect(Object.keys(cash.submit)).toEqual(['paymentMethodType']);
    expect(saved.submit).toEqual({ paymentMethodId: 'pm-2' });
    expect(Object.keys(saved.submit)).toEqual(['paymentMethodId']);

    expect(requestPaymentCreateBody(cash)).toEqual({ payment_method_type: 'cash' });
    expect(Object.keys(requestPaymentCreateBody(cash))).toEqual(['payment_method_type']);
    expect(requestPaymentCreateBody(saved)).toEqual({ payment_method_id: 'pm-2' });
    expect(Object.keys(requestPaymentCreateBody(saved))).toEqual(['payment_method_id']);

    expect(requestPaymentCreateBodyFromSubmit(cash.submit))
      .toEqual({ payment_method_type: 'cash' });
    expect(requestPaymentCreateBodyFromSubmit(saved.submit))
      .toEqual({ payment_method_id: 'pm-2' });
    expect(requestPaymentCreateBodyFromSubmit({ paymentMethodId: '   ' })).toBeUndefined();
    expect(requestPaymentCreateBodyFromSubmit({ paymentMethodType: 'cash' }))
      .toEqual({ payment_method_type: 'cash' });

    expect(paymentChangeTargetFromResolved(cash)).toEqual({ kind: 'cash' });
    expect(paymentChangeTargetFromResolved(saved)).toEqual({ kind: 'method', id: 'pm-2' });

    expect(ridePaymentChangeBody({ kind: 'cash' })).toEqual({ payment_method_type: 'cash' });
    expect(Object.keys(ridePaymentChangeBody({ kind: 'cash' }) ?? {}))
      .toEqual(['payment_method_type']);
    expect(ridePaymentChangeBody({ kind: 'cash' }, 3)).toEqual({
      payment_method_type: 'cash',
      expected_version: 3,
    });
    expect(ridePaymentChangeBody({ kind: 'cash' }, 0)).toEqual({ payment_method_type: 'cash' });
    expect(ridePaymentChangeBody({ kind: 'method', id: 'pm-2' }))
      .toEqual({ payment_method_id: 'pm-2' });
    expect(ridePaymentChangeBody({ kind: 'method', id: 'pm-2' }, 4)).toEqual({
      payment_method_id: 'pm-2',
      expected_version: 4,
    });
    expect(ridePaymentChangeBody({ kind: 'method', id: ' ' })).toBeUndefined();
  });
});

describe('request payment menu helper reducer', () => {
  const withDefault = [methodView('pm-1', false), methodView('pm-2', true)];
  const noDefault = [methodView('pm-1', false), methodView('pm-3', false)];

  it('opens, closes, dismisses with focus return, selects and resets', () => {
    const initial = initialRequestPaymentMenuState(AUTO);
    expect(initial).toEqual({ open: false, selection: AUTO, returnFocusToSelected: false });

    const closedDismiss = requestPaymentMenuReducer(initial, {
      type: 'dismiss',
      reason: 'escape',
    });
    expect(closedDismiss).toBe(initial);

    const opened = requestPaymentMenuReducer(initial, { type: 'open' });
    expect(opened).toEqual({ open: true, selection: AUTO, returnFocusToSelected: false });
    expect(requestPaymentMenuReducer(opened, { type: 'open' })).toBe(opened);

    const toggledClosed = requestPaymentMenuReducer(opened, { type: 'toggle' });
    expect(toggledClosed.open).toBe(false);
    expect(toggledClosed.returnFocusToSelected).toBe(false);
    expect(requestPaymentMenuReducer(toggledClosed, { type: 'toggle' }).open).toBe(true);

    for (const reason of ['escape', 'outside', 'back'] as const) {
      const dismissed = requestPaymentMenuReducer(opened, { type: 'dismiss', reason });
      expect(dismissed).toEqual({
        open: false,
        selection: AUTO,
        returnFocusToSelected: true,
      });
    }

    const selected = requestPaymentMenuReducer(opened, {
      type: 'select',
      selection: CASH,
    });
    expect(selected).toEqual({
      open: false,
      selection: CASH,
      returnFocusToSelected: true,
    });

    const reopened = requestPaymentMenuReducer(selected, { type: 'open' });
    expect(reopened.open).toBe(true);
    expect(reopened.returnFocusToSelected).toBe(false);
    expect(reopened.selection).toEqual(CASH);

    const closed = requestPaymentMenuReducer(reopened, { type: 'close' });
    expect(closed.open).toBe(false);

    const reset = requestPaymentMenuReducer(selected, { type: 'reset' });
    expect(reset).toEqual(initialRequestPaymentMenuState(AUTO));

    const state: RequestPaymentMenuState = initialRequestPaymentMenuState({
      kind: 'method',
      id: 'pm-1',
    });
    const selectedMethod = requestPaymentMenuReducer(
      requestPaymentMenuReducer(state, { type: 'open' }),
      { type: 'select', selection: { kind: 'method', id: 'pm-1' } },
    );
    expect(selectedMethod.selection).toEqual({ kind: 'method', id: 'pm-1' });
    expect(selectedMethod.open).toBe(false);
  });

  it('lists Cash first then server-ordered saved methods with default/selected markers', () => {
    const options = requestPaymentMenuOptions(withDefault, AUTO);
    expect(options).toHaveLength(3);
    expect(options[0]).toEqual({
      kind: 'cash',
      testID: 'rider-request-payment-option-cash',
      label: 'Cash',
      detail: CASH_PAYMENT_SUPPORTING_COPY,
      isDefault: false,
      selected: false,
    });
    expect(options[1]).toMatchObject({
      kind: 'method',
      id: 'pm-1',
      testID: 'rider-request-payment-option-pm-1',
      isDefault: false,
      selected: false,
    });
    expect(options[2]).toMatchObject({
      kind: 'method',
      id: 'pm-2',
      testID: 'rider-request-payment-option-pm-2',
      isDefault: true,
      selected: true,
    });

    const cashOverride = requestPaymentMenuOptions(withDefault, CASH);
    expect(cashOverride[0]).toMatchObject({ selected: true, isDefault: false });
    expect(cashOverride[2]).toMatchObject({ selected: false, isDefault: true });

    const noDefaultCash = requestPaymentMenuOptions(noDefault, AUTO);
    expect(noDefaultCash[0]).toMatchObject({
      kind: 'cash',
      selected: true,
      isDefault: true,
    });
    expect(noDefaultCash[1]).toMatchObject({ id: 'pm-1', isDefault: false, selected: false });
    expect(noDefaultCash[2]).toMatchObject({ id: 'pm-3', isDefault: false, selected: false });

    const explicitNonDefault = requestPaymentMenuOptions(noDefault, {
      kind: 'method',
      id: 'pm-3',
    });
    expect(explicitNonDefault[0]).toMatchObject({ isDefault: true, selected: false });
    expect(explicitNonDefault[2]).toMatchObject({ selected: true, isDefault: false });

    const deleted = requestPaymentMenuOptions(withDefault, {
      kind: 'method',
      id: 'pm-gone',
    });
    expect(deleted[0]).toMatchObject({ selected: false, isDefault: false });
    expect(deleted[2]).toMatchObject({ id: 'pm-2', selected: true, isDefault: true });
  });
});

describe('strict payment method/status/timestamp/version parsing', () => {
  it('parses only exact lowercase method types and defaults missing/invalid to unknown', () => {
    expect(validPaymentMethodType('cash')).toBe(true);
    expect(validPaymentMethodType('card')).toBe(true);
    expect(validPaymentMethodType('wallet')).toBe(true);
    for (const value of ['CASH', ' cash', 'cash ', '', null, undefined, 1, {}, []]) {
      expect(validPaymentMethodType(value)).toBe(false);
      expect(parsePaymentMethodType(value)).toBe('unknown');
    }
    expect(parsePaymentMethodType('cash')).toBe('cash');
    expect(paymentMethodTypeFromRide({ payment_method_type: 'cash' })).toBe('cash');
    expect(paymentMethodTypeFromRide({ payment_method_type: 'card' })).toBe('card');
    expect(paymentMethodTypeFromRide({ payment_method_type: 'wallet' })).toBe('wallet');
    expect(paymentMethodTypeFromRide({ payment_method_type: 'CASH' })).toBe('unknown');
    expect(paymentMethodTypeFromRide({})).toBe('unknown');
    expect(paymentMethodTypeFromRide(null)).toBe('unknown');
    expect(paymentMethodTypeFromRide([])).toBe('unknown');
    expect(paymentMethodTypeFromReceiptPayment({ payment_method_type: 'cash' })).toBe('cash');
    expect(paymentMethodTypeFromReceiptPayment({ payment_method_type: 'bogus' })).toBe('unknown');
    expect(paymentMethodTypeFromReceiptPayment({})).toBe('unknown');
    expect(paymentMethodTypeFromReceiptPayment('cash')).toBe('unknown');
  });

  it('parses status, timestamps and versions defensively', () => {
    expect(parsePaymentStatus('pending')).toBe('pending');
    expect(parsePaymentStatus('paid')).toBe('paid');
    expect(parsePaymentStatus('failed')).toBe('failed');
    expect(parsePaymentStatus('PAID')).toBe('unknown');
    expect(parsePaymentStatus(undefined)).toBe('unknown');

    expect(parsePaymentPaidAt(null)).toBeNull();
    expect(parsePaymentPaidAt('2026-12-30T00:00:00Z')).toBe('2026-12-30T00:00:00Z');
    expect(parsePaymentPaidAt('')).toBeUndefined();
    expect(parsePaymentPaidAt('   ')).toBeUndefined();
    expect(parsePaymentPaidAt(123)).toBeUndefined();
    expect(parsePaymentPaidAt(undefined)).toBeUndefined();
    expect(parsePaymentFailedAt(null)).toBeNull();
    expect(parsePaymentFailedAt('2026-12-30T00:01:00Z')).toBe('2026-12-30T00:01:00Z');
    expect(parsePaymentFailedAt('')).toBeUndefined();
    expect(parsePaymentFailedAt({})).toBeUndefined();

    expect(parsePaymentVersion(4)).toBe(4);
    expect(parsePaymentVersion(0)).toBe(0);
    expect(parsePaymentVersion(-1)).toBeUndefined();
    expect(parsePaymentVersion(1.5)).toBeUndefined();
    expect(parsePaymentVersion('4')).toBeUndefined();
    expect(parsePaymentVersion(Number.NaN)).toBeUndefined();
    expect(parsePaymentVersion(undefined)).toBeUndefined();
  });

  it('maps ride payment snapshots with method type and never infers Cash', () => {
    expect(paymentStatusFromRide({
      id: 'r1',
      payment_status: 'pending',
      payment_method_type: 'cash',
    })).toEqual({ status: 'pending', methodType: 'cash' });
    expect(paymentStatusFromRide({
      id: 'r1',
      payment_status: 'paid',
      payment_method_type: 'card',
      payment_method_id: 'pm-1',
    })).toEqual({ status: 'paid', methodId: 'pm-1', methodType: 'card' });
    expect(paymentStatusFromRide({
      id: 'r1',
      payment_status: 'failed',
      payment_method_type: 'CASH',
      payment_failure_reason: 'card_declined',
    })).toEqual({
      status: 'failed',
      methodType: 'unknown',
      failureCode: 'card_declined',
    });
    const legacy = paymentStatusFromRide({
      id: 'r1',
      payment_status: 'pending',
      payment_method_id: 'pm-1',
    });
    expect(legacy).toEqual({ status: 'pending', methodId: 'pm-1' });
    expect(paymentMethodTypeFromSnapshot(legacy)).toBe('unknown');
    expect(paymentMethodTypeFromSnapshot(null)).toBe('unknown');
    expect(paymentStatusFromRide(null)).toEqual({ status: 'unknown' });
  });
});

describe('rider Cash payment status copy and predicates', () => {
  it('maps Cash paid to Payment received and completed pending copy', () => {
    expect(ridePaymentCopy({ status: 'paid', methodType: 'cash' })).toEqual({
      statusLabel: 'Payment received',
      failed: false,
    });
    expect(ridePaymentCopy({ status: 'paid', methodType: 'card' })).toEqual({
      statusLabel: 'Paid',
      failed: false,
    });
    expect(ridePaymentCopy({ status: 'paid', methodType: 'wallet' })).toEqual({
      statusLabel: 'Paid',
      failed: false,
    });
    expect(ridePaymentCopy({ status: 'paid' })).toEqual({
      statusLabel: 'Paid',
      failed: false,
    });
    expect(ridePaymentCopy({ status: 'pending', methodType: 'cash' }, 'in_progress')).toEqual({
      statusLabel: 'Payment pending',
      failed: false,
      detail: CASH_PAYMENT_SUPPORTING_COPY,
    });
    expect(ridePaymentCopy({ status: 'pending', methodType: 'cash' }, 'completed')).toEqual({
      statusLabel: 'Payment pending',
      failed: false,
      detail: CASH_PAYMENT_COMPLETED_PENDING_COPY,
    });
    expect(ridePaymentCopy({ status: 'pending', methodType: 'card' }, 'completed')).toEqual({
      statusLabel: 'Payment pending',
      failed: false,
    });
    expect(ridePaymentCopy({
      status: 'failed',
      methodType: 'card',
      failureCode: 'card_declined',
    })).toEqual({
      statusLabel: 'Payment failed',
      failed: true,
      failureLabel: 'Card declined',
    });
    expect(ridePaymentCopy({ status: 'unknown', methodType: 'cash' })).toEqual({
      statusLabel: 'Not reported',
      failed: false,
    });
  });

  it('disables retry for Cash and disables all payment changes after completion', () => {
    expect(canRetryRidePayment('completed', {
      status: 'pending',
      methodType: 'cash',
    })).toBe(false);
    expect(canRetryRidePayment('completed', {
      status: 'failed',
      methodType: 'cash',
      methodId: 'pm-rogue',
    })).toBe(false);
    expect(canRetryRidePayment('completed', {
      status: 'pending',
      methodType: 'card',
      methodId: 'pm-1',
    })).toBe(true);
    expect(canRetryRidePayment('completed', {
      status: 'failed',
      methodType: 'wallet',
      methodId: 'pm-2',
    })).toBe(true);
    expect(canRetryRidePayment('completed', {
      status: 'paid',
      methodType: 'card',
      methodId: 'pm-1',
    })).toBe(false);
    expect(canRetryRidePayment('in_progress', {
      status: 'failed',
      methodType: 'card',
      methodId: 'pm-1',
    })).toBe(false);
    expect(canRetryRidePayment('completed', {
      status: 'failed',
      methodType: 'card',
    })).toBe(false);

    for (const status of ['pending', 'accepted', 'driver_arrived', 'in_progress']) {
      expect(canChangeRidePayment(status, 'pending')).toBe(true);
    }
    expect(canChangeRidePayment('completed', 'pending')).toBe(false);
    expect(canChangeRidePayment('completed', 'failed')).toBe(false);
    expect(canChangeRidePayment('completed', 'paid')).toBe(false);
    expect(canChangeRidePayment('cancelled', 'pending')).toBe(false);
    expect(canChangeRidePayment(undefined, 'pending')).toBe(false);
  });
});

describe('payment patch and merge helpers', () => {
  it('extracts strict additive fields from ride messages', () => {
    const patch = paymentPatchFromRideMessage({
      type: 'ride.updated',
      ride_id: 'r1',
      status: 'completed',
      payment_status: 'paid',
      payment_method_type: 'cash',
      payment_method_id: null,
      payment_paid_at: '2026-12-30T10:00:00Z',
      version: 7,
    } as RideUpdatedMessage);
    expect(patch).toEqual({
      payment_status: 'paid',
      payment_method_type: 'cash',
      payment_method_id: null,
      payment_paid_at: '2026-12-30T10:00:00Z',
      version: 7,
    });
    expect(paymentPatchFromRideMessage({
      type: 'ride.updated',
      ride: {
        payment_status: 'paid',
        payment_method_type: 'cash',
      },
    } as RideUpdatedMessage)).toEqual({
      payment_status: 'paid',
      payment_method_type: 'cash',
    });
    expect(paymentPatchFromRideMessage({
      type: 'ride.updated',
      ride_id: 'r1',
      payment_status: 'bogus',
    } as unknown as RideUpdatedMessage)).toBeUndefined();
    expect(paymentPatchFromRideMessage({
      type: 'ride.updated',
      ride_id: 'r1',
      payment_method_type: 'CASH',
      payment_paid_at: '   ',
      payment_failed_at: 12,
      version: '7',
    } as unknown as RideUpdatedMessage)).toBeUndefined();
  });

  it('merges additive method type/paid_at strictly and ignores stale/malformed values', () => {
    const current = {
      id: 'r1',
      status: 'in_progress',
      payment_method_id: 'pm-1',
      payment_method_type: 'card',
      payment_status: 'failed',
      payment_paid_at: null,
      payment_failure_reason: 'card_declined',
      total_fare: 12,
      version: 2,
    } as ModelRide;

    const merged = mergeRidePaymentFields(current, {
      id: 'r1',
      status: 'in_progress',
      payment_method_id: null,
      payment_method_type: 'cash',
      payment_status: 'pending',
      payment_paid_at: null,
      version: 3,
    } as ModelRide & { payment_method_type: string });
    expect(merged).toMatchObject({
      status: 'in_progress',
      total_fare: 12,
      payment_method_id: null,
      payment_method_type: 'cash',
      payment_status: 'pending',
      payment_paid_at: null,
      version: 3,
    });
    expect(paymentStatusFromRide(merged)).toEqual({
      status: 'pending',
      methodType: 'cash',
    });

    const mergedMalformed = mergeRidePaymentFields(current, {
      id: 'r1',
      payment_method_type: 'CASH',
      payment_paid_at: '   ',
      version: 'bad',
    } as unknown as ModelRide);
    expect((mergedMalformed as Record<string, unknown>).payment_method_type).toBe('card');
    expect(mergedMalformed.payment_paid_at).toBeNull();
    expect(mergedMalformed.version).toBe(2);

    const stale = mergeRidePaymentFields(current, {
      id: 'r1',
      payment_status: 'paid',
      payment_method_type: 'cash',
      version: 1,
    } as ModelRide & { payment_method_type: string });
    expect(stale).toBe(current);

    expect(mergeRidePaymentFields(current, {
      id: 'r2',
      payment_status: 'paid',
    } as ModelRide)).toBe(current);
  });

  it('keeps confirmed paid Cash through stale merges including missing versions', () => {
    const paidCash = {
      id: 'r1',
      status: 'completed',
      payment_method_id: null,
      payment_method_type: 'cash',
      payment_status: 'paid',
      payment_paid_at: '2026-12-30T10:00:00Z',
      payment_failed_at: null,
      payment_failure_reason: '',
      version: 6,
    } as ModelRide & { payment_method_id: null; payment_method_type: string };

    const staleResponses: Array<Record<string, unknown>> = [
      { id: 'r1', payment_status: 'pending', payment_method_type: 'cash', payment_paid_at: null },
      { id: 'r1', payment_status: 'failed', payment_method_type: 'cash', payment_paid_at: null },
      { id: 'r1', payment_status: 'unexpected', payment_method_type: 'cash' },
      { id: 'r1', payment_status: 'pending' },
      { id: 'r1', payment_status: 'paid', payment_method_type: 'unknown' },
      { id: 'r1', payment_status: 'paid', payment_method_type: 'card', payment_method_id: 'pm-stale' },
    ];
    for (const response of staleResponses) {
      const merged = mergeRidePaymentFields(paidCash, response as unknown as ModelRide);
      expect(merged).toMatchObject({
        id: 'r1',
        payment_status: 'paid',
        payment_method_type: 'cash',
        payment_method_id: null,
        payment_paid_at: '2026-12-30T10:00:00Z',
        payment_failed_at: null,
        payment_failure_reason: '',
        version: 6,
      });
    }

    const freshPaidCash = mergeRidePaymentFields(paidCash, {
      id: 'r1',
      payment_status: 'paid',
      payment_method_type: 'cash',
      payment_paid_at: '2026-12-30T11:00:00Z',
      version: 7,
    } as ModelRide & { payment_method_type: string });
    expect(freshPaidCash).toMatchObject({
      payment_status: 'paid',
      payment_method_type: 'cash',
      payment_paid_at: '2026-12-30T11:00:00Z',
      version: 7,
    });
  });
});

describe('receipt payment method parsing and status copy', () => {
  it('parses additive receipt payment method and maps Cash/card/wallet labels', () => {
    expect(receiptPaymentMethodSummary({
      payment_id: 'pay-1',
      status: 'paid',
      payment_method_type: 'cash',
      amount_cents: 500,
    })).toEqual({
      methodType: 'cash',
      methodLabel: 'Cash',
      statusKey: 'paid',
      statusLabel: 'Payment received',
    });
    expect(receiptPaymentMethodSummary({
      status: 'paid',
      payment_method_type: 'card',
    })).toEqual({
      methodType: 'card',
      methodLabel: 'Card',
      statusKey: 'paid',
      statusLabel: 'Paid',
    });
    expect(receiptPaymentMethodSummary({
      status: 'paid',
      payment_method_type: 'wallet',
    })).toEqual({
      methodType: 'wallet',
      methodLabel: 'Wallet',
      statusKey: 'paid',
      statusLabel: 'Paid',
    });
    expect(receiptPaymentMethodSummary({
      status: 'pending',
      payment_method_type: 'cash',
    })).toEqual({
      methodType: 'cash',
      methodLabel: 'Cash',
      statusKey: 'pending',
      statusLabel: 'Payment pending',
    });
    expect(receiptPaymentMethodSummary({
      status: 'failed',
      payment_method_type: 'card',
    })).toEqual({
      methodType: 'card',
      methodLabel: 'Card',
      statusKey: 'failed',
      statusLabel: 'Payment failed',
    });
    expect(receiptPaymentMethodSummary({
      status: 'paid',
    })).toEqual({
      methodType: 'unknown',
      methodLabel: 'Payment method',
      statusKey: 'paid',
      statusLabel: 'Paid',
    });
    expect(receiptPaymentMethodSummary({
      status: 'paid',
      payment_method_type: 'CASH',
    })).toEqual({
      methodType: 'unknown',
      methodLabel: 'Payment method',
      statusKey: 'paid',
      statusLabel: 'Paid',
    });
    expect(receiptPaymentMethodSummary({
      status: 'paid',
      payment_method_type: null,
    })).toEqual({
      methodType: 'unknown',
      methodLabel: 'Payment method',
      statusKey: 'paid',
      statusLabel: 'Paid',
    });
    expect(receiptPaymentMethodSummary({ status: 'settled' })).toEqual({
      methodType: 'unknown',
      methodLabel: 'Payment method',
      statusKey: 'unknown',
      statusLabel: 'Not reported',
    });
    expect(receiptPaymentMethodSummary({})).toMatchObject({
      statusKey: 'unknown',
      statusLabel: 'Not reported',
    });
    expect(receiptPaymentMethodSummary(null)).toBeUndefined();
    expect(receiptPaymentMethodSummary('paid')).toBeUndefined();
    expect(receiptPaymentMethodSummary([])).toBeUndefined();
  });

  it('maps method-aware receipt status copy without inferring Cash', () => {
    expect(receiptPaymentStatusCopyWithMethod('paid', 'cash'))
      .toEqual({ key: 'paid', label: 'Payment received' });
    expect(receiptPaymentStatusCopyWithMethod(' PAID ', 'card'))
      .toEqual({ key: 'paid', label: 'Paid' });
    expect(receiptPaymentStatusCopyWithMethod('paid', 'wallet'))
      .toEqual({ key: 'paid', label: 'Paid' });
    expect(receiptPaymentStatusCopyWithMethod('paid', 'unknown'))
      .toEqual({ key: 'paid', label: 'Paid' });
    expect(receiptPaymentStatusCopyWithMethod('pending', 'cash'))
      .toEqual({ key: 'pending', label: 'Payment pending' });
    expect(receiptPaymentStatusCopyWithMethod('settled', 'cash'))
      .toEqual({ key: 'unknown', label: 'Not reported' });
    expect(receiptPaymentStatusCopyWithMethod(undefined, 'cash'))
      .toEqual({ key: 'unknown', label: 'Not reported' });
  });
});
