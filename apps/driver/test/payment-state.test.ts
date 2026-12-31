import { describe, expect, it } from 'vitest';
import { paymentStatusFromRide, type RidePaymentSnapshot } from '../src/core/receipt';
import { historyFrom, type HistoryRide } from '../src/core/history';
import {
  applyPaymentSnapshotToHistoryRide,
  mergeHistoryPaymentStates,
  mergeHistoryRidePayment,
  mergePaymentSnapshots,
  paymentSnapshotFromHistoryRide,
} from '../src/core/paymentState';

const pending: RidePaymentSnapshot = { status: 'pending', methodType: 'cash', version: 4 };
const paidFromConfirm: RidePaymentSnapshot = {
  status: 'paid',
  methodType: 'cash',
  paidAt: '2026-12-30T10:00:00Z',
  version: 5,
};

describe('monotonic ride payment snapshot merge', () => {
  it('upgrades pending to paid and never regresses paid back to stale pending/failed/unknown', () => {
    const confirmed = mergePaymentSnapshots(pending, paidFromConfirm);
    expect(confirmed).toEqual(paidFromConfirm);

    const deferredPending = paymentStatusFromRide({
      ride: { payment_status: 'pending', payment_method_type: 'cash', version: 4 },
    });
    const afterDeferredGet = mergePaymentSnapshots(confirmed, deferredPending);
    expect(afterDeferredGet).toEqual(paidFromConfirm);

    for (const stale of [
      { status: 'failed' as const, methodType: 'cash' as const, version: 6 },
      { status: 'unknown' as const, methodType: 'unknown' as const, version: 9 },
      { status: 'pending' as const, methodType: 'cash' as const },
    ]) {
      expect(mergePaymentSnapshots(confirmed, stale)).toEqual(paidFromConfirm);
    }
  });

  it('handles concurrent confirm responses and paid snapshots without dropping paid_at/version', () => {
    const secondConfirm: RidePaymentSnapshot = {
      status: 'paid',
      methodType: 'cash',
      paidAt: '2026-12-30T10:00:00Z',
      version: 6,
    };
    expect(mergePaymentSnapshots(paidFromConfirm, secondConfirm)).toEqual(secondConfirm);
    expect(mergePaymentSnapshots(secondConfirm, paidFromConfirm)).toEqual(secondConfirm);

    const withoutTimestamp: RidePaymentSnapshot = { status: 'paid', methodType: 'cash', version: 6 };
    expect(mergePaymentSnapshots(paidFromConfirm, withoutTimestamp)).toEqual({
      status: 'paid',
      methodType: 'cash',
      paidAt: '2026-12-30T10:00:00Z',
      version: 6,
    });
  });

  it('ignores older-version pending/failed snapshots and preserves known method over unknown', () => {
    const newerPending: RidePaymentSnapshot = { status: 'pending', methodType: 'cash', version: 8 };
    const older: RidePaymentSnapshot = { status: 'pending', methodType: 'cash', version: 4 };
    expect(mergePaymentSnapshots(newerPending, older)).toBe(newerPending);

    const unknownMethod = mergePaymentSnapshots(
      { status: 'pending', methodType: 'cash', version: 4 },
      { status: 'pending', methodType: 'unknown', version: 5 },
    );
    expect(unknownMethod).toEqual({ status: 'pending', methodType: 'cash', version: 5 });

    const unknownStatus = mergePaymentSnapshots(newerPending, {
      status: 'unknown',
      methodType: 'unknown',
      version: 9,
    });
    expect(unknownStatus).toEqual(newerPending);
  });

  it('preserves known cash method, paidAt and max version when paid upgrade has unknown method', () => {
    const upgraded = mergePaymentSnapshots(
      { status: 'pending', methodType: 'cash', version: 7 },
      { status: 'paid', methodType: 'unknown', paidAt: '2026-12-30T10:00:00Z', version: 6 },
    );
    expect(upgraded).toEqual({
      status: 'paid',
      methodType: 'cash',
      paidAt: '2026-12-30T10:00:00Z',
      version: 7,
    });

    const upgradedWithoutTimestamp = mergePaymentSnapshots(
      { status: 'pending', methodType: 'cash', paidAt: '2026-12-30T09:00:00Z', version: 8 },
      { status: 'paid', methodType: 'unknown', version: 9 },
    );
    expect(upgradedWithoutTimestamp).toEqual({
      status: 'paid',
      methodType: 'cash',
      paidAt: '2026-12-30T09:00:00Z',
      version: 9,
    });
  });

  it('does not mint payment data when one side is missing', () => {
    expect(mergePaymentSnapshots(null, pending)).toEqual(pending);
    expect(mergePaymentSnapshots(undefined, undefined)).toBeUndefined();
    expect(mergePaymentSnapshots(pending, null)).toBe(pending);
    expect(mergePaymentSnapshots(paidFromConfirm, undefined)).toBe(paidFromConfirm);
  });
});

