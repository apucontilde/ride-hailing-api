import { describe, expect, it } from 'vitest';
import type { ModelRide, ModelRideStop, RideStopProgressMessage } from '@ride-hailing/api-client';
import {
  initialRiderLifecycleState,
  riderLifecycleReducer,
  type RiderLifecycleState,
} from '../src/features/ride/state';
import {
  applyStopProgressToStops,
  markerPointsFromStops,
  mergeRiderStops,
  parseRiderStops,
  parseStopProgressMessage,
  pendingRoutePointsFromStops,
} from '../src/features/ride/stops';

function makeRide(id: string, status: string, extra: Partial<ModelRide> = {}): ModelRide {
  return {
    id,
    rider_id: 'rider-1',
    status,
    pickup_lat: 9.93,
    pickup_lng: -84.08,
    dropoff_lat: 9.95,
    dropoff_lng: -84.06,
    ...extra,
  } as unknown as ModelRide;
}

function stopRow(overrides: Partial<ModelRideStop> = {}): ModelRideStop {
  return {
    sequence: 1,
    kind: 'stop',
    lat: 9.935,
    lng: -84.075,
    status: 'pending',
    passed_at: null,
    ...overrides,
  };
}

const STOP_1 = stopRow({ id: 's1', sequence: 1, lat: 9.935, lng: -84.075, address: 'Stop One' });
const STOP_2 = stopRow({ id: 's2', sequence: 2, lat: 9.94, lng: -84.07, address: 'Stop Two' });
const DESTINATION = stopRow({
  id: 'dest',
  sequence: 3,
  kind: 'destination',
  lat: 9.95,
  lng: -84.06,
  address: 'Destination',
});

function progress(
  overrides: Partial<RideStopProgressMessage> = {},
): RideStopProgressMessage {
  return {
    type: 'ride.stop_progress',
    ride_id: 'ride-1',
    stop_id: 's1',
    sequence: 1,
    status: 'passed',
    passed_at: '2026-12-29T10:00:00Z',
    ...overrides,
  };
}

function activeTrip(stops: readonly ModelRideStop[] = [STOP_1, STOP_2, DESTINATION]): RiderLifecycleState {
  return riderLifecycleReducer(initialRiderLifecycleState('home'), {
    type: 'rideRestored',
    ride: makeRide('ride-1', 'in_progress'),
    stops,
  });
}

