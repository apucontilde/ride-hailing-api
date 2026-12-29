import { describe, expect, it } from 'vitest';
import type { ModelRide } from '@ride-hailing/api-client';
import {
  initialRiderLifecycleState,
  riderLifecycleReducer,
  type RiderLifecycleAction,
  type RiderLifecycleState,
} from '../src/features/ride/state';

function makeRide(id: string, status: string): ModelRide {
  return {
    id,
    rider_id: 'rider-1',
    status,
    pickup_lat: 9.93,
    pickup_lng: -84.08,
    dropoff_lat: 9.94,
    dropoff_lng: -84.09,
  } as unknown as ModelRide;
}

function activeState(id = 'ride-1', status = 'pending'): RiderLifecycleState {
  let state = initialRiderLifecycleState('home');
  state = riderLifecycleReducer(state, {
    type: 'rideCreated',
    ride: makeRide(id, status),
    stops: [{ id: 'stop-1', lat: 9.935, lng: -84.085, address: 'Stop' }] as never,
  });
  return state;
}

function apply(
  state: RiderLifecycleState,
  ...actions: readonly RiderLifecycleAction[]
): RiderLifecycleState {
  return actions.reduce(riderLifecycleReducer, state);
}

describe('rider lifecycle reducer', () => {
  it('clears every ride-local field and returns home when restore returns null', () => {
    const stale = apply(activeState('ride-1', 'accepted'), {
      type: 'setMenuSection',
      section: 'safety',
    }, { type: 'setRideEta', eta: 120 }, { type: 'setRouteError', message: 'route failed' },
    { type: 'setRequestError', message: 'request failed' }, {
      type: 'setPendingDestination',
      destination: { id: 'p1', name: 'Plaza', lat: 1, lng: 2 },
    }, {
      type: 'driverLocation',
      point: { lat: 9.931, lng: -84.081, label: 'Driver' },
    }, { type: 'cancelStarted', rideId: 'ride-1' });

    const restored = riderLifecycleReducer(stale, {
      type: 'rideRestored',
      ride: null,
      stops: [],
    });

    expect(restored).toMatchObject({
      stage: 'home',
      menuSection: null,
      ride: null,
      rideStops: [],
      rideStatus: undefined,
      rideEta: undefined,
      driver: undefined,
      tripRouteError: undefined,
      requestError: undefined,
      pendingDestination: undefined,
      cancelBusy: false,
      cancelError: undefined,
      receipt: undefined,
      receiptError: undefined,
      ratingOpen: false,
      ratingBusy: false,
      ratingError: undefined,
      ratedScore: undefined,
    });
    expect(restored.stage).toBe('home');
  });

  it('restores an active ride directly from login and signedIn preserves its stage', () => {
    const pending = riderLifecycleReducer(initialRiderLifecycleState('login'), {
      type: 'rideRestored',
      ride: makeRide('ride-login', 'pending'),
      stops: [],
    });
    expect(pending).toMatchObject({ stage: 'matching', ride: { id: 'ride-login' } });
    expect(riderLifecycleReducer(pending, { type: 'signedIn' }).stage).toBe('matching');

    const accepted = riderLifecycleReducer(initialRiderLifecycleState('login'), {
      type: 'rideRestored',
      ride: makeRide('ride-login', 'accepted'),
      stops: [],
    });
    expect(accepted).toMatchObject({ stage: 'trip', ride: { id: 'ride-login' } });
    expect(riderLifecycleReducer(accepted, { type: 'signedIn' }).stage).toBe('trip');
  });

  it('restores an active ride authoritatively and clears stale ride-local state', () => {
    const stale = apply(activeState('old-ride', 'pending'), {
      type: 'setRideEta',
      eta: 90,
    }, { type: 'setRouteError', message: 'route failed' }, {
      type: 'setRequestError',
      message: 'request failed',
    }, {
      type: 'driverLocation',
      point: { lat: 1, lng: 2, label: 'Old driver' },
    }, { type: 'stage', stage: 'receipt' });

    const restored = riderLifecycleReducer(stale, {
      type: 'rideRestored',
      ride: makeRide('new-ride', 'driver_arrived'),
      stops: [{ lat: 9.935, lng: -84.085, address: 'Stop' }],
    });

    expect(restored).toMatchObject({
      stage: 'trip',
      ride: { id: 'new-ride', status: 'driver_arrived' },
      rideStatus: 'driver_arrived',
      rideStops: [{
        sequence: 1,
        kind: 'stop',
        lat: 9.935,
        lng: -84.085,
        address: 'Stop',
      }],
      rideEta: undefined,
      driver: undefined,
      tripRouteError: undefined,
      requestError: undefined,
      pendingDestination: undefined,
      terminalRideId: undefined,
      terminalStatus: undefined,
    });
  });

  it('handles terminal cancellation once and closes open menu sections', () => {
    const stale = apply(activeState('ride-1', 'pending'), {
      type: 'setMenuSection',
      section: 'profile',
    }, { type: 'setRideEta', eta: 120 }, { type: 'setRouteError', message: 'route failed' }, {
      type: 'setPendingDestination',
      destination: { id: 'p1', name: 'Plaza', lat: 1, lng: 2 },
    }, { type: 'driverLocation', point: { lat: 1, lng: 2 } });

    const cancelled = riderLifecycleReducer(stale, {
      type: 'rideUpdated',
      message: { type: 'ride.updated', ride_id: 'ride-1', status: 'cancelled' },
    });

    expect(cancelled).toMatchObject({
      stage: 'home',
      menuSection: null,
      ride: null,
      rideStatus: undefined,
      rideEta: undefined,
      driver: undefined,
      tripRouteError: undefined,
      pendingDestination: undefined,
      cancelBusy: false,
      cancelError: undefined,
      terminalRideId: 'ride-1',
      terminalStatus: 'cancelled',
    });

    const duplicate = riderLifecycleReducer(cancelled, {
      type: 'rideUpdated',
      message: { type: 'ride.updated', ride_id: 'ride-1', status: 'cancelled' },
    });
    expect(duplicate).toBe(cancelled);
  });

  it('converges no_driver_available to home like cancellation', () => {
    const state = riderLifecycleReducer(activeState('ride-1', 'pending'), {
      type: 'rideUpdated',
      message: { type: 'ride.updated', ride_id: 'ride-1', status: 'no_driver_available' },
    });
    expect(state.stage).toBe('home');
    expect(state.ride).toBeNull();
    expect(state.terminalStatus).toBe('no_driver_available');
  });

  it('handles completed once and keeps the receipt for duplicate events', () => {
    const completed = riderLifecycleReducer(activeState('ride-1', 'in_progress'), {
      type: 'rideUpdated',
      message: { type: 'ride.updated', ride_id: 'ride-1', status: 'completed' },
    });
    expect(completed).toMatchObject({
      stage: 'receipt',
      rideStatus: 'completed',
      menuSection: null,
      terminalRideId: 'ride-1',
      terminalStatus: 'completed',
    });

    const withReceipt = riderLifecycleReducer(completed, {
      type: 'receiptLoaded',
      rideId: 'ride-1',
      receipt: { ride: makeRide('ride-1', 'completed') } as never,
    });
    const duplicate = riderLifecycleReducer(withReceipt, {
      type: 'rideUpdated',
      message: { type: 'ride.updated', ride_id: 'ride-1', status: 'completed' },
    });
    expect(duplicate).toBe(withReceipt);
    expect(duplicate.receipt).toBe(withReceipt.receipt);
  });

  it('ignores late or mismatched WS events and driver locations after reset', () => {
    const active = activeState('new-ride', 'accepted');
    const staleAccepted = riderLifecycleReducer(active, {
      type: 'rideUpdated',
      message: { type: 'ride.updated', ride_id: 'old-ride', status: 'accepted' },
    });
    expect(staleAccepted).toBe(active);

    const afterReset = riderLifecycleReducer(active, {
      type: 'rideRestored',
      ride: null,
      stops: [],
    });
    expect(riderLifecycleReducer(afterReset, {
      type: 'rideUpdated',
      message: { type: 'ride.updated', ride_id: 'new-ride', status: 'accepted' },
    })).toBe(afterReset);
    expect(riderLifecycleReducer(afterReset, {
      type: 'driverLocation',
      point: { lat: 1, lng: 2 },
    })).toBe(afterReset);
  });

  it('clears ride state on cancel success and ignores stale cancel responses', () => {
    const stale = apply(activeState('ride-1', 'accepted'), {
      type: 'setMenuSection',
      section: 'feedback',
    }, { type: 'setRouteError', message: 'route failed' }, { type: 'setRideEta', eta: 45 }, {
      type: 'cancelStarted',
      rideId: 'ride-1',
    });

    const cancelled = riderLifecycleReducer(stale, {
      type: 'cancelSucceeded',
      rideId: 'ride-1',
    });
    expect(cancelled).toMatchObject({
      stage: 'home',
      menuSection: null,
      ride: null,
      rideStops: [],
      rideStatus: undefined,
      rideEta: undefined,
      driver: undefined,
      tripRouteError: undefined,
      requestError: undefined,
      pendingDestination: undefined,
      cancelBusy: false,
      cancelError: undefined,
      terminalRideId: 'ride-1',
      terminalStatus: 'cancelled',
    });

    const staleFailure = riderLifecycleReducer(activeState('ride-2', 'pending'), {
      type: 'cancelFailed',
      rideId: 'ride-1',
      message: 'Ride can no longer be cancelled',
    });
    expect(staleFailure.ride?.id).toBe('ride-2');
    expect(staleFailure.cancelError).toBeUndefined();

    const staleSuccess = riderLifecycleReducer(activeState('ride-2', 'pending'), {
      type: 'cancelSucceeded',
      rideId: 'ride-1',
    });
    expect(staleSuccess.ride?.id).toBe('ride-2');
    expect(staleSuccess.stage).toBe('matching');
  });

  it('keeps the ride and exposes the public error on a non-conflict cancel failure', () => {
    const started = apply(activeState('ride-1', 'accepted'), {
      type: 'cancelStarted',
      rideId: 'ride-1',
    });
    const failed = riderLifecycleReducer(started, {
      type: 'cancelFailed',
      rideId: 'ride-1',
      message: 'The service is unavailable. Please try again.',
    });
    expect(failed.ride?.id).toBe('ride-1');
    expect(failed.cancelBusy).toBe(false);
    expect(failed.cancelError).toBe('The service is unavailable. Please try again.');
    expect(failed.stage).toBe('trip');
  });

  it('refreshes authoritative state after a conflict and keeps the public message', () => {
    const conflicted = apply(activeState('ride-1', 'accepted'), {
      type: 'cancelStarted',
      rideId: 'ride-1',
    }, { type: 'cancelFailed', rideId: 'ride-1', message: 'ride can no longer be cancelled' });

    const refreshed = riderLifecycleReducer(conflicted, {
      type: 'rideRestored',
      ride: makeRide('ride-1', 'in_progress'),
      stops: [],
      cancelError: 'ride can no longer be cancelled',
    });
    expect(refreshed).toMatchObject({
      stage: 'trip',
      rideStatus: 'in_progress',
      ride: { id: 'ride-1', status: 'in_progress' },
      cancelBusy: false,
      cancelError: 'ride can no longer be cancelled',
    });
    // Cancellation is no longer allowed from the refreshed status.
    expect(refreshed.rideStatus).toBe('in_progress');
  });

  it('converges to home when a conflict refresh finds no active ride', () => {
    const conflicted = apply(activeState('ride-1', 'accepted'), {
      type: 'cancelStarted',
      rideId: 'ride-1',
    }, { type: 'cancelFailed', rideId: 'ride-1', message: 'ride can no longer be cancelled' });
    const refreshed = riderLifecycleReducer(conflicted, {
      type: 'rideRestored',
      ride: null,
      stops: [],
    });
    expect(refreshed.stage).toBe('home');
    expect(refreshed.ride).toBeNull();
    expect(refreshed.cancelError).toBeUndefined();
  });

  it('rejects receipt and rating responses from an older ride', () => {
    const receiptState = riderLifecycleReducer(activeState('ride-1', 'in_progress'), {
      type: 'rideUpdated',
      message: { type: 'ride.updated', ride_id: 'ride-1', status: 'completed' },
    });
    const stale = riderLifecycleReducer(
      { ...receiptState, receipt: { ride: makeRide('ride-1', 'completed') } as never },
      { type: 'rideCreated', ride: makeRide('ride-2', 'pending'), stops: [] },
    );
    expect(stale.ride?.id).toBe('ride-2');
    expect(stale.receipt).toBeUndefined();
    expect(riderLifecycleReducer(stale, {
      type: 'receiptLoaded',
      rideId: 'ride-1',
      receipt: { ride: makeRide('ride-1', 'completed') } as never,
    })).toBe(stale);
  });
});
