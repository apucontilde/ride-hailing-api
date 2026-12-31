import { describe, expect, it, vi } from 'vitest';
import type { HandlerRideWithStopsResponse, ModelRide } from '@ride-hailing/api-client';
import {
  initialRiderLifecycleState,
  riderLifecycleReducer,
  rideStatusRank,
  shouldApplyRestoredRideEndpoints,
  type RiderLifecycleState,
} from '../src/features/ride/state';
import {
  isLifecycleTicketCurrent,
  nextLifecycleTicket,
  resolveCurrentRide,
  resolveRideCreation,
} from '../src/features/ride/requestFlow';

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

function response(ride: ModelRide | null, stops: HandlerRideWithStopsResponse['stops'] = []): HandlerRideWithStopsResponse {
  return { ride, stops };
}

function activeState(id = 'ride-1', status = 'pending'): RiderLifecycleState {
  return riderLifecycleReducer(initialRiderLifecycleState('home'), {
    type: 'rideCreated',
    ride: makeRide(id, status),
    stops: [],
  });
}

describe('ride creation resolution', () => {
  it('advances immediately from a non-null create response without a current-ride fetch', async () => {
    const current = vi.fn(async () => response(null));
    const outcome = await resolveRideCreation({
      create: async () => response(makeRide('ride-1', 'pending')),
      current,
      isCurrent: () => true,
      messageForError: () => 'unused',
    });
    expect(outcome).toMatchObject({
      kind: 'ride',
      source: 'created',
      ride: { id: 'ride-1', status: 'pending' },
    });
    expect(current).not.toHaveBeenCalled();

    const state = riderLifecycleReducer(initialRiderLifecycleState('home'), {
      type: 'rideCreated',
      ride: outcome.kind === 'ride' ? outcome.ride : null,
      stops: [],
    });
    expect(state).toMatchObject({
      stage: 'matching',
      ride: { id: 'ride-1', status: 'pending' },
      rideStatus: 'pending',
    });
  });

  it('reconciles an ambiguous create failure through GET /rides/current and advances', async () => {
    const current = vi.fn(async () => response(makeRide('ride-1', 'accepted')));
    const outcome = await resolveRideCreation({
      create: async () => {
        throw new Error('network timeout');
      },
      current,
      isCurrent: () => true,
      messageForError: (error) => (error instanceof Error ? error.message : 'failed'),
    });
    expect(current).toHaveBeenCalledTimes(1);
    expect(outcome).toMatchObject({
      kind: 'ride',
      source: 'reconciled',
      ride: { id: 'ride-1', status: 'accepted' },
    });

    const state = riderLifecycleReducer(initialRiderLifecycleState('home'), {
      type: 'rideRestored',
      ride: outcome.kind === 'ride' ? outcome.ride : null,
      stops: [],
    });
    expect(state).toMatchObject({
      stage: 'trip',
      ride: { id: 'ride-1', status: 'accepted' },
      requestError: undefined,
    });
  });

  it('stays on Home with the public error when reconciliation confirms no active ride', async () => {
    const outcome = await resolveRideCreation({
      create: async () => {
        throw new Error('network timeout');
      },
      current: async () => response(null),
      isCurrent: () => true,
      messageForError: (error) => (error instanceof Error ? error.message : 'failed'),
    });
    expect(outcome).toEqual({ kind: 'none', error: 'network timeout' });

    const state = riderLifecycleReducer(initialRiderLifecycleState('home'), {
      type: 'setRequestError',
      message: outcome.kind === 'none' ? outcome.error : undefined,
    });
    expect(state).toMatchObject({ stage: 'home', ride: null, requestError: 'network timeout' });
  });

  it('treats a 2xx without a ride payload as ambiguous and reconciles', async () => {
    const current = vi.fn(async () => response(makeRide('ride-2', 'pending')));
    const outcome = await resolveRideCreation({
      create: async () => response(null),
      current,
      isCurrent: () => true,
      messageForError: () => 'unused',
    });
    expect(current).toHaveBeenCalledTimes(1);
    expect(outcome).toMatchObject({ kind: 'ride', source: 'reconciled', ride: { id: 'ride-2' } });

    const empty = await resolveRideCreation({
      create: async () => response(null),
      current: async () => response(null),
      isCurrent: () => true,
      messageForError: () => 'unused',
    });
    expect(empty).toEqual({ kind: 'none' });
  });

  it('keeps the create error when the reconciliation fetch is also unavailable', async () => {
    const outcome = await resolveRideCreation({
      create: async () => {
        throw new Error('create outage');
      },
      current: async () => {
        throw new Error('current outage');
      },
      isCurrent: () => true,
      messageForError: (error) => (error instanceof Error ? error.message : 'failed'),
    });
    expect(outcome).toEqual({ kind: 'none', error: 'create outage' });
  });

  it('does not apply a create reconciliation after the auth epoch changed', async () => {
    let current = true;
    const fetchCurrent = vi.fn(async () => response(makeRide('ride-1', 'pending')));
    const outcome = await resolveRideCreation({
      create: async () => {
        current = false;
        throw new Error('timeout');
      },
      current: fetchCurrent,
      isCurrent: () => current,
      messageForError: () => 'failed',
    });
    expect(outcome).toEqual({ kind: 'stale' });
    expect(fetchCurrent).not.toHaveBeenCalled();
  });
});

