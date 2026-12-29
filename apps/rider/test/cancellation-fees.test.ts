import { describe, expect, it, vi } from 'vitest';
import type { ModelRide } from '@ride-hailing/api-client';
import { canConfirmCancellation, type CancellationOptionView } from '@poc/ui';
import {
  buildCancellationRequest,
  cancellationDeadlineExpired,
  cancellationDeadlineKey,
  cancellationOptionCost,
  cancellationOptionDeadlineHint,
  cancellationResultFromRide,
  classifyCancellationFailure,
  formatCancellationMinor,
  isCancellationPreviewCurrent,
  parseRiderCancellationPreview,
  previewOptionsForSheet,
  selectCancellationReason,
  shouldRefetchPreviewOnDeadline,
  submitCancellation,
} from '../src/features/ride/cancelFlow';
import {
  initialRiderLifecycleState,
  riderLifecycleReducer,
} from '../src/features/ride/state';
import {
  cancellationFeeRetryErrorState,
  receiptBreakdown,
  receiptCancellationFromFeeAttemptResponse,
  receiptCancellationSummary,
} from '../src/features/ride/receiptBreakdown';
import { historyRowFromRide } from '../src/features/history/history';

vi.mock('react-native', () => ({
  Platform: { OS: 'web' },
  View: () => null,
  Text: () => null,
  Pressable: () => null,
  TextInput: () => null,
  ScrollView: () => null,
  SafeAreaView: () => null,
}));

vi.mock('react-native-svg', async () => {
  const React = await import('react');
  const Svg = ({ children }: { children?: import('react').ReactNode }) =>
    React.createElement('svg', null, children);
  const shape = (name: string) => (props: Record<string, unknown>) =>
    React.createElement(name, props);
  return {
    default: Svg,
    Circle: shape('circle'),
    Line: shape('line'),
    Path: shape('path'),
    Polygon: shape('polygon'),
    Polyline: shape('polyline'),
    Rect: shape('rect'),
  };
});

function option(overrides: Partial<CancellationOptionView> = {}): CancellationOptionView {
  return {
    reasonCode: 'rider_changed_plan',
    label: 'Rider changed plans',
    faultParty: 'rider',
    chargeable: true,
    feeCents: 350,
    currency: 'USD',
    waiverReason: '',
    ...overrides,
  };
}

function makeRide(id: string, status: string, overrides: Partial<ModelRide> = {}): ModelRide {
  return {
    id,
    status,
    pickup_lat: 9.93,
    pickup_lng: -84.08,
    dropoff_lat: 9.94,
    dropoff_lng: -84.09,
    ...overrides,
  } as ModelRide;
}

