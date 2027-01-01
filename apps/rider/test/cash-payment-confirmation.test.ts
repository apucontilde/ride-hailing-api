import { describe, expect, it } from 'vitest';
import type { HandlerRideReceiptResponse, ModelRide } from '@ride-hailing/api-client';
import { ApiFailure } from '@poc/core';
import {
  cashConfirmationReceiptTotalLabel,
  cashPaymentConfirmationEligibility,
  classifyCashReportFailure,
  createCashPaymentConfirmationController,
  submitCashPaymentReport,
} from '../src/features/payments/cashPaymentConfirmation';
import {
  isCashPaymentReported,
  mergeRidePaymentFields,
  parseCashPaymentReportedAt,
  paymentPatchFromRideMessage,
  paymentStatusFromRide,
  preserveConfirmedCashPaymentFields,
} from '../src/features/payments/payments';

type RideOverrides = Partial<Omit<ModelRide, 'payment_method_type'>> & {
  readonly payment_method_type?: unknown;
  readonly cash_payment_reported_at?: unknown;
};

function ride(overrides: RideOverrides = {}): ModelRide {
  return {
    id: 'ride-1',
    status: 'completed',
    payment_status: 'pending',
    payment_method_type: 'cash',
    ...overrides,
  } as unknown as ModelRide;
}

function receipt(
  overrides: {
    readonly grandTotalMinor?: unknown;
    readonly currency?: unknown;
    readonly exponent?: unknown;
  } = {},
): HandlerRideReceiptResponse {
  return {
    receipt: {
      breakdown: {
        grand_total_minor: overrides.grandTotalMinor ?? 1991,
        currency: overrides.currency ?? 'USD',
        minor_unit_exponent: overrides.exponent ?? 2,
      },
    },
  } as unknown as HandlerRideReceiptResponse;
}

describe('rider Cash confirmation eligibility matrix', () => {
  it('allows only completed + strict Cash + pending + unreported', () => {
    const eligible = cashPaymentConfirmationEligibility(ride());
    expect(eligible).toEqual({
      eligible: true,
      reported: false,
      manualAction: true,
      paid: false,
    });

    // Paid / reported never prompt or offer the manual action.
    expect(cashPaymentConfirmationEligibility(ride({ payment_status: 'paid' })).eligible).toBe(false);
    expect(cashPaymentConfirmationEligibility(ride({ payment_status: 'paid' })).paid).toBe(true);
    const reported = ride({ cash_payment_reported_at: '2027-01-01T10:00:00Z' });
    expect(cashPaymentConfirmationEligibility(reported)).toEqual({
      eligible: false,
      reported: true,
      manualAction: false,
      paid: false,
    });

    // Card/wallet, active, cancelled, failed, unknown/missing method never show.
    for (const overrides of [
      { payment_method_type: 'card' },
      { payment_method_type: 'wallet' },
      { payment_method_type: 'Cash' },
      { payment_method_type: 'bogus' },
      { payment_method_type: undefined },
      { payment_method_type: null },
      { status: 'accepted' },
      { status: 'in_progress' },
      { status: 'pending' },
      { status: 'cancelled' },
      { status: 'cancelled_by_driver' },
      { payment_status: 'failed' },
      { payment_status: 'unknown' },
      { payment_status: undefined },
      { id: undefined },
      { id: '' },
    ] as RideOverrides[]) {
      const result = cashPaymentConfirmationEligibility(ride(overrides));
      expect(result.eligible, JSON.stringify(overrides)).toBe(false);
      expect(result.manualAction, JSON.stringify(overrides)).toBe(false);
    }
    // Non-object/garbage is never eligible.
    expect(cashPaymentConfirmationEligibility(null).eligible).toBe(false);
    expect(cashPaymentConfirmationEligibility('cash').eligible).toBe(false);
    // Status override is authoritative over a stale ride.status.
    expect(cashPaymentConfirmationEligibility(
      ride({ status: 'in_progress' }),
      'completed',
    ).eligible).toBe(true);
    expect(cashPaymentConfirmationEligibility(
      ride({ status: 'completed' }),
      'cancelled',
    ).eligible).toBe(false);
  });
});