describe('restore/reconnect stale guards', () => {
  it('rejects a restore started before a newer create/WS lifecycle dispatch', () => {
    const ticket = nextLifecycleTicket(0, 0);
    const latestRequest = ticket.requestId;
    const createEpoch = 1;
    expect(isLifecycleTicketCurrent(ticket, latestRequest, createEpoch)).toBe(false);
    expect(isLifecycleTicketCurrent(ticket, latestRequest, ticket.epoch)).toBe(true);

    const newer = nextLifecycleTicket(latestRequest, createEpoch);
    expect(isLifecycleTicketCurrent(ticket, newer.requestId, createEpoch)).toBe(false);
    expect(isLifecycleTicketCurrent(newer, newer.requestId, createEpoch)).toBe(true);
  });

  it('drops a stale null restore response racing a created ride', async () => {
    const ticket = nextLifecycleTicket(0, 0);
    let latestRequest = ticket.requestId;
    let epoch = ticket.epoch;
    let state = initialRiderLifecycleState('home');

    // The create response lands first and bumps the lifecycle epoch.
    state = riderLifecycleReducer(state, {
      type: 'rideCreated',
      ride: makeRide('ride-1', 'pending'),
      stops: [],
    });
    epoch += 1;
    latestRequest = nextLifecycleTicket(latestRequest, epoch).requestId;

    const staleRestore = await resolveCurrentRide({
      current: async () => response(null),
      isCurrent: () => isLifecycleTicketCurrent(ticket, latestRequest, epoch),
    });
    expect(staleRestore).toEqual({ kind: 'stale' });
    expect(state.stage).toBe('matching');
  });

  it('finds no active ride only from an authoritative 200 and treats failures as outages', async () => {
    expect(await resolveCurrentRide({
      current: async () => response(null),
      isCurrent: () => true,
    })).toEqual({ kind: 'ride', ride: null, stops: [] });

    expect(await resolveCurrentRide({
      current: async () => {
        throw new Error('db down');
      },
      isCurrent: () => true,
    })).toEqual({ kind: 'failed' });
  });

  it('keeps a completed receipt across a reconnect null restore', () => {
    const receipt = riderLifecycleReducer(activeState('ride-1', 'in_progress'), {
      type: 'rideUpdated',
      message: { type: 'ride.updated', ride_id: 'ride-1', status: 'completed' },
    });
    const restored = riderLifecycleReducer(receipt, {
      type: 'rideRestored',
      ride: null,
      stops: [],
    });
    expect(restored).toBe(receipt);
    expect(restored.stage).toBe('receipt');
  });

  it('adopts a same-status reconnect restore without wiping live driver/ETA state', () => {
    const live = riderLifecycleReducer(activeState('ride-1', 'accepted'), {
      type: 'rideUpdated',
      message: {
        type: 'ride.updated',
        ride_id: 'ride-1',
        status: 'accepted',
        eta_seconds: 120,
        driver: { location: { lat: 9.931, lng: -84.081 } },
      },
    });
    expect(live.driver).toEqual({ lat: 9.931, lng: -84.081, heading: undefined, label: 'Driver' });
    const restored = riderLifecycleReducer(live, {
      type: 'rideRestored',
      ride: makeRide('ride-1', 'accepted'),
      stops: [],
    });
    expect(restored.stage).toBe('trip');
    expect(restored.driver).toEqual(live.driver);
    expect(restored.rideEta).toBe(120);
  });
});