describe('rider cancellation preview and confirm payload', () => {
  it('parses server options, keeps only still-valid selections, and gates confirm', () => {
    const preview = parseRiderCancellationPreview({
      ride_id: 'ride-1',
      status: 'accepted',
      actor: 'rider',
      as_of: '2026-12-29T12:00:00Z',
      currency: 'USD',
      cancellable: true,
      options: [
        {
          reason_code: 'rider_changed_plan',
          label: 'Rider changed plans',
          fault_party: 'rider',
          chargeable: true,
          fee_cents: 350,
          currency: 'USD',
          waiver_reason: '',
        },
        { reason_code: '', label: 'bad', fee_cents: 100 },
      ],
    });

    expect(preview.cancellable).toBe(true);
    expect(preview.options.map((entry) => entry.reasonCode)).toEqual(['rider_changed_plan']);
    expect(previewOptionsForSheet(preview)).toBe(preview.options);
    expect(previewOptionsForSheet({ ...preview, cancellable: false })).toEqual([]);

    const selected = selectCancellationReason(preview.options, 'rider_changed_plan');
    expect(selected).toBe('rider_changed_plan');
    expect(selectCancellationReason(preview.options, 'removed_reason')).toBeUndefined();

    expect(canConfirmCancellation({
      loading: false,
      busy: false,
      cancellable: preview.cancellable,
      optionCount: preview.options.length,
      selectedReasonCode: selected,
    })).toBe(true);
    expect(canConfirmCancellation({
      loading: true,
      busy: false,
      cancellable: preview.cancellable,
      optionCount: preview.options.length,
      selectedReasonCode: selected,
    })).toBe(false);
    expect(canConfirmCancellation({
      loading: false,
      busy: false,
      cancellable: false,
      optionCount: 0,
      selectedReasonCode: selected,
    })).toBe(false);
  });

  it('builds an explicit reason_code + trimmed optional note request with one key', () => {
    const request = buildCancellationRequest({
      rideId: 'ride-1',
      reasonCode: ' rider_changed_plan ',
      note: '  plans changed  ',
      idempotencyKey: 'idem-1',
    });

    expect(request).toEqual({
      rideId: 'ride-1',
      reasonCode: 'rider_changed_plan',
      note: 'plans changed',
      idempotencyKey: 'idem-1',
      body: { reason_code: 'rider_changed_plan', note: 'plans changed' },
    });
    expect(request.body).not.toHaveProperty('detail');

    const blank = buildCancellationRequest({
      rideId: 'ride-1',
      reasonCode: 'rider_changed_plan',
      note: '   ',
      idempotencyKey: 'idem-2',
    });
    expect(blank.note).toBeUndefined();
    expect(blank.body).toEqual({ reason_code: 'rider_changed_plan' });
  });

  it('guards stale preview responses by ride id and request generation', () => {
    expect(isCancellationPreviewCurrent({
      requestGeneration: 1,
      currentGeneration: 1,
      requestRideId: 'ride-1',
      currentRideId: 'ride-1',
      previewRideId: 'ride-1',
    })).toBe(true);
    expect(isCancellationPreviewCurrent({
      requestGeneration: 1,
      currentGeneration: 2,
      requestRideId: 'ride-1',
      currentRideId: 'ride-1',
      previewRideId: 'ride-1',
    })).toBe(false);
    expect(isCancellationPreviewCurrent({
      requestGeneration: 1,
      currentGeneration: 1,
      requestRideId: 'ride-1',
      currentRideId: 'ride-2',
      previewRideId: 'ride-1',
    })).toBe(false);
    expect(isCancellationPreviewCurrent({
      requestGeneration: 1,
      currentGeneration: 1,
      requestRideId: 'ride-1',
      currentRideId: 'ride-1',
      previewRideId: 'other-ride',
    })).toBe(false);
  });
});

describe('cancellation fee rendering and deadlines', () => {
  it('renders free waiver copy vs formatted server minor units with no client math', () => {
    const free = option({
      chargeable: false,
      feeCents: 0,
      waiverReason: 'free_window',
      faultParty: 'none',
    });
    expect(cancellationOptionCost(free, 'USD').primary).toBe('Free cancellation window');
    expect(cancellationOptionCost(free, 'USD').detail).toBe('Fault: No fault');

    const chargeable = option();
    expect(cancellationOptionCost(chargeable, 'USD').primary).toBe('$3.50');
    expect(cancellationOptionCost(option({ currency: 'JPY', feeCents: 500 }), 'JPY').primary)
      .toContain('500');
    expect(cancellationOptionCost(option({ currency: '', feeCents: 125 }), 'USD').primary)
      .toBe('$1.25');
    expect(formatCancellationMinor(350, '')).toBe('Fee unavailable');
    expect(formatCancellationMinor(350, 'USD')).not.toBe('Fee unavailable');
  });

  it('shows informational deadline hints from an injected clock and refetches once on expiry', () => {
    const freeUntil = '2026-12-29T12:05:00Z';
    const timed = option({ freeCancelUntil: freeUntil });
    const before = Date.parse('2026-12-29T12:00:00Z');
    const after = Date.parse('2026-12-29T12:06:00Z');

    expect(cancellationOptionDeadlineHint(timed, before)).toBe('Free cancellation for 5 min');
    expect(cancellationOptionDeadlineHint(timed, after))
      .toContain('re-checked by the server');
    expect(cancellationDeadlineExpired(timed, before)).toBe(false);
    expect(cancellationDeadlineExpired(timed, after)).toBe(true);
    const key = cancellationDeadlineKey(timed);
    expect(key).toBe(`rider_changed_plan:${freeUntil}`);
    expect(shouldRefetchPreviewOnDeadline(timed, before, undefined)).toBe(false);
    expect(shouldRefetchPreviewOnDeadline(timed, after, undefined)).toBe(true);
    expect(shouldRefetchPreviewOnDeadline(timed, after, key)).toBe(false);
  });
});