describe('rider Cash confirmation receipt total', () => {
  it('formats only a valid server total and never fabricates one', () => {
    expect(cashConfirmationReceiptTotalLabel(receipt())).toBe('$19.91');
    expect(cashConfirmationReceiptTotalLabel(receipt({ currency: 'CRC', exponent: 2, grandTotalMinor: 12345 })))
      .toContain('123.45');
    expect(cashConfirmationReceiptTotalLabel({
      receipt: { breakdown: { currency: 'USD', minor_unit_exponent: 2 } },
    } as unknown as HandlerRideReceiptResponse)).toBeUndefined();
    expect(cashConfirmationReceiptTotalLabel(receipt({ grandTotalMinor: -5 }))).toBeUndefined();
    expect(cashConfirmationReceiptTotalLabel(receipt({ grandTotalMinor: 1.5 }))).toBeUndefined();
    expect(cashConfirmationReceiptTotalLabel(receipt({ currency: 'US' }))).toBeUndefined();
    expect(cashConfirmationReceiptTotalLabel(receipt({ exponent: -1 }))).toBeUndefined();
    expect(cashConfirmationReceiptTotalLabel(null)).toBeUndefined();
    expect(cashConfirmationReceiptTotalLabel({ receipt: {} } as never)).toBeUndefined();
  });
});

