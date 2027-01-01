import { describe, expect, it } from 'vitest';
import type { ModelRide } from '@ride-hailing/api-client';
import { createMemoryStorage } from '@poc/core';
import {
  createDriverCancelledNoticeStore,
  DRIVER_CANCELLED_NOTICE_STORAGE_KEY,
} from '../src/features/ride/driverCancelledNoticeStore';
import {
  DRIVER_CANCELLED_NOTICE_RECOVERY_WINDOW_MS,
  driverCancelledNoticeFromRide,
  driverCancelledNoticeReasonLabel,
  initialRiderLifecycleState,
  isRecentDriverCancelledRide,
  riderLifecycleReducer,
  type RiderLifecycleState,
} from '../src/features/ride/state';

function makeRide(id: string, status: string, overrides: Partial<ModelRide> = {}): ModelRide {
  return {
    id,
    rider_id: 'rider-1',
    status,
    pickup_lat: 9.93,
    pickup_lng: -84.08,
    dropoff_lat: 9.94,
    dropoff_lng: -84.09,
    ...overrides,
  } as unknown as ModelRide;
}

function activeState(id = 'ride-1', status = 'accepted'): RiderLifecycleState {
  let state = initialRiderLifecycleState('home');
  state = riderLifecycleReducer(state, {
    type: 'rideCreated',
    ride: makeRide(id, status),
    stops: [],
  });
  return state;
}