describe('cancellation failure mapping and reconciliation', () => {
  it('maps 409/404/422/500/network failures with verbatim messages and retry policy', () => {
    const conflict = classifyCancellationFailure({
      status: 409,
      code: 'CONFLICT',
      message: 'Ride can no longer be cancelled',
    });
    expect(conflict).toMatchObject({
      kind: 'conflict',
      message: 'Ride can no longer be cancelled',
      reconcile: true,
      ambiguous: false,
      closeSheetOnTerminal: true,
      retryable: false,
    });

    const notFound = classifyCancellationFailure({
      status: 404,
      code: 'NOT_FOUND',
      message: 'Ride not found',
    });
    expect(notFound).toMatchObject({ kind: 'not_found', message: 'Ride not found', reconcile: true });

    const validation = classifyCancellationFailure({
      status: 422,
      code: 'VALIDATION_ERROR',
      message: 'Cancellation note must be 500 characters or fewer',
    });
    expect(validation).toMatchObject({
      kind: 'validation',
      message: 'Cancellation note must be 500 characters or fewer',
      reconcile: false,
    });

    const server = classifyCancellationFailure({
      status: 500,
      code: 'INTERNAL',
      message: 'Failed to cancel ride',
      retryable: true,
    });
    expect(server).toMatchObject({
      kind: 'server',
      message: 'Failed to cancel ride',
      reconcile: false,
      retryable: true,
    });

    const network = classifyCancellationFailure({
      status: 0,
      code: 'INTERNAL',
      message: 'The service is unavailable. Please try again.',
      retryable: true,
    });
    expect(network).toMatchObject({
      kind: 'network',
      message: 'The service is unavailable. Please try again.',
      reconcile: true,
      ambiguous: true,
      retryable: true,
    });
  });

  it('submits one keyed attempt and applies the authoritative 200 cancellation snapshot', async () => {
    const cancel = vi.fn(async () => ({
      ride: makeRide('ride-1', 'cancelled', {
        cancelled_by: 'rider',
        cancellation_reason_code: 'rider_changed_plan',
        cancellation_reason_label: 'Rider changed plans',
        cancellation_note: 'plans changed',
        cancellation_fee_cents: 350,
        cancellation_currency: 'USD',
        cancellation_fee_waiver_reason: '',
      }),
    }));
    const reconcile = vi.fn();

    const outcome = await submitCancellation({
      rideId: 'ride-1',
      reasonCode: 'rider_changed_plan',
      note: '  plans changed  ',
      idempotencyKey: 'idem-once',
      cancel,
      reconcile,
      isCurrent: () => true,
      failureFrom: (error) => error as never,
    });

    expect(cancel).toHaveBeenCalledTimes(1);
    expect(cancel).toHaveBeenCalledWith(
      'ride-1',
      { reasonCode: 'rider_changed_plan', note: 'plans changed' },
      'idem-once',
    );
    expect(reconcile).not.toHaveBeenCalled();
    expect(outcome).toMatchObject({
      kind: 'cancelled',
      result: {
        rideId: 'ride-1',
        reasonCode: 'rider_changed_plan',
        reasonLabel: 'Rider changed plans',
        note: 'plans changed',
        cancelledByLabel: 'Cancelled by rider',
        feeLabel: '$3.50',
        free: false,
      },
    });
  });

  it('reconciles 409 and 404 once without auto-resubmitting cancel', async () => {
    for (const failure of [
      { status: 409, code: 'CONFLICT', message: 'Ride can no longer be cancelled' },
      { status: 404, code: 'NOT_FOUND', message: 'Ride not found' },
    ]) {
      const cancel = vi.fn(async () => {
        throw failure;
      });
      const reconcile = vi.fn(async () => ({
        ride: makeRide('ride-1', 'in_progress'),
      }));
      const outcome = await submitCancellation({
        rideId: 'ride-1',
        reasonCode: 'rider_changed_plan',
        idempotencyKey: 'idem-conflict',
        cancel,
        reconcile,
        isCurrent: () => true,
        failureFrom: (error) => error as never,
      });

      expect(cancel).toHaveBeenCalledTimes(1);
      expect(reconcile).toHaveBeenCalledTimes(1);
      expect(outcome).toMatchObject({
        kind: 'conflict',
        message: failure.message,
        reconciled: { ride: { id: 'ride-1', status: 'in_progress' } },
      });
      if (outcome.kind === 'conflict') {
        expect(outcome.plan.reconcile).toBe(true);
        expect(outcome.plan.ambiguous).toBe(false);
      }
    }
  });

  it('keeps 422 and 500 errors verbatim without reconciling or retrying', async () => {
    for (const failure of [
      {
        status: 422,
        code: 'VALIDATION_ERROR',
        message: 'Cancellation note must be 500 characters or fewer',
        expectedKind: 'validation',
      },
      {
        status: 500,
        code: 'INTERNAL',
        message: 'Failed to cancel ride',
        retryable: true,
        expectedKind: 'server',
      },
    ]) {
      const cancel = vi.fn(async () => {
        throw failure;
      });
      const reconcile = vi.fn(async () => ({ ride: makeRide('ride-1', 'accepted') }));
      const outcome = await submitCancellation({
        rideId: 'ride-1',
        reasonCode: 'rider_changed_plan',
        idempotencyKey: 'idem-fail',
        cancel,
        reconcile,
        isCurrent: () => true,
        failureFrom: (error) => error as never,
      });
      expect(cancel).toHaveBeenCalledTimes(1);
      expect(reconcile).not.toHaveBeenCalled();
      expect(outcome).toMatchObject({
        kind: 'failed',
        message: failure.message,
        plan: { kind: failure.expectedKind },
      });
    }
  });

  it('reconciles ambiguous network failures through current-ride recovery with no auto-retry', async () => {
    const failure = {
      status: 0,
      code: 'INTERNAL',
      message: 'The service is unavailable. Please try again.',
      retryable: true,
    };
    const cancel = vi.fn(async () => {
      throw failure;
    });
    const reconcile = vi.fn(async () => ({ ride: makeRide('ride-1', 'accepted') }));
    const outcome = await submitCancellation({
      rideId: 'ride-1',
      reasonCode: 'rider_changed_plan',
      idempotencyKey: 'idem-network',
      cancel,
      reconcile,
      isCurrent: () => true,
      failureFrom: (error) => error as never,
    });

    expect(cancel).toHaveBeenCalledTimes(1);
    expect(reconcile).toHaveBeenCalledTimes(1);
    expect(outcome).toMatchObject({
      kind: 'ambiguous',
      message: failure.message,
      plan: { ambiguous: true, reconcile: true },
      reconciled: { ride: { id: 'ride-1', status: 'accepted' } },
    });

    // Reconciliation failure stays ambiguous and still never resubmits.
    const cancelAgain = vi.fn(async () => {
      throw failure;
    });
    const reconcileFail = vi.fn(async () => {
      throw new Error('offline');
    });
    const unresolved = await submitCancellation({
      rideId: 'ride-1',
      reasonCode: 'rider_changed_plan',
      idempotencyKey: 'idem-network-2',
      cancel: cancelAgain,
      reconcile: reconcileFail,
      isCurrent: () => true,
      failureFrom: (error) => error as never,
    });
    expect(cancelAgain).toHaveBeenCalledTimes(1);
    expect(reconcileFail).toHaveBeenCalledTimes(1);
    expect(unresolved).toMatchObject({ kind: 'ambiguous', message: failure.message });
    expect(unresolved).not.toHaveProperty('reconciled');
  });

  it('drops stale submit/WS results after cancellation or another ride', async () => {
    const cancel = vi.fn(async () => ({ ride: makeRide('ride-1', 'cancelled') }));
    const stale = await submitCancellation({
      rideId: 'ride-1',
      reasonCode: 'rider_changed_plan',
      idempotencyKey: 'idem-stale',
      cancel,
      reconcile: async () => ({ ride: null }),
      isCurrent: () => false,
      failureFrom: (error) => error as never,
    });
    expect(stale).toEqual({ kind: 'stale' });
    expect(cancel).not.toHaveBeenCalled();

    let current = true;
    const late = await submitCancellation({
      rideId: 'ride-1',
      reasonCode: 'rider_changed_plan',
      idempotencyKey: 'idem-late',
      cancel: async () => {
        current = false;
        return { ride: makeRide('ride-1', 'cancelled') };
      },
      reconcile: async () => ({ ride: null }),
      isCurrent: () => current,
      failureFrom: (error) => error as never,
    });
    expect(late).toEqual({ kind: 'stale' });

    let state = initialRiderLifecycleState('home');
    state = riderLifecycleReducer(state, {
      type: 'rideCreated',
      ride: makeRide('ride-1', 'accepted'),
      stops: [],
    });
    state = riderLifecycleReducer(state, { type: 'cancelSucceeded', rideId: 'ride-1' });
    expect(state).toMatchObject({
      stage: 'home',
      ride: null,
      terminalRideId: 'ride-1',
      terminalStatus: 'cancelled',
    });
    expect(riderLifecycleReducer(state, {
      type: 'rideUpdated',
      message: { type: 'ride.updated', ride_id: 'ride-1', status: 'accepted' },
    })).toBe(state);
    expect(riderLifecycleReducer(state, {
      type: 'rideRestored',
      ride: makeRide('ride-1', 'pending'),
      stops: [],
    })).toBe(state);
  });
});