describe('rider typed stops and marker selectors', () => {
  it('preserves kind/status/passed_at/sequence and drops malformed rows', () => {
    const parsed = parseRiderStops([
      {
        ...STOP_1,
        status: 'passed',
        passed_at: '2026-12-29T09:00:00Z',
      },
      STOP_2,
      DESTINATION,
      { id: 'bad-placeholder', sequence: 4, kind: 'stop', lat: 0, lng: 0 },
      { id: 'bad-range', sequence: 5, kind: 'stop', lat: 95, lng: -84 },
    ]);
    expect(parsed).toEqual([
      {
        id: 's1',
        sequence: 1,
        kind: 'stop',
        lat: 9.935,
        lng: -84.075,
        address: 'Stop One',
        status: 'passed',
        passed_at: '2026-12-29T09:00:00Z',
      },
      {
        id: 's2',
        sequence: 2,
        kind: 'stop',
        lat: 9.94,
        lng: -84.07,
        address: 'Stop Two',
        status: 'pending',
        passed_at: null,
      },
      {
        id: 'dest',
        sequence: 3,
        kind: 'destination',
        lat: 9.95,
        lng: -84.06,
        address: 'Destination',
        status: 'pending',
        passed_at: null,
      },
    ]);
  });

  it('markers exclude the destination sentinel and passed stops in sequence order', () => {
    const stops = parseRiderStops([
      { ...STOP_1, status: 'passed', passed_at: '2026-12-29T09:00:00Z' },
      STOP_2,
      DESTINATION,
    ]);
    expect(markerPointsFromStops(stops)).toEqual([
      { lat: 9.94, lng: -84.07, label: 'Stop Two' },
    ]);
    expect(markerPointsFromStops(stops).some((point) => point.lat === 9.95 && point.lng === -84.06))
      .toBe(false);
  });

  it('keeps raw server route waypoint inputs even when stops carry snapped pairs', () => {
    const wireStops = [
      {
        ...STOP_1,
        status: 'pending',
        snapped_lat: 9.9351,
        snapped_lng: -84.0751,
      },
      {
        ...STOP_2,
        status: 'passed',
        passed_at: '2026-12-29T10:00:00Z',
        snapped_lat: 9.9401,
        snapped_lng: -84.0701,
      },
      {
        ...DESTINATION,
        snapped_lat: 9.9501,
        snapped_lng: -84.0601,
      },
    ];
    expect(pendingRoutePointsFromStops(wireStops as unknown as ModelRideStop[])).toEqual([
      { lat: 9.935, lng: -84.075, label: 'Stop One' },
    ]);
  });

  it('merges passed progress monotonically over stale pending refetches', () => {
    const passed = parseRiderStops([
      { ...STOP_1, status: 'passed', passed_at: '2026-12-29T09:00:00Z' },
      STOP_2,
      DESTINATION,
    ]);
    const stalePending = mergeRiderStops(passed, [STOP_1, STOP_2, DESTINATION]);
    expect(stalePending[0]).toMatchObject({
      status: 'passed',
      passed_at: '2026-12-29T09:00:00Z',
    });
    expect(stalePending[1]?.status).toBe('pending');
    expect(stalePending[2]?.kind).toBe('destination');
    expect(stalePending[2]?.status).toBe('pending');

    // Incoming authoritative passed rows are accepted (sequence/kind fallback
    // when legacy rows have no ids).
    const accepted = mergeRiderStops(stalePending, [
      { ...STOP_1, id: undefined, status: 'passed', passed_at: '2026-12-29T09:05:00Z' },
      STOP_2,
      DESTINATION,
    ]);
    expect(accepted[0]?.status).toBe('passed');
    expect(accepted[0]?.passed_at).toBe('2026-12-29T09:05:00Z');
  });

  it('applies stop progress only to the matching pending stop and never the destination', () => {
    const stops = parseRiderStops([STOP_1, STOP_2, DESTINATION]);
    const updated = applyStopProgressToStops(stops, {
      rideId: 'ride-1',
      stopId: 's2',
      sequence: 2,
      status: 'passed',
      passedAt: '2026-12-29T10:00:00Z',
    });
    expect(updated[0]?.status).toBe('pending');
    expect(updated[1]).toMatchObject({
      status: 'passed',
      passed_at: '2026-12-29T10:00:00Z',
    });
    expect(updated[2]?.kind).toBe('destination');
    expect(updated[2]?.status).toBe('pending');
    // Duplicate / late frames return the same array (no resurrection or
    // timestamp rewrite).
    expect(applyStopProgressToStops(updated, {
      rideId: 'ride-1',
      stopId: 's2',
      sequence: 2,
      status: 'passed',
      passedAt: '2026-12-29T09:00:00Z',
    })).toBe(updated);
    expect(applyStopProgressToStops(updated, {
      rideId: 'ride-1',
      stopId: 'dest',
      sequence: 3,
      status: 'passed',
      passedAt: '2026-12-29T10:01:00Z',
    })).toBe(updated);
  });

  it('parses flat and wrapped ride.stop_progress frames only when status is passed', () => {
    expect(parseStopProgressMessage(progress())).toEqual({
      rideId: 'ride-1',
      stopId: 's1',
      sequence: 1,
      status: 'passed',
      passedAt: '2026-12-29T10:00:00Z',
    });
    expect(parseStopProgressMessage({
      type: 'ride.stop_progress',
      data: {
        ride_id: 'ride-1',
        stop_id: 's1',
        sequence: 1,
        status: 'passed',
        passed_at: '2026-12-29T10:00:00Z',
      },
    })).toMatchObject({ rideId: 'ride-1', stopId: 's1', sequence: 1, status: 'passed' });
    expect(parseStopProgressMessage(progress({ status: 'pending' as never }))).toBeUndefined();
    expect(parseStopProgressMessage({
      type: 'ride.stop_progress',
      ride_id: 'ride-1',
      status: 'passed',
    })).toBeUndefined();
  });
});