describe('driver-cancelled notice state', () => {
  it('creates a notice from a driver-cancelled WS frame and fills the server reason later', () => {
    const cancelled = riderLifecycleReducer(activeState('ride-1', 'accepted'), {
      type: 'rideUpdated',
      message: {
        type: 'ride.updated',
        ride_id: 'ride-1',
        status: 'cancelled',
        cancelled_by: 'driver',
      },
    });
    expect(cancelled).toMatchObject({
      stage: 'home',
      ride: null,
      terminalRideId: 'ride-1',
      terminalStatus: 'cancelled',
      driverCancelledNotice: { rideId: 'ride-1' },
    });
    expect(cancelled.driverCancelledNotice?.reasonLabel).toBeUndefined();

    const withReason = riderLifecycleReducer(cancelled, {
      type: 'driverCancelledNoticeReasonLoaded',
      rideId: 'ride-1',
      reasonLabel: '  Driver had an emergency  ',
    });
    expect(withReason.driverCancelledNotice).toEqual({
      rideId: 'ride-1',
      reasonLabel: 'Driver had an emergency',
    });

    const lateWrongRide = riderLifecycleReducer(withReason, {
      type: 'driverCancelledNoticeReasonLoaded',
      rideId: 'ride-old',
      reasonLabel: 'Stale reason',
    });
    expect(lateWrongRide).toBe(withReason);
  });

  it('keeps rider self-cancel and no_driver_available free of a driver-cancel notice', () => {
    const riderCancelled = riderLifecycleReducer(activeState('ride-1', 'accepted'), {
      type: 'rideUpdated',
      message: {
        type: 'ride.updated',
        ride_id: 'ride-1',
        status: 'cancelled',
        cancelled_by: 'rider',
        cancellation_reason_label: 'Rider changed plans',
      },
    });
    expect(riderCancelled.driverCancelledNotice).toBeUndefined();

    const noDriver = riderLifecycleReducer(activeState('ride-1', 'pending'), {
      type: 'rideUpdated',
      message: { type: 'ride.updated', ride_id: 'ride-1', status: 'no_driver_available' },
    });
    expect(noDriver.driverCancelledNotice).toBeUndefined();
    expect(noDriver.requestError).toBe('No driver available');
  });

  it('covers the missing-local-ride recovery path and parses actor/reason only', () => {
    const home = initialRiderLifecycleState('home');
    const recovered = riderLifecycleReducer(home, {
      type: 'rideUpdated',
      message: {
        type: 'ride.updated',
        ride_id: 'ride-2',
        status: 'cancelled',
        cancelled_by: 'driver',
        cancellation_note: 'Secret driver note',
        cancellation_fee_cents: 1200,
        cancellation_reason_label: 'Driver had an emergency',
      },
    });
    expect(recovered.driverCancelledNotice).toEqual({
      rideId: 'ride-2',
      reasonLabel: 'Driver had an emergency',
    });
    expect(JSON.stringify(recovered.driverCancelledNotice)).not.toContain('Secret');
    expect(JSON.stringify(recovered.driverCancelledNotice)).not.toContain('1200');

    const rideNotice = driverCancelledNoticeFromRide(makeRide('ride-3', 'cancelled', {
      cancelled_by: 'driver',
      cancellation_reason_label: 'Driver unavailable',
      cancellation_note: 'Private note',
      cancellation_fee_cents: 500,
      cancellation_currency: 'USD',
    } as Partial<ModelRide>));
    expect(rideNotice).toEqual({ rideId: 'ride-3', reasonLabel: 'Driver unavailable' });
    expect(driverCancelledNoticeFromRide(makeRide('ride-3', 'cancelled', {
      cancelled_by: 'rider',
    }))).toBeUndefined();
    expect(driverCancelledNoticeReasonLabel(makeRide('ride-3', 'cancelled', {
      cancellation_reason_label: '   ',
    }))).toBeUndefined();
  });

  it('ignores stale/mismatched frames, dismisses, and clears on new ride/sign-out', () => {
    const cancelled = riderLifecycleReducer(activeState('ride-1', 'accepted'), {
      type: 'rideUpdated',
      message: {
        type: 'ride.updated',
        ride_id: 'ride-1',
        status: 'cancelled',
        cancelled_by: 'driver',
      },
    });
    const staleAccepted = riderLifecycleReducer(cancelled, {
      type: 'rideUpdated',
      message: { type: 'ride.updated', ride_id: 'ride-1', status: 'accepted' },
    });
    expect(staleAccepted).toBe(cancelled);
    const mismatchedOldCancel = riderLifecycleReducer(cancelled, {
      type: 'rideUpdated',
      message: {
        type: 'ride.updated',
        ride_id: 'ride-old',
        status: 'cancelled',
        cancelled_by: 'driver',
      },
    });
    expect(mismatchedOldCancel).toBe(cancelled);

    const dismissed = riderLifecycleReducer(cancelled, {
      type: 'driverCancelledNoticeDismissed',
      rideId: 'ride-1',
    });
    expect(dismissed.driverCancelledNotice).toBeUndefined();
    expect(dismissed.terminalRideId).toBe('ride-1');
    // Late duplicate/wrong dismissal never recreates or clears a newer notice.
    const lateRecovered = riderLifecycleReducer(dismissed, {
      type: 'driverCancelledNoticeRecovered',
      rideId: 'ride-1',
      reasonLabel: 'Driver unavailable',
    });
    expect(lateRecovered).toBe(dismissed);

    const newRide = riderLifecycleReducer(cancelled, {
      type: 'rideCreated',
      ride: makeRide('ride-2', 'pending'),
      stops: [],
    });
    expect(newRide.driverCancelledNotice).toBeUndefined();
    expect(newRide.ride?.id).toBe('ride-2');

    const signedOut = riderLifecycleReducer(cancelled, { type: 'signOut' });
    expect(signedOut.driverCancelledNotice).toBeUndefined();
  });

  it('recovers a notice only on acceptable home/login state without a newer ride', () => {
    const recovered = riderLifecycleReducer(initialRiderLifecycleState('login'), {
      type: 'driverCancelledNoticeRecovered',
      rideId: 'ride-9',
      reasonLabel: 'Driver had an emergency',
    });
    expect(recovered).toMatchObject({
      stage: 'login',
      terminalRideId: 'ride-9',
      terminalStatus: 'cancelled',
      driverCancelledNotice: { rideId: 'ride-9', reasonLabel: 'Driver had an emergency' },
    });

    const active = activeState('ride-10', 'accepted');
    expect(riderLifecycleReducer(active, {
      type: 'driverCancelledNoticeRecovered',
      rideId: 'ride-9',
    })).toBe(active);

    const completed = riderLifecycleReducer(activeState('ride-11', 'in_progress'), {
      type: 'rideUpdated',
      message: { type: 'ride.updated', ride_id: 'ride-11', status: 'completed' },
    });
    expect(riderLifecycleReducer(completed, {
      type: 'driverCancelledNoticeRecovered',
      rideId: 'ride-9',
    })).toBe(completed);
  });

  it('checks recency for reopen recovery and leaves unknown timestamps recoverable', () => {
    const now = Date.parse('2027-01-01T12:00:00Z');
    const recent = makeRide('ride-r', 'cancelled', {
      cancelled_by: 'driver',
      cancelled_at: '2027-01-01T11:00:00Z',
    } as Partial<ModelRide>);
    const expired = makeRide('ride-r', 'cancelled', {
      cancelled_by: 'driver',
      cancelled_at: '2026-12-30T11:00:00Z',
    } as Partial<ModelRide>);
    expect(isRecentDriverCancelledRide(recent, now)).toBe(true);
    expect(isRecentDriverCancelledRide(expired, now)).toBe(false);
    expect(isRecentDriverCancelledRide(
      makeRide('ride-u', 'cancelled', { cancelled_by: 'driver' } as Partial<ModelRide>),
      now,
    )).toBe(true);
    expect(isRecentDriverCancelledRide(
      makeRide('ride-x', 'cancelled', {
        cancelled_by: 'driver',
        cancelled_at: new Date(now - DRIVER_CANCELLED_NOTICE_RECOVERY_WINDOW_MS - 1).toISOString(),
      } as Partial<ModelRide>),
      now,
    )).toBe(false);
    expect(isRecentDriverCancelledRide(completedStateRide(), now)).toBe(false);
  });
});