describe('receipt cancellation parsing and fee retry states', () => {
  it('parses owner-rider cancellation reason/note/fee/waiver/payment without conflation', () => {
    const result = receiptBreakdown({
      breakdown: {
        currency: 'USD',
        minor_unit_exponent: 2,
        grand_total_minor: 99999,
        base_fare_minor: 5000,
      } as never,
      cancellation: {
        cancelled_by: 'rider',
        reason_code: 'rider_changed_plan',
        reason_label: 'Rider changed plans',
        note: 'Plans changed',
        fee_cents: 1250,
        currency: 'USD',
        waiver_reason: '',
        payment: {
          payment_id: 'pay-cancel-1',
          status: 'failed',
          amount_cents: 1250,
          captured_cents: 0,
          refunded_cents: 0,
          chargeback_cents: 0,
          adjustment_cents: 0,
          net_cents: 0,
          currency: 'USD',
        },
      },
    } as never);

    expect(result.cancellation).toMatchObject({
      cancelledBy: 'rider',
      cancelledByLabel: 'Cancelled by rider',
      reasonCode: 'rider_changed_plan',
      reasonLabel: 'Rider changed plans',
      note: 'Plans changed',
      feeCents: 1250,
      currency: 'USD',
      feeLabel: '$12.50',
      free: false,
      canRetryPayment: true,
      paymentAmountLabel: '$12.50',
    });
    expect(result.cancellation?.payment?.statusLabel).toBe('Payment failed');
    expect(result.cancellation?.payment?.rows).toContainEqual({
      testID: 'rider-receipt-payment-amount',
      label: 'Amount',
      value: '$12.50',
    });
    // Cancellation fee stays independent from the fare grand total.
    expect(result.total).toBe('$999.99');
  });

  it('renders free waiver copy and gates retry on failed/pending nonzero amount + fee', () => {
    const free = receiptCancellationSummary({
      fee_cents: 0,
      currency: 'USD',
      waiver_reason: 'free_window',
      reason_code: 'rider_changed_plan',
      reason_label: 'Rider changed plans',
    }, undefined);
    expect(free).toMatchObject({
      feeLabel: 'Free cancellation window',
      waiverLabel: 'Free cancellation window',
      free: true,
      canRetryPayment: false,
    });

    const withPayment = (status: string, amountCents: number, feeCents = 500) =>
      receiptCancellationSummary({
        fee_cents: feeCents,
        currency: 'USD',
        reason_code: 'rider_changed_plan',
        payment: { status, amount_cents: amountCents, currency: 'USD' },
      }, undefined);

    expect(withPayment('failed', 500)?.canRetryPayment).toBe(true);
    expect(withPayment('pending', 500)?.canRetryPayment).toBe(true);
    expect(withPayment('paid', 500)?.canRetryPayment).toBe(false);
    expect(withPayment('failed', 0)?.canRetryPayment).toBe(false);
    expect(withPayment('failed', 500, 0)?.canRetryPayment).toBe(false);
  });

  it('applies a fee-attempt response to the displayed summary and maps 503 non-retryable errors', () => {
    const updated = receiptCancellationFromFeeAttemptResponse({
      receipt: {
        cancellation: {
          cancelled_by: 'rider',
          reason_code: 'rider_changed_plan',
          reason_label: 'Rider changed plans',
          fee_cents: 350,
          currency: 'USD',
          payment: {
            payment_id: 'pay-cancel-1',
            status: 'paid',
            amount_cents: 350,
            captured_cents: 350,
            refunded_cents: 0,
            chargeback_cents: 0,
            adjustment_cents: 0,
            net_cents: 350,
            currency: 'USD',
          },
        },
      },
    });

    expect(updated).toMatchObject({
      feeLabel: '$3.50',
      free: false,
      canRetryPayment: false,
      payment: { statusKey: 'paid', statusLabel: 'Paid' },
    });

    expect(cancellationFeeRetryErrorState({
      code: 'PAYMENT_UNAVAILABLE',
      message: 'Payments are temporarily unavailable.',
    })).toEqual({
      message: 'Payments are temporarily unavailable.',
      nonRetryable: true,
    });
    expect(cancellationFeeRetryErrorState({
      code: 'CONFLICT',
      message: 'A payment attempt is already in progress.',
    })).toEqual({
      message: 'A payment attempt is already in progress.',
      nonRetryable: false,
    });
  });

  it('maps a cancelled history row with reason, cancelled-by, fee/free badge and payment summary', () => {
    const freeRow = historyRowFromRide(makeRide('ride-c1', 'cancelled', {
      cancelled_by: 'driver',
      cancellation_reason_code: 'driver_unavailable',
      cancellation_reason_label: 'Driver unavailable',
      cancellation_fee_cents: 0,
      cancellation_currency: 'USD',
      cancellation_fee_waiver_reason: 'not_liable',
      total_fare: 0,
      fare_currency: 'USD',
    }));
    expect(freeRow.cancellation).toMatchObject({
      reasonLabel: 'Driver unavailable',
      cancelledByLabel: 'Cancelled by driver',
      free: true,
      feeLabel: 'No cancellation fee for you',
    });
    expect(freeRow.cancellation?.payment).toBeUndefined();

    const paymentCancellation = receiptCancellationSummary({
      fee_cents: 500,
      currency: 'USD',
      reason_code: 'rider_changed_plan',
      reason_label: 'Rider changed plans',
      payment: { status: 'failed', amount_cents: 500, currency: 'USD' },
    }, undefined);
    const chargedRow = historyRowFromRide(makeRide('ride-c2', 'cancelled', {
      cancelled_by: 'rider',
      cancellation_reason_code: 'rider_changed_plan',
      cancellation_reason_label: 'Rider changed plans',
      cancellation_fee_cents: 500,
      cancellation_currency: 'USD',
      cancellation_fee_waiver_reason: '',
      total_fare: 0,
      fare_currency: 'USD',
    }), paymentCancellation);

    expect(chargedRow.cancellation).toMatchObject({
      reasonLabel: 'Rider changed plans',
      cancelledByLabel: 'Cancelled by rider',
      free: false,
      feeLabel: '$5.00',
      payment: {
        statusKey: 'failed',
        statusLabel: 'Payment failed',
        amountLabel: '$5.00',
      },
    });
  });

  it('builds the cancel success result only from the server ride snapshot', () => {
    const result = cancellationResultFromRide(makeRide('ride-1', 'cancelled', {
      cancelled_by: 'rider',
      cancellation_reason_code: 'rider_changed_plan',
      cancellation_reason_label: 'Rider changed plans',
      cancellation_note: 'Plans changed',
      cancellation_fee_cents: 300,
      cancellation_currency: 'USD',
      cancellation_fee_waiver_reason: '',
      total_fare: 99,
    }));
    expect(result).toMatchObject({
      rideId: 'ride-1',
      status: 'cancelled',
      reasonCode: 'rider_changed_plan',
      reasonLabel: 'Rider changed plans',
      note: 'Plans changed',
      feeLabel: '$3.00',
      free: false,
    });

    const waived = cancellationResultFromRide(makeRide('ride-2', 'cancelled', {
      cancelled_by: 'driver',
      cancellation_reason_code: 'driver_unavailable',
      cancellation_reason_label: 'Driver unavailable',
      cancellation_fee_cents: 0,
      cancellation_currency: 'USD',
      cancellation_fee_waiver_reason: 'not_liable',
    }));
    expect(waived).toMatchObject({
      free: true,
      feeLabel: 'No cancellation fee for you',
      waiverLabel: 'No cancellation fee for you',
    });

    // Missing server snapshot fields stay honest and never reuse preview data.
    const unknown = cancellationResultFromRide(makeRide('ride-3', 'cancelled'));
    expect(unknown).toMatchObject({
      feeLabel: 'Fee unavailable',
      free: false,
    });
    expect(unknown).not.toHaveProperty('feeCents');
  });
});