describe('rider lifecycle stop markers and stop-progress reconciliation', () => {
  it('keeps pending-only markers on matching, trip and restored stages without a destination marker', () => {
    const matching = riderLifecycleReducer(initialRiderLifecycleState('home'), {
      type: 'rideCreated',
      ride: makeRide('ride-1', 'pending'),
      stops: [STOP_1, STOP_2, DESTINATION],
    });
    expect(matching.stage).toBe('matching');
    expect(markerPointsFromStops(matching.rideStops)).toEqual([
      { lat: 9.935, lng: -84.075, label: 'Stop One' },
      { lat: 9.94, lng: -84.07, label: 'Stop Two' },
    ]);

    const restored = riderLifecycleReducer(initialRiderLifecycleState('login'), {
      type: 'rideRestored',
      ride: makeRide('ride-1', 'accepted'),
      stops: [
        { ...STOP_1, status: 'passed', passed_at: '2026-12-29T09:00:00Z' },
        STOP_2,
        DESTINATION,
      ],
    });
    expect(restored.stage).toBe('trip');
    expect(markerPointsFromStops(restored.rideStops)).toEqual([
      { lat: 9.94, lng: -84.07, label: 'Stop Two' },
    ]);
  });

  it('updates pending statuses monotonically from WS stop progress and removes the passed marker', () => {
    const state = activeTrip();
    expect(markerPointsFromStops(state.rideStops)).toHaveLength(2);

    const passed = riderLifecycleReducer(state, {
      type: 'stopProgress',
      message: progress(),
    });
    expect(passed.rideStops[0]).toMatchObject({
      sequence: 1,
      status: 'passed',
      passed_at: '2026-12-29T10:00:00Z',
    });
    expect(passed.rideStops[1]?.status).toBe('pending');
    expect(passed.rideStops[2]).toMatchObject({ kind: 'destination', status: 'pending' });
    expect(markerPointsFromStops(passed.rideStops)).toEqual([
      { lat: 9.94, lng: -84.07, label: 'Stop Two' },
    ]);

    // Duplicate and out-of-order late frames never rewrite or resurrect stops.
    expect(riderLifecycleReducer(passed, {
      type: 'stopProgress',
      message: progress({ passed_at: '2026-12-29T09:00:00Z' }),
    })).toBe(passed);
    expect(riderLifecycleReducer(passed, {
      type: 'stopProgress',
      message: progress({ ride_id: 'other-ride' }),
    })).toBe(passed);
    expect(riderLifecycleReducer(passed, {
      type: 'stopProgress',
      message: progress({ status: 'pending' as never }),
    })).toBe(passed);
  });

  it('does not let a stale restore/current or ride sync resurrect a passed stop', () => {
    const passed = riderLifecycleReducer(activeTrip(), {
      type: 'stopProgress',
      message: progress(),
    });
    const staleRestore = riderLifecycleReducer(passed, {
      type: 'rideRestored',
      ride: makeRide('ride-1', 'in_progress'),
      stops: [STOP_1, STOP_2, DESTINATION],
    });
    expect(staleRestore.rideStops[0]).toMatchObject({
      status: 'passed',
      passed_at: '2026-12-29T10:00:00Z',
    });
    expect(markerPointsFromStops(staleRestore.rideStops)).toEqual([
      { lat: 9.94, lng: -84.07, label: 'Stop Two' },
    ]);

    const staleSync = riderLifecycleReducer(passed, {
      type: 'rideSynced',
      ride: makeRide('ride-1', 'in_progress', { version: 2 }),
      stops: [STOP_1, STOP_2, DESTINATION],
    });
    expect(staleSync.rideStops[0]).toMatchObject({
      status: 'passed',
      passed_at: '2026-12-29T10:00:00Z',
    });
  });

  it('ignores stop progress after terminal completion, dismissal, cancel, or null restore', () => {
    const completed = riderLifecycleReducer(activeTrip(), {
      type: 'rideUpdated',
      message: { type: 'ride.updated', ride_id: 'ride-1', status: 'completed' },
    });
    expect(riderLifecycleReducer(completed, {
      type: 'stopProgress',
      message: progress(),
    })).toBe(completed);

    const done = riderLifecycleReducer(completed, { type: 'rideDone' });
    expect(riderLifecycleReducer(done, {
      type: 'stopProgress',
      message: progress(),
    })).toBe(done);

    const cancelled = riderLifecycleReducer(activeTrip(), {
      type: 'rideUpdated',
      message: { type: 'ride.updated', ride_id: 'ride-1', status: 'cancelled' },
    });
    expect(riderLifecycleReducer(cancelled, {
      type: 'stopProgress',
      message: progress(),
    })).toBe(cancelled);

    const cleared = riderLifecycleReducer(activeTrip(), {
      type: 'rideRestored',
      ride: null,
      stops: [],
    });
    expect(riderLifecycleReducer(cleared, {
      type: 'stopProgress',
      message: progress(),
    })).toBe(cleared);
  });
});
