import { describe, expect, it, vi } from 'vitest';
import { ApiFailure } from '@poc/core';
import { driverApi } from '../src/api/client';
import { historyFrom } from '../src/core/history';
import {
  applyPaymentSnapshotToHistoryRide,
  mergeHistoryPaymentStates,
  mergePaymentSnapshots,
} from '../src/core/paymentState';
import {
  createPaymentReceivedController,
} from '../src/core/paymentReceived';
import { receiptFrom, type RidePaymentSnapshot } from '../src/core/receipt';
import {
  PAYMENT_CONFIRM_UNVERIFIED_MESSAGE,
  classifyPaymentConfirmFailure,
  receiptTotalLabel,
  runPaymentConfirmRefreshes,
  submitPaymentConfirm,
} from '../src/features/payment/paymentReceivedFlow';

function keys(...values: string[]): () => string {
  let index = 0;
  return () => values[index++] ?? '';
}

function failure(status: number, message: string, retryable = status >= 500 || status === 429): ApiFailure {
  return new ApiFailure({ status, code: status === 409 || status === 404 ? 'CONFLICT' : 'INTERNAL', message, retryable });
}

const CONFIRM_RESPONSE = {
  ride: {
    id: 'ride-1',
    status: 'completed',
    payment_status: 'paid',
    payment_method_type: 'cash',
    payment_paid_at: '2026-12-30T10:00:00Z',
    version: 6,
  },
  stops: [],
};