describe('rider Cash confirmation controller lifecycle', () => {
  it('auto-prompts once per ride/session and respects Not now + manual reopen', () => {
    let keys = 0;
    const controller = createCashPaymentConfirmationController({
      newKey: () => `key-${++keys}`,
    });
    expect(controller.autoPrompt({
      accountKey: 'user:rider-1',
      rideId: 'ride-1',
      eligible: true,
      total: '$19.91',
      expectedVersion: 4,
    })).toBe(true);
    const opened = controller.getActiveWindow();
    expect(opened?.total).toEqual({ status: 'ready', total: '$19.91' });
    expect(opened?.expectedVersion).toBe(4);
    // Never auto-prompts twice.
    expect(controller.autoPrompt({
      accountKey: 'user:rider-1',
      rideId: 'ride-1',
      eligible: true,
      total: '$19.91',
    })).toBe(false);
    // Dismiss records Not now for that ride; wait busy blocked.
    expect(controller.dismiss('user:rider-1', 'ride-1')).toBe(true);
    expect(controller.getActiveWindow()).toBeUndefined();
    expect(controller.getPromptStatus('user:rider-1', 'ride-1')).toBe('dismissed');
    expect(controller.autoPrompt({
      accountKey: 'user:rider-1',
      rideId: 'ride-1',
      eligible: true,
      total: '$19.91',
    })).toBe(false);
    // Manual reopen stays available while pending.
    expect(controller.openManual({
      accountKey: 'user:rider-1',
      rideId: 'ride-1',
    })).toBe(true);
    expect(controller.getActiveWindow()?.total).toEqual({ status: 'loading' });
    expect(controller.totalResolved('user:rider-1', 'ride-1', '$19.91')).toBe(true);
    // Duplicate manual open does not reset the window.
    expect(controller.openManual({
      accountKey: 'user:rider-1',
      rideId: 'ride-1',
    })).toBe(false);
  });

  it('scopes prompt state per account + ride and clears on sign-out', () => {
    const controller = createCashPaymentConfirmationController({ newKey: () => 'k1' });
    expect(controller.autoPrompt({
      accountKey: 'user:a',
      rideId: 'ride-1',
      eligible: true,
      total: '$5.00',
    })).toBe(true);
    controller.dismiss('user:a', 'ride-1');
    // Different account sees its own unseen state.
    expect(controller.getPromptStatus('user:b', 'ride-1')).toBe('unseen');
    expect(controller.autoPrompt({
      accountKey: 'user:b',
      rideId: 'ride-1',
      eligible: true,
      total: '$5.00',
    })).toBe(true);
    controller.dismiss('user:b', 'ride-1');
    // Different ride under same account is independent.
    expect(controller.getPromptStatus('user:a', 'ride-2')).toBe('unseen');
    controller.resetSession();
    expect(controller.getPromptStatus('user:a', 'ride-1')).toBe('unseen');
    expect(controller.autoPrompt({
      accountKey: 'user:a',
      rideId: 'ride-1',
      eligible: true,
      total: '$5.00',
    })).toBe(true);
  });

  it('closes and permanently blocks reopen after paid/reported (stale snapshot guard)', () => {
    const controller = createCashPaymentConfirmationController({ newKey: () => 'k1' });
    controller.autoPrompt({
      accountKey: 'user:a',
      rideId: 'ride-1',
      eligible: true,
      total: '$5.00',
    });
    expect(controller.markPaid('user:a', 'ride-1')).toBe(true);
    expect(controller.getActiveWindow()).toBeUndefined();
    expect(controller.getPromptStatus('user:a', 'ride-1')).toBe('paid');
    // A late pending snapshot cannot reopen the window or manual action.
    expect(controller.autoPrompt({
      accountKey: 'user:a',
      rideId: 'ride-1',
      eligible: true,
      total: '$5.00',
    })).toBe(false);
    expect(controller.openManual({
      accountKey: 'user:a',
      rideId: 'ride-1',
    })).toBe(false);

    // Reported state blocks the same way.
    controller.autoPrompt({
      accountKey: 'user:a',
      rideId: 'ride-2',
      eligible: true,
      total: '$6.00',
    });
    expect(controller.markReported('user:a', 'ride-2')).toBe(true);
    expect(controller.openManual({ accountKey: 'user:a', rideId: 'ride-2' })).toBe(false);
  });

  it('blocks total-less report and enforces single-flight + key reuse only on retry', () => {
    let keys = 0;
    const controller = createCashPaymentConfirmationController({
      newKey: () => `key-${++keys}`,
    });
    controller.autoPrompt({
      accountKey: 'user:a',
      rideId: 'ride-1',
      eligible: true,
    });
    expect(controller.beginReport('user:a', 'ride-1')).toBeUndefined();
    controller.totalResolved('user:a', 'ride-1', '$5.00');
    const first = controller.beginReport('user:a', 'ride-1');
    expect(first).toEqual({
      accountKey: 'user:a',
      rideId: 'ride-1',
      idempotencyKey: 'key-1',
    });
    // Single-flight: busy blocks another press.
    expect(controller.beginReport('user:a', 'ride-1')).toBeUndefined();
    expect(controller.retryReport('user:a', 'ride-1')).toBeUndefined();
    controller.reportFailed('user:a', 'ride-1', { message: 'Offline', retryable: true });
    const retry = controller.retryReport('user:a', 'ride-1');
    expect(retry?.idempotencyKey).toBe('key-1');
    controller.reportSucceeded('user:a', 'ride-1');
    expect(controller.getActiveWindow()).toBeUndefined();
    expect(controller.getPromptStatus('user:a', 'ride-1')).toBe('reported');
    // A new window after a new session/ride starts with a fresh key.
    controller.resetSession();
    controller.autoPrompt({
      accountKey: 'user:a',
      rideId: 'ride-2',
      eligible: true,
      total: '$7.00',
    });
    expect(controller.beginReport('user:a', 'ride-2')?.idempotencyKey).toBe('key-2');
  });

  it('documented status guards for merge/reported timestamps', () => {
    expect(parseCashPaymentReportedAt(' 2027-01-01T00:00:00Z ')).toBe('2027-01-01T00:00:00Z');
    expect(parseCashPaymentReportedAt('')).toBeUndefined();
    expect(parseCashPaymentReportedAt(null)).toBeUndefined();
    expect(isCashPaymentReported({ cash_payment_reported_at: '2027-01-01T00:00:00Z' })).toBe(true);
    expect(isCashPaymentReported({ cash_payment_reported_at: null })).toBe(false);

    const reported = ride({ cash_payment_reported_at: '2027-01-01T00:00:00Z' });
    // A stale pending snapshot without reported_at never clears the advisory flag.
    const preserved = preserveConfirmedCashPaymentFields(reported, ride({ version: 9 }));
    expect(preserved.cash_payment_reported_at).toBe('2027-01-01T00:00:00Z');
    const merged = mergeRidePaymentFields(reported, ride({
      cash_payment_reported_at: '2027-01-01T00:00:00Z',
      version: 5,
    }));
    expect(merged.cash_payment_reported_at).toBe('2027-01-01T00:00:00Z');
    // Stale version never regresses reported state.
    const stale = mergeRidePaymentFields(
      ride({ cash_payment_reported_at: '2027-01-01T00:00:00Z', version: 5 }),
      ride({ payment_status: 'pending', version: 4 }),
    );
    expect(stale.cash_payment_reported_at).toBe('2027-01-01T00:00:00Z');
    const patch = paymentPatchFromRideMessage({
      ride_id: 'ride-1',
      cash_payment_reported_at: '2027-01-01T00:00:00Z',
    } as never);
    expect(patch?.cash_payment_reported_at).toBe('2027-01-01T00:00:00Z');
    expect(paymentStatusFromRide(reported).cashPaymentReportedAt).toBe('2027-01-01T00:00:00Z');
  });
});