describe('missing-local-ride WS recovery and terminal convergence', () => {
  const home = initialRiderLifecycleState('home');

  it('recovers accepted and pending rides from authoritative WS frames when local ride is null', () => {
    const accepted = riderLifecycleReducer(home, {
      type: 'rideUpdated',
      message: {
        type: 'ride.updated',
        ride_id: 'ride-9',
        status: 'accepted',
        pickup: { lat: 9.93, lng: -84.08, address: 'Pickup' },
        dropoff: { lat: 9.94, lng: -84.09, address: 'Destination' },
        driver: { location: { lat: 9.931, lng: -84.081 } },
      },
    });
    expect(accepted).toMatchObject({
      stage: 'trip',
      ride: {
        id: 'ride-9',
        status: 'accepted',
        pickup_lat: 9.93,
        pickup_lng: -84.08,
        dropoff_lat: 9.94,
        dropoff_lng: -84.09,
      },
      rideStatus: 'accepted',
      terminalRideId: undefined,
    });

    const pending = riderLifecycleReducer(home, {
      type: 'rideUpdated',
      message: {
        type: 'ride.updated',
        ride_id: 'ride-10',
        status: 'pending',
        pickup: { lat: 1, lng: 2 },
        dropoff: { lat: 3, lng: 4 },
      },
    });
    expect(pending).toMatchObject({
      stage: 'matching',
      ride: { id: 'ride-10', status: 'pending' },
      rideStatus: 'pending',
    });
  });

  it('converges completed while local ride is null to the receipt and loads its receipt', () => {
    const completed = riderLifecycleReducer(home, {
      type: 'rideUpdated',
      message: {
        type: 'ride.updated',
        ride_id: 'ride-11',
        status: 'completed',
        payment_status: 'failed',
      },
    });
    expect(completed).toMatchObject({
      stage: 'receipt',
      ride: { id: 'ride-11', status: 'completed', payment_status: 'failed' },
      rideStatus: 'completed',
      terminalRideId: 'ride-11',
      terminalStatus: 'completed',
    });
    const withReceipt = riderLifecycleReducer(completed, {
      type: 'receiptLoaded',
      rideId: 'ride-11',
      receipt: { receipt: { currency: 'USD', breakdown: { currency: 'USD', minor_unit_exponent: 2 } } } as never,
    });
    expect(withReceipt.receipt).toEqual({
      receipt: { currency: 'USD', breakdown: { currency: 'USD', minor_unit_exponent: 2 } },
    });
    const duplicate = riderLifecycleReducer(withReceipt, {
      type: 'rideUpdated',
      message: { type: 'ride.updated', ride_id: 'ride-11', status: 'completed' },
    });
    expect(duplicate).toBe(withReceipt);
  });

  it('converges cancelled/no_driver_available while local ride is null and blocks reopening', () => {
    const cancelled = riderLifecycleReducer(home, {
      type: 'rideUpdated',
      message: { type: 'ride.updated', ride_id: 'ride-12', status: 'cancelled' },
    });
    expect(cancelled).toMatchObject({
      stage: 'home',
      ride: null,
      terminalRideId: 'ride-12',
      terminalStatus: 'cancelled',
    });
    expect(riderLifecycleReducer(cancelled, {
      type: 'rideUpdated',
      message: { type: 'ride.updated', ride_id: 'ride-12', status: 'accepted' },
    })).toBe(cancelled);
    expect(riderLifecycleReducer(cancelled, {
      type: 'rideRestored',
      ride: makeRide('ride-12', 'pending'),
      stops: [],
    })).toBe(cancelled);
    expect(riderLifecycleReducer(cancelled, {
      type: 'rideCreated',
      ride: makeRide('ride-12', 'pending'),
      stops: [],
    })).toBe(cancelled);

    const noDriver = riderLifecycleReducer(home, {
      type: 'rideUpdated',
      message: { type: 'ride.updated', ride_id: 'ride-13', status: 'no_driver_available' },
    });
    expect(noDriver).toMatchObject({
      stage: 'home',
      ride: null,
      terminalRideId: 'ride-13',
      terminalStatus: 'no_driver_available',
      requestError: 'No driver available',
    });
  });

  it('keeps a no-driver terminal reason and error through a late restore/create race', () => {
    const terminal = riderLifecycleReducer(home, {
      type: 'rideUpdated',
      message: { type: 'ride.updated', ride_id: 'ride-14', status: 'no_driver_available' },
    });
    expect(terminal.requestError).toBe('No driver available');

    const restored = riderLifecycleReducer(terminal, {
      type: 'rideRestored',
      ride: null,
      stops: [],
    });
    expect(restored).toMatchObject({
      stage: 'home',
      ride: null,
      terminalRideId: 'ride-14',
      terminalStatus: 'no_driver_available',
      requestError: 'No driver available',
    });

    const lateCreate = riderLifecycleReducer(restored, {
      type: 'rideCreated',
      ride: makeRide('ride-14', 'pending'),
      stops: [],
    });
    expect(lateCreate).toMatchObject({
      stage: 'home',
      ride: null,
      terminalRideId: 'ride-14',
      terminalStatus: 'no_driver_available',
      requestError: 'No driver available',
    });
  });

  it('does not reopen a completed receipt after Done on late WS or restore frames', () => {
    const completed = riderLifecycleReducer(activeState('ride-14', 'in_progress'), {
      type: 'rideUpdated',
      message: { type: 'ride.updated', ride_id: 'ride-14', status: 'completed' },
    });
    expect(completed).toMatchObject({
      stage: 'receipt',
      ride: { id: 'ride-14' },
      rideStatus: 'completed',
      terminalRideId: 'ride-14',
      terminalStatus: 'completed',
    });
    const staleReceipt = {
      ...completed,
      receipt: { ride: makeRide('ride-14', 'completed') } as never,
      receiptError: 'Receipt unavailable.',
      ratingOpen: true,
      ratingBusy: true,
      ratingError: 'Rating failed.',
      ratedScore: 4,
      paymentBusy: true,
      paymentError: 'Payment failed.',
      paymentErrorKind: 'change' as const,
      paymentRetryNonRetryable: true,
      requestError: 'Request failed.',
      tripRouteError: 'Route failed.',
      cancelError: 'Cancel failed.',
      pendingDestination: { id: 'p1', name: 'Plaza', lat: 1, lng: 2 },
    };
    const done = riderLifecycleReducer(staleReceipt, { type: 'rideDone' });
    expect(done).toMatchObject({
      stage: 'home',
      menuSection: null,
      ride: null,
      rideStops: [],
      rideStatus: undefined,
      rideEta: undefined,
      driver: undefined,
      receipt: undefined,
      receiptError: undefined,
      ratingOpen: false,
      ratingBusy: false,
      ratingError: undefined,
      ratedScore: undefined,
      paymentBusy: false,
      paymentError: undefined,
      paymentErrorKind: undefined,
      paymentRetryNonRetryable: false,
      requestError: undefined,
      tripRouteError: undefined,
      cancelBusy: false,
      cancelError: undefined,
      pendingDestination: undefined,
      terminalRideId: 'ride-14',
      terminalStatus: 'completed',
    });
    expect(riderLifecycleReducer(done, {
      type: 'rideUpdated',
      message: { type: 'ride.updated', ride_id: 'ride-14', status: 'completed' },
    })).toBe(done);
    expect(riderLifecycleReducer(done, {
      type: 'rideUpdated',
      message: { type: 'ride.updated', ride_id: 'ride-14', status: 'accepted' },
    })).toBe(done);
    expect(riderLifecycleReducer(done, {
      type: 'rideRestored',
      ride: makeRide('ride-14', 'completed'),
      stops: [],
    })).toBe(done);
    expect(riderLifecycleReducer(done, {
      type: 'rideRestored',
      ride: null,
      stops: [],
    })).toBe(done);
    // A late completed-ride restore/WS frame must not refill pickup/dropoff.
    expect(shouldApplyRestoredRideEndpoints(done, makeRide('ride-14', 'completed'))).toBe(false);
    expect(shouldApplyRestoredRideEndpoints(done, makeRide('ride-14', 'accepted'))).toBe(false);
    expect(shouldApplyRestoredRideEndpoints(completed, makeRide('ride-14', 'completed'))).toBe(false);
    // Active-ride restore and a different/new ride still fill endpoints.
    const active = activeState('ride-15', 'accepted');
    expect(shouldApplyRestoredRideEndpoints(
      active,
      makeRide('ride-15', 'accepted'),
    )).toBe(true);
    expect(shouldApplyRestoredRideEndpoints(
      initialRiderLifecycleState('login'),
      makeRide('ride-15', 'accepted'),
    )).toBe(true);
    expect(shouldApplyRestoredRideEndpoints(done, makeRide('ride-16', 'accepted'))).toBe(true);

    const nextRide = riderLifecycleReducer(done, {
      type: 'rideCreated',
      ride: makeRide('ride-15', 'pending'),
      stops: [],
    });
    expect(nextRide).toMatchObject({
      stage: 'matching',
      ride: { id: 'ride-15' },
      terminalRideId: undefined,
    });
  });

  it('never regresses a newer WS status with a late create response or stage-home action', () => {
    const accepted = activeState('ride-16', 'accepted');
    expect(riderLifecycleReducer(accepted, {
      type: 'rideCreated',
      ride: makeRide('ride-16', 'pending'),
      stops: [],
    })).toBe(accepted);
    expect(rideStatusRank('accepted')).toBeGreaterThan(rideStatusRank('pending'));

    expect(riderLifecycleReducer(accepted, { type: 'stage', stage: 'home' })).toBe(accepted);
    const matching = activeState('ride-17', 'pending');
    expect(riderLifecycleReducer(matching, { type: 'stage', stage: 'home' })).toBe(matching);
    const receipt = riderLifecycleReducer(activeState('ride-18', 'in_progress'), {
      type: 'rideUpdated',
      message: { type: 'ride.updated', ride_id: 'ride-18', status: 'completed' },
    });
    expect(riderLifecycleReducer(receipt, { type: 'stage', stage: 'home' })).toBe(receipt);
  });
});