describe('payment received flow helpers', () => {
  it('resolves a receipt total only from a complete valid server breakdown', () => {
    expect(receiptTotalLabel(receiptFrom({
      receipt: {
        breakdown: {
          currency: 'USD',
          minor_unit_exponent: 2,
          total_minor: 1950,
          tip_minor: 0,
          grand_total_minor: 1950,
        },
      },
    }))).toBe('$19.50');

    expect(receiptTotalLabel(null)).toBeUndefined();
    expect(receiptTotalLabel(receiptFrom({ receipt: { breakdown: {} } }))).toBeUndefined();
    expect(receiptTotalLabel({
      currency: 'USD',
      minorUnitExponent: 2,
      totalMinor: 1950,
    })).toBe('$19.50');
    expect(receiptTotalLabel({
      currency: 'USD',
      minorUnitExponent: 2,
      totalMinor: -1,
    })).toBeUndefined();
    expect(receiptTotalLabel({
      currency: '',
      minorUnitExponent: 2,
      totalMinor: 1950,
    })).toBeUndefined();
    expect(receiptTotalLabel({
      currency: 'USD',
      minorUnitExponent: 1.5,
      totalMinor: 1950,
    })).toBeUndefined();
  });

  it('classifies 409/404 without retry and network/429/5xx as retryable public errors', () => {
    expect(classifyPaymentConfirmFailure(failure(409, 'cash confirmation is only available for cash rides'))).toEqual({
      kind: 'conflict',
      message: 'cash confirmation is only available for cash rides',
      retryable: false,
    });
    expect(classifyPaymentConfirmFailure(failure(404, 'ride not found'))).toEqual({
      kind: 'unavailable',
      message: 'ride not found',
      retryable: false,
    });
    for (const status of [500, 503, 429]) {
      expect(classifyPaymentConfirmFailure(failure(status, `failure ${String(status)}`))).toMatchObject({
        kind: 'retryable',
        retryable: true,
      });
    }
    expect(classifyPaymentConfirmFailure(new TypeError('network down'))).toMatchObject({
      kind: 'retryable',
      retryable: true,
    });
    expect(classifyPaymentConfirmFailure(failure(422, 'invalid body', false))).toEqual({
      kind: 'nonRetryable',
      message: 'invalid body',
      retryable: false,
    });
  });

  it('requires an authoritative paid Cash ride response and never fakes confirmed state', async () => {
    const confirmReceived = vi.fn(async () => CONFIRM_RESPONSE);
    const success = await submitPaymentConfirm({
      confirmReceived,
      isCurrent: () => true,
    }, {
      rideId: 'ride-1',
      idempotencyKey: ' key-1 ',
      expectedVersion: 5,
    });
    expect(confirmReceived).toHaveBeenCalledWith('ride-1', ' key-1 ', 5);
    expect(success).toMatchObject({
      kind: 'confirmed',
      ride: { id: 'ride-1', status: 'completed', version: 6 },
      payment: {
        status: 'paid',
        methodType: 'cash',
        paidAt: '2026-12-30T10:00:00Z',
        version: 6,
      },
    });

    const wrongRide = await submitPaymentConfirm({
      confirmReceived: vi.fn(async () => ({
        ...CONFIRM_RESPONSE,
        ride: { ...CONFIRM_RESPONSE.ride, id: 'ride-other' },
      })),
      isCurrent: () => true,
    }, { rideId: 'ride-1', idempotencyKey: 'key-1' });
    expect(wrongRide).toEqual({
      kind: 'error',
      message: PAYMENT_CONFIRM_UNVERIFIED_MESSAGE,
      retryable: true,
    });

    const pending = await submitPaymentConfirm({
      confirmReceived: vi.fn(async () => ({
        ...CONFIRM_RESPONSE,
        ride: { ...CONFIRM_RESPONSE.ride, payment_status: 'pending', version: 5 },
      })),
      isCurrent: () => true,
    }, { rideId: 'ride-1', idempotencyKey: 'key-1' });
    expect(pending).toEqual({
      kind: 'error',
      message: PAYMENT_CONFIRM_UNVERIFIED_MESSAGE,
      retryable: true,
    });

    const unverifiedMethod = await submitPaymentConfirm({
      confirmReceived: vi.fn(async () => ({
        ...CONFIRM_RESPONSE,
        ride: { ...CONFIRM_RESPONSE.ride, payment_method_type: undefined },
      })),
      isCurrent: () => true,
    }, { rideId: 'ride-1', idempotencyKey: 'key-1' });
    expect(unverifiedMethod.kind).toBe('error');
  });

  it('reconciles controller confirm success/retry-same-key/409/404 without duplicate posts', async () => {
    const controller = createPaymentReceivedController({ newKey: keys('key-1', 'key-2', 'key-3') });
    expect(controller.autoPrompt({
      accountKey: 'acct-a',
      rideId: 'ride-1',
      eligible: true,
      total: '$19.50',
    })).toBe(true);

    const firstIntent = controller.beginConfirm('acct-a', 'ride-1');
    expect(firstIntent?.idempotencyKey).toBe('key-1');
    // Concurrent duplicate press is single-flight.
    expect(controller.beginConfirm('acct-a', 'ride-1')).toBeUndefined();

    const keysUsed: string[] = [];
    let attempt = 0;
    const confirmReceived = vi.fn(async (_id: string, key: string) => {
      keysUsed.push(key);
      attempt += 1;
      if (attempt === 1) throw failure(500, 'Payment service unavailable. Please try again.');
      return CONFIRM_RESPONSE;
    });
    const deps = { confirmReceived, isCurrent: () => true };
    const first = await submitPaymentConfirm(deps, {
      rideId: firstIntent!.rideId,
      idempotencyKey: firstIntent!.idempotencyKey,
    });
    expect(first).toEqual({
      kind: 'error',
      message: 'Payment service unavailable. Please try again.',
      retryable: true,
    });
    expect(controller.confirmFailed('acct-a', 'ride-1', {
      message: first.kind === 'error' ? first.message : '',
      retryable: true,
    })).toBe(true);

    const retryIntent = controller.retryConfirm('acct-a', 'ride-1');
    expect(retryIntent?.idempotencyKey).toBe('key-1');
    const second = await submitPaymentConfirm(deps, {
      rideId: retryIntent!.rideId,
      idempotencyKey: retryIntent!.idempotencyKey,
    });
    expect(second.kind).toBe('confirmed');
    expect(keysUsed).toEqual(['key-1', 'key-1']);
    expect(confirmReceived).toHaveBeenCalledTimes(2);
    expect(controller.confirmSucceeded('acct-a', 'ride-1')).toBe(true);
    expect(controller.getPromptStatus('acct-a', 'ride-1')).toBe('confirmed');
    expect(controller.beginConfirm('acct-a', 'ride-1')).toBeUndefined();

    expect(controller.autoPrompt({
      accountKey: 'acct-a',
      rideId: 'ride-2',
      eligible: true,
      total: '$12.00',
    })).toBe(true);
    const conflictIntent = controller.beginConfirm('acct-a', 'ride-2');
    const conflict = await submitPaymentConfirm({
      confirmReceived: vi.fn(async () => {
        throw failure(409, 'cash confirmation is only available for cash rides');
      }),
      isCurrent: () => true,
    }, {
      rideId: conflictIntent!.rideId,
      idempotencyKey: conflictIntent!.idempotencyKey,
    });
    expect(conflict).toEqual({
      kind: 'conflict',
      message: 'cash confirmation is only available for cash rides',
    });
    expect(controller.reconcileConflict('acct-a', 'ride-2', conflict.kind === 'conflict' ? conflict.message : '')).toBe(true);
    expect(controller.getPromptStatus('acct-a', 'ride-2')).toBe('dismissed');
    expect(controller.getWindowFor('acct-a', 'ride-2')).toBeUndefined();
    expect(controller.getNotice()).toEqual({
      accountKey: 'acct-a',
      rideId: 'ride-2',
      kind: 'conflict',
      message: 'cash confirmation is only available for cash rides',
    });

    expect(controller.autoPrompt({
      accountKey: 'acct-a',
      rideId: 'ride-3',
      eligible: true,
      total: '$7.00',
    })).toBe(true);
    const unavailableIntent = controller.beginConfirm('acct-a', 'ride-3');
    const unavailable = await submitPaymentConfirm({
      confirmReceived: vi.fn(async () => {
        throw failure(404, 'ride not found');
      }),
      isCurrent: () => true,
    }, {
      rideId: unavailableIntent!.rideId,
      idempotencyKey: unavailableIntent!.idempotencyKey,
    });
    expect(unavailable).toEqual({ kind: 'unavailable', message: 'ride not found' });
    expect(controller.reconcileUnavailable('acct-a', 'ride-3', 'ride not found')).toBe(true);
    expect(controller.getPromptStatus('acct-a', 'ride-3')).toBe('dismissed');
    expect(controller.getNotice()).toMatchObject({ kind: 'unavailable', message: 'ride not found' });
  });

  it('keeps a confirmed paid snapshot across partial refresh failures and stale pending refreshes', async () => {
    const paid: RidePaymentSnapshot = {
      status: 'paid',
      methodType: 'cash',
      paidAt: '2026-12-30T10:00:00Z',
      version: 6,
    };
    let snapshot: RidePaymentSnapshot | null | undefined = mergePaymentSnapshots(
      { status: 'pending', methodType: 'cash', version: 5 },
      paid,
    );
    let earningsRefreshed = false;
    const failures = await runPaymentConfirmRefreshes([
      async () => {
        throw failure(500, 'history refresh failed');
      },
      async () => {
        earningsRefreshed = true;
      },
      async () => {
        throw failure(500, 'earnings refresh failed');
      },
    ]);
    expect(earningsRefreshed).toBe(true);
    expect(failures).toEqual(['history refresh failed', 'earnings refresh failed']);
    expect(snapshot).toEqual(paid);
    // A deferred/stale pending read or history refresh can never regress paid.
    snapshot = mergePaymentSnapshots(snapshot, { status: 'pending', methodType: 'cash', version: 5 });
    expect(snapshot).toEqual(paid);

    const row = historyFrom({
      rides: [{
        id: 'ride-1',
        status: 'completed',
        payment_status: 'paid',
        payment_method_type: 'cash',
        payment_paid_at: '2026-12-30T10:00:00Z',
        version: 6,
      }],
    })[0]!;
    const applied = applyPaymentSnapshotToHistoryRide(row, paid);
    const staleRefresh = historyFrom({
      rides: [{
        id: 'ride-1',
        status: 'completed',
        payment_status: 'pending',
        payment_method_type: 'cash',
        version: 5,
      }],
    });
    expect(mergeHistoryPaymentStates([applied], staleRefresh)[0]).toMatchObject({
      paymentStatus: 'paid',
      paymentMethodType: 'cash',
      paymentPaidAt: '2026-12-30T10:00:00Z',
      version: 6,
    });
  });

  it('validates the required Idempotency-Key before any network call', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    try {
      await expect(driverApi.confirmPaymentReceived('ride-1', '   ')).rejects.toThrow(/Idempotency-Key/);
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