function completedStateRide(): ModelRide {
  return makeRide('ride-c', 'completed', { cancelled_by: 'driver' } as Partial<ModelRide>);
}

describe('driver-cancelled notice per-account persistence', () => {
  it('persists pending ride ids and dismissed markers per account across reloads', async () => {
    const storage = createMemoryStorage();
    const store = createDriverCancelledNoticeStore(storage);
    await store.setPendingRide('user:rider-1', 'ride-1');
    await store.setPendingRide('user:rider-2', 'ride-2');
    expect(await store.load('user:rider-1')).toEqual({
      pendingRideId: 'ride-1',
      dismissedRideIds: [],
    });
    expect(await store.load('user:rider-2')).toEqual({
      pendingRideId: 'ride-2',
      dismissedRideIds: [],
    });

    await store.dismiss('user:rider-1', 'ride-1');
    expect(await store.isDismissed('user:rider-1', 'ride-1')).toBe(true);
    expect(await store.isDismissed('user:rider-2', 'ride-1')).toBe(false);

    // A fresh store instance (reload) reads the same persisted marker.
    const reloaded = createDriverCancelledNoticeStore(storage);
    expect(await reloaded.load('user:rider-1')).toEqual({
      dismissedRideIds: ['ride-1'],
    });
    // A dismissed ride cannot be re-armed as pending.
    await reloaded.setPendingRide('user:rider-1', 'ride-1');
    expect((await reloaded.load('user:rider-1')).pendingRideId).toBeUndefined();
  });

  it('clears only the signed-out account marker and ignores corrupt storage', async () => {
    const storage = createMemoryStorage();
    const store = createDriverCancelledNoticeStore(storage);
    await store.setPendingRide('user:rider-1', 'ride-1');
    await store.dismiss('user:rider-1', 'ride-1');
    await store.dismiss('user:rider-2', 'ride-2');
    await store.clearAccount('user:rider-1');
    expect(await store.load('user:rider-1')).toEqual({ dismissedRideIds: [] });
    expect(await store.load('user:rider-2')).toEqual({ dismissedRideIds: ['ride-2'] });

    await storage.setItem(DRIVER_CANCELLED_NOTICE_STORAGE_KEY, '{bad json');
    expect(await createDriverCancelledNoticeStore(storage).load('user:rider-2')).toEqual({
      dismissedRideIds: [],
    });
  });
});
