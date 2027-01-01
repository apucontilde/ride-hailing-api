import { describe, expect, it } from 'vitest';
import { createMemoryStorage } from '@poc/core';
import {
  RIDER_CANCELLED_NOTICE_STORAGE_KEY,
  RIDER_CANCELLED_NOTICE_TTL_MS,
  clearPendingRiderCancelledNotice,
  clearRiderCancelledNoticeStorage,
  isRiderCancelledNoticeDismissed,
  isRiderCancelledNoticeFresh,
  loadDismissedRiderCancelledRideIds,
  loadPendingRiderCancelledNotice,
  markRiderCancelledNoticeDismissed,
  mergeRiderCancelledNotice,
  parseDismissedRiderCancelledNotices,
  parsePersistedRiderCancelledNotice,
  riderCancelledFetchStillCurrent,
  riderCancelledNoticeFromAuthoritativeRide,
  riderCancelledNoticeFromMessage,
  savePendingRiderCancelledNotice,
} from '../src/core/riderCancelledNotice';

describe('rider-cancelled notice parsing and guards', () => {
  it('builds a WS rider-cancelled notice from the actor and optional server reason label only', () => {
    const now = 1_000_000;
    expect(riderCancelledNoticeFromMessage('ride-1', {
      type: 'ride.updated',
      ride_id: 'ride-1',
      status: 'cancelled',
      cancelled_by: 'rider',
      cancellation_reason_label: 'Rider changed plans',
      cancellation_note: 'Secret rider note',
      cancellation_fee_cents: 500,
      payment_method_id: 'pm-secret',
    }, now)).toEqual({
      rideId: 'ride-1',
      reasonLabel: 'Rider changed plans',
      createdAtMs: now,
    });

    const generic = riderCancelledNoticeFromMessage('ride-2', {
      type: 'ride.updated',
      ride_id: 'ride-2',
      status: 'cancelled',
      cancelled_by: 'rider',
      cancellation_note: 'Secret rider note',
    }, now);
    expect(generic).toEqual({ rideId: 'ride-2', createdAtMs: now });
    expect(generic).not.toHaveProperty('note');
  });

  it('keeps driver cancellations and no_driver_available separate from the rider notice', () => {
    const now = 1_000_000;
    expect(riderCancelledNoticeFromMessage('ride-1', {
      type: 'ride.updated',
      ride_id: 'ride-1',
      status: 'cancelled',
      cancelled_by: 'driver',
    }, now)).toBeUndefined();
    expect(riderCancelledNoticeFromMessage('ride-1', {
      type: 'ride.updated',
      ride_id: 'ride-1',
      status: 'no_driver_available',
      cancelled_by: 'rider',
    }, now)).toBeUndefined();
    expect(riderCancelledNoticeFromMessage('ride-1', {
      type: 'ride.updated',
      ride_id: 'ride-1',
      status: 'cancelled',
    }, now)).toBeUndefined();
  });

  it('parses an authoritative cancelled ride attributed to the rider and ignores rider private fields', () => {
    const now = 2_000_000;
    const parsed = riderCancelledNoticeFromAuthoritativeRide('ride-1', {
      ride: {
        id: 'ride-1',
        status: 'cancelled',
        cancelled_by: 'rider',
        cancellation_reason_code: 'rider_changed_plan',
        cancellation_reason_label: 'Rider changed plans',
        cancellation_note: 'Personal note',
        cancellation_fee_cents: 1200,
        cancellation_currency: 'USD',
        payment_method_id: 'pm-secret',
      },
    }, now);
    expect(parsed).toEqual({
      rideId: 'ride-1',
      reasonLabel: 'Rider changed plans',
      createdAtMs: now,
    });
    expect(JSON.stringify(parsed)).not.toMatch(/note|fee|payment|1200|pm-secret/i);

    const generic = riderCancelledNoticeFromAuthoritativeRide('ride-1', {
      ride: { id: 'ride-1', status: 'cancelled', cancelled_by: 'rider' },
    }, now);
    expect(generic).toEqual({ rideId: 'ride-1', createdAtMs: now });

    expect(riderCancelledNoticeFromAuthoritativeRide('ride-1', {
      ride: { id: 'ride-1', status: 'completed', cancelled_by: 'rider' },
    }, now)).toBeUndefined();
    expect(riderCancelledNoticeFromAuthoritativeRide('ride-1', {
      ride: { id: 'ride-1', status: 'cancelled', cancelled_by: 'driver' },
    }, now)).toBeUndefined();
    expect(riderCancelledNoticeFromAuthoritativeRide('ride-2', {
      ride: { id: 'ride-1', status: 'cancelled', cancelled_by: 'rider' },
    }, now)).toBeUndefined();
  });

  it('merges a fetched reason label without resetting creation time or dropping a known label', () => {
    const base = { rideId: 'ride-1', createdAtMs: 100 };
    expect(mergeRiderCancelledNotice(base, {
      rideId: 'ride-1',
      reasonLabel: 'Rider changed plans',
      createdAtMs: 500,
    })).toEqual({
      rideId: 'ride-1',
      reasonLabel: 'Rider changed plans',
      createdAtMs: 100,
    });
    expect(mergeRiderCancelledNotice({
      rideId: 'ride-1',
      reasonLabel: 'Rider changed plans',
      createdAtMs: 100,
    }, {
      rideId: 'ride-1',
      createdAtMs: 500,
    })).toEqual({
      rideId: 'ride-1',
      reasonLabel: 'Rider changed plans',
      createdAtMs: 100,
    });
    expect(mergeRiderCancelledNotice(base, {
      rideId: 'ride-2',
      createdAtMs: 500,
    })).toEqual({ rideId: 'ride-2', createdAtMs: 500 });
  });

  it('expires stale persisted notices and rejects late detail fetches', () => {
    const notice = { rideId: 'ride-1', createdAtMs: 1_000 };
    expect(isRiderCancelledNoticeFresh(notice, 1_000 + RIDER_CANCELLED_NOTICE_TTL_MS)).toBe(true);
    expect(isRiderCancelledNoticeFresh(
      notice,
      1_001 + RIDER_CANCELLED_NOTICE_TTL_MS,
    )).toBe(false);
    expect(isRiderCancelledNoticeFresh(notice, 999)).toBe(false);

    expect(riderCancelledFetchStillCurrent(4, 'ride-1', { requestId: 4, rideId: 'ride-1' })).toBe(true);
    expect(riderCancelledFetchStillCurrent(4, 'ride-1', { requestId: 3, rideId: 'ride-1' })).toBe(false);
    expect(riderCancelledFetchStillCurrent(4, 'ride-1', { requestId: 4, rideId: 'ride-2' })).toBe(false);
    expect(riderCancelledFetchStillCurrent(4, undefined, { requestId: 4, rideId: 'ride-1' })).toBe(false);
  });
});