describe('history payment monotonic merge', () => {
  const currentRides = historyFrom({
    rides: [
      {
        id: 'ride-1',
        status: 'completed',
        payment_status: 'paid',
        payment_method_type: 'cash',
        payment_paid_at: '2026-12-30T10:00:00Z',
        version: 5,
      },
      { id: 'ride-2', status: 'completed', payment_status: 'pending', payment_method_type: 'cash', version: 2 },
    ],
  });

  it('lets a stale pending history refresh keep the confirmed paid row', () => {
    const refreshed = historyFrom({
      rides: [
        {
          id: 'ride-1',
          status: 'completed',
          payment_status: 'pending',
          payment_method_type: 'cash',
          version: 4,
        },
      ],
    });
    const merged = mergeHistoryPaymentStates(currentRides, refreshed);
    expect(merged[0]).toMatchObject({
      id: 'ride-1',
      paymentStatus: 'paid',
      paymentMethodType: 'cash',
      paymentPaidAt: '2026-12-30T10:00:00Z',
      version: 5,
    });
  });

  it('merges one ride by id and upgrades pending rows from a fresh paid page', () => {
    const incomingPaid = historyFrom({
      rides: [
        {
          id: 'ride-2',
          status: 'completed',
          payment_status: 'paid',
          payment_method_type: 'cash',
          payment_paid_at: '2026-12-30T11:00:00Z',
          version: 3,
        },
        { id: 'ride-3', status: 'completed', payment_status: 'pending', payment_method_type: 'cash' },
      ],
    });
    const merged = mergeHistoryPaymentStates(currentRides, incomingPaid);
    expect(merged[0]).toMatchObject({
      id: 'ride-2',
      paymentStatus: 'paid',
      paymentMethodType: 'cash',
      paymentPaidAt: '2026-12-30T11:00:00Z',
      version: 3,
    });
    expect(merged[1]).toMatchObject({
      id: 'ride-3',
      paymentStatus: 'pending',
      paymentMethodType: 'cash',
    });

    const otherRide: HistoryRide = { ...incomingPaid[1] };
    expect(mergeHistoryRidePayment(currentRides[0], otherRide)).toEqual(otherRide);
  });

  it('applies an authoritative confirm snapshot onto a history row without inventing fields', () => {
    const row = currentRides[1] as HistoryRide;
    expect(paymentSnapshotFromHistoryRide(row)).toMatchObject({
      status: 'pending',
      methodType: 'cash',
      version: 2,
    });
    const updated = applyPaymentSnapshotToHistoryRide(row, paidFromConfirm);
    expect(updated).toMatchObject({
      id: 'ride-2',
      paymentStatus: 'paid',
      paymentMethodType: 'cash',
      paymentPaidAt: '2026-12-30T10:00:00Z',
      version: 5,
    });
    // A stale history refresh of this row after confirm still merges to paid.
    const staleRefresh = historyFrom({
      rides: [{ id: 'ride-2', status: 'completed', payment_status: 'pending', payment_method_type: 'cash', version: 3 }],
    });
    expect(mergeHistoryPaymentStates([updated], staleRefresh)[0]?.paymentStatus).toBe('paid');
  });
});