describe('rider Cash report submission', () => {
  it('calls the endpoint once with the idempotency key and applies reported_at without claiming paid', async () => {
    const calls: Array<{ id: string; key: string; version?: number }> = [];
    const response = {
      ride: ride({
        cash_payment_reported_at: '2027-01-01T10:00:00Z',
        version: 6,
        payment_status: 'pending',
      }),
      stops: [],
    };
    const outcome = await submitCashPaymentReport({
      reportCashPayment: async (id, key, version) => {
        calls.push({ id, key, ...(version !== undefined ? { version } : {}) });
        return response;
      },
      isCurrent: () => true,
    }, {
      rideId: 'ride-1',
      idempotencyKey: 'key-1',
      expectedVersion: 5,
    });
    expect(calls).toEqual([{ id: 'ride-1', key: 'key-1', version: 5 }]);
    expect(outcome.kind).toBe('reported');
    if (outcome.kind !== 'reported') return;
    expect(outcome.reportedAt).toBe('2027-01-01T10:00:00Z');
    expect(outcome.ride.cash_payment_reported_at).toBe('2027-01-01T10:00:00Z');
    expect(outcome.ride.payment_status).toBe('pending');
    expect(paymentStatusFromRide(outcome.ride)).toMatchObject({
      status: 'pending',
      methodType: 'cash',
      cashPaymentReportedAt: '2027-01-01T10:00:00Z',
    });
  });

  it('rejects a response without reported_at and keeps the public retryable error', async () => {
    const outcome = await submitCashPaymentReport({
      reportCashPayment: async () => ({
        ride: ride({ payment_status: 'pending' }),
      }),
      isCurrent: () => true,
    }, { rideId: 'ride-1', idempotencyKey: 'key-1' });
    expect(outcome.kind).toBe('error');
    if (outcome.kind === 'error') {
      expect(outcome.retryable).toBe(true);
      expect(outcome.message).toContain('could not be verified');
    }
  });

  it('classifies retryable failure + verbatim public message, and ignores stale attempts', async () => {
    const failure = await submitCashPaymentReport({
      reportCashPayment: async () => {
        throw new ApiFailure({
          status: 503,
          code: 'INTERNAL',
          message: 'Cash service unavailable. Please try again.',
          retryable: true,
        });
      },
      isCurrent: () => true,
    }, { rideId: 'ride-1', idempotencyKey: 'key-1' });
    expect(failure).toEqual({
      kind: 'error',
      message: 'Cash service unavailable. Please try again.',
      retryable: true,
    });
    expect(classifyCashReportFailure(new ApiFailure({
      status: 409,
      code: 'CONFLICT',
      message: 'cash payment can only be reported after the ride is completed',
      retryable: false,
    })).kind).toBe('conflict');
    expect(classifyCashReportFailure(new ApiFailure({
      status: 404,
      code: 'NOT_FOUND',
      message: 'ride not found',
      retryable: false,
    })).kind).toBe('unavailable');

    let called = 0;
    const ignored = await submitCashPaymentReport({
      reportCashPayment: async () => {
        called += 1;
        return {};
      },
      isCurrent: () => false,
    }, { rideId: 'ride-1', idempotencyKey: 'key-1' });
    expect(ignored.kind).toBe('ignored');
    expect(called).toBe(0);
  });
});