describe('rider-cancelled notice persistence per account', () => {
  it('persists the pending notice scoped to the account and expires it after the TTL', async () => {
    const storage = createMemoryStorage();
    await savePendingRiderCancelledNotice(storage, 'acct-a', {
      rideId: 'ride-1',
      reasonLabel: 'Rider changed plans',
      createdAtMs: 10_000,
    });
    expect(parsePersistedRiderCancelledNotice(
      await storage.getItem(RIDER_CANCELLED_NOTICE_STORAGE_KEY),
    )).toEqual({
      accountKey: 'acct-a',
      notice: { rideId: 'ride-1', reasonLabel: 'Rider changed plans', createdAtMs: 10_000 },
    });
    expect(await loadPendingRiderCancelledNotice(storage, 'acct-a', 11_000)).toEqual({
      rideId: 'ride-1',
      reasonLabel: 'Rider changed plans',
      createdAtMs: 10_000,
    });
    expect(await loadPendingRiderCancelledNotice(storage, 'acct-b', 11_000)).toBeUndefined();
    expect(await loadPendingRiderCancelledNotice(
      storage,
      'acct-a',
      10_000 + RIDER_CANCELLED_NOTICE_TTL_MS + 1,
    )).toBeUndefined();
    expect(await storage.getItem(RIDER_CANCELLED_NOTICE_STORAGE_KEY)).toBeNull();
  });

  it('keeps dismissal markers scoped to account + ride across reloads', async () => {
    const storage = createMemoryStorage();
    await markRiderCancelledNoticeDismissed(storage, 'acct-a', 'ride-1');
    expect(await isRiderCancelledNoticeDismissed(storage, 'acct-a', 'ride-1')).toBe(true);
    expect(await isRiderCancelledNoticeDismissed(storage, 'acct-a', 'ride-2')).toBe(false);
    expect(await isRiderCancelledNoticeDismissed(storage, 'acct-b', 'ride-1')).toBe(false);
    expect([...(await loadDismissedRiderCancelledRideIds(storage, 'acct-a'))]).toEqual(['ride-1']);
    expect(parseDismissedRiderCancelledNotices('not json')).toEqual({ accounts: {} });
  });

  it('clears pending notice and dismissed markers on sign-out', async () => {
    const storage = createMemoryStorage();
    await savePendingRiderCancelledNotice(storage, 'acct-a', {
      rideId: 'ride-1',
      createdAtMs: 10_000,
    });
    await markRiderCancelledNoticeDismissed(storage, 'acct-a', 'ride-1');
    await clearRiderCancelledNoticeStorage(storage);
    expect(await loadPendingRiderCancelledNotice(storage, 'acct-a', 10_500)).toBeUndefined();
    expect(await isRiderCancelledNoticeDismissed(storage, 'acct-a', 'ride-1')).toBe(false);
  });

  it('clears only the pending notice for new-offer/new-ride clearing', async () => {
    const storage = createMemoryStorage();
    await savePendingRiderCancelledNotice(storage, 'acct-a', {
      rideId: 'ride-1',
      createdAtMs: 10_000,
    });
    await markRiderCancelledNoticeDismissed(storage, 'acct-a', 'ride-0');
    await clearPendingRiderCancelledNotice(storage);
    expect(await loadPendingRiderCancelledNotice(storage, 'acct-a', 10_500)).toBeUndefined();
    expect(await isRiderCancelledNoticeDismissed(storage, 'acct-a', 'ride-0')).toBe(true);
  });
});
