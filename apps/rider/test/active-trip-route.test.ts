import { describe, expect, it, vi } from 'vitest';
import type { HandlerNavigationRouteResponse, ModelRideStop } from '@ride-hailing/api-client';
import {
  isTripRouteRequestCurrent,
  loadTripRoute,
  type TripRouteGuardSnapshot,
  type TripRouteGuardTicket,
} from '../src/features/ride/tripRoute';
import { riderEtaForStage, riderRouteRetryReset } from '../src/features/ride/state';

const from = { lat: 40.7128, lng: -74.006, label: 'Pickup' };
const destination = { lat: 40.758, lng: -73.9855, label: 'Destination' };
const newDestination = { lat: 40.759, lng: -73.986, label: 'New Destination' };
type TripPoint = { lat: number; lng: number; label?: string };

function serverStop(
  sequence: number,
  kind: string,
  lat: number,
  lng: number,
  extras: Partial<ModelRideStop> = {},
): ModelRideStop {
  return {
    sequence,
    kind,
    lat,
    lng,
    ...extras,
  };
}

const serverStops = [
  serverStop(1, 'stop', 40.73, -73.99, { address: 'Passed Stop', status: 'passed' }),
  serverStop(2, 'stop', 40.74, -73.98, { address: 'Pending Stop', status: 'pending' }),
  serverStop(3, 'destination', 40.758, -73.9855, { status: 'pending' }),
];

function routeResponse(
  overrides: Partial<HandlerNavigationRouteResponse> = {},
): HandlerNavigationRouteResponse {
  return {
    polyline: [from, { lat: 40.74, lng: -73.98 }, destination],
    total_distance_m: 1200,
    total_duration_s: 240,
    is_estimate: false,
    snapped_waypoints: [],
    ...overrides,
  };
}

const ticket: TripRouteGuardTicket = {
  authEpoch: 1,
  rideId: 'ride-1',
  requestId: 5,
  stages: ['trip'],
};

const currentSnapshot: TripRouteGuardSnapshot = {
  authEpoch: 1,
  hasSession: true,
  requestId: 5,
  rideId: 'ride-1',
  terminalRideId: undefined,
  stage: 'trip',
  status: 'in_progress',
};

describe('active-trip route restore and retry', () => {
  it('restores an active ride route through pending stops and returns totals', async () => {
    const route = vi.fn(async (..._args: [TripPoint, TripPoint, readonly TripPoint[]]) => {
      void _args;
      return routeResponse({ total_distance_m: 4200, total_duration_s: 540 });
    });
    const outcome = await loadTripRoute(
      { from, destination, serverStops },
      { route, isCurrent: () => true },
    );
    expect(route).toHaveBeenCalledTimes(1);
    expect(route).toHaveBeenCalledWith(from, destination, [
      { lat: 40.74, lng: -73.98, label: 'Pending Stop' },
    ]);
    expect(outcome).toMatchObject({
      kind: 'loaded',
      result: {
        routeState: { status: 'ready' },
        etaSeconds: 540,
        totalDistanceM: 4200,
        totalDurationS: 540,
      },
    });
  });

  it('returns an explicit error outcome for a restore failure and retries the same itinerary', async () => {
    const route = vi.fn()
      .mockRejectedValueOnce(new Error('Route unavailable.'))
      .mockResolvedValueOnce(routeResponse({ total_distance_m: 1800, total_duration_s: 300 }));
    const first = await loadTripRoute(
      { from, destination, serverStops },
      { route, isCurrent: () => true },
    );
    expect(first.kind).toBe('error');
    if (first.kind === 'error') {
      expect((first.error as Error).message).toBe('Route unavailable.');
    }

    const retry = await loadTripRoute(
      { from, destination, serverStops },
      { route, isCurrent: () => true },
    );
    expect(retry).toMatchObject({
      kind: 'loaded',
      result: { totalDistanceM: 1800, totalDurationS: 300 },
    });
    expect(route).toHaveBeenCalledTimes(2);
    expect(route.mock.calls[0]?.[2]).toEqual(route.mock.calls[1]?.[2]);
    expect(route.mock.calls[1]?.[2]).toEqual([
      { lat: 40.74, lng: -73.98, label: 'Pending Stop' },
    ]);
  });

  it('ignores stale restore/retry successes and failures after a ride or auth change', async () => {
    let snapshot: TripRouteGuardSnapshot = { ...currentSnapshot, stage: 'matching' };
    const matchingTicket: TripRouteGuardTicket = { ...ticket, stages: ['matching', 'trip'] };
    const route = vi.fn(async () => routeResponse());
    const staleSuccess = await loadTripRoute(
      { from, destination, serverStops },
      {
        route: async () => {
          snapshot = { ...snapshot, rideId: 'ride-2' };
          return routeResponse();
        },
        isCurrent: () => isTripRouteRequestCurrent(matchingTicket, snapshot),
      },
    );
    expect(staleSuccess).toEqual({ kind: 'stale' });
    expect(route).not.toHaveBeenCalled();

    let failingSnapshot: TripRouteGuardSnapshot = { ...currentSnapshot };
    const staleFailure = await loadTripRoute(
      { from, destination, serverStops },
      {
        route: async () => {
          failingSnapshot = { ...failingSnapshot, authEpoch: 2 };
          throw new Error('late route failure');
        },
        isCurrent: () => isTripRouteRequestCurrent(ticket, failingSnapshot),
      },
    );
    expect(staleFailure).toEqual({ kind: 'stale' });
  });

  it('destination change and retry return fresh totals from the authoritative pending stops', async () => {
    const authoritativeStops = [
      serverStop(1, 'stop', 40.735, -73.995, { address: 'Updated Stop', status: 'pending' }),
      serverStop(2, 'destination', 40.759, -73.986, { status: 'pending' }),
    ];
    const route = vi.fn()
      .mockResolvedValueOnce(routeResponse({ total_distance_m: 2500, total_duration_s: 350 }))
      .mockResolvedValueOnce(routeResponse({ total_distance_m: 3100, total_duration_s: 410 }));
    const changed = await loadTripRoute(
      { from, destination: newDestination, serverStops: authoritativeStops },
      { route, isCurrent: () => true },
    );
    expect(changed).toMatchObject({
      kind: 'loaded',
      result: { totalDistanceM: 2500, totalDurationS: 350, etaSeconds: 350 },
    });

    const retriedStops = [
      {
        ...routeStop(authoritativeStops[0]!),
        status: 'passed' as const,
        passed_at: '2026-12-29T10:00:00Z',
      },
      serverStop(2, 'destination', 40.759, -73.986, { status: 'pending' }),
    ];
    const retry = await loadTripRoute(
      { from, destination: newDestination, serverStops: retriedStops },
      { route, isCurrent: () => true },
    );
    expect(retry).toMatchObject({
      kind: 'loaded',
      result: { totalDistanceM: 3100, totalDurationS: 410, etaSeconds: 410 },
    });
    expect(route.mock.calls[1]?.[1]).toEqual(newDestination);
    expect(route.mock.calls[1]?.[2]).toEqual([]);
  });
});

function routeStop(stop: ModelRideStop): ModelRideStop {
  return { ...stop };
}

describe('trip route request guard', () => {
  it('survives unrelated WS dispatches and invalidates superseded ride/auth/terminal changes', () => {
    expect(isTripRouteRequestCurrent(ticket, currentSnapshot)).toBe(true);

    // driver.location, stop_progress and non-terminal ride updates do not
    // change the route identity fields.
    expect(isTripRouteRequestCurrent(ticket, {
      ...currentSnapshot,
      status: 'driver_arrived',
    })).toBe(true);
    expect(isTripRouteRequestCurrent(ticket, {
      ...currentSnapshot,
      stage: 'trip',
      status: 'accepted',
    })).toBe(true);

    // Matching -> trip acceptance is an allowed active-ride stage transition.
    const activeTicket: TripRouteGuardTicket = { ...ticket, stages: ['matching', 'trip'] };
    expect(isTripRouteRequestCurrent(activeTicket, {
      ...currentSnapshot,
      stage: 'matching',
      status: 'pending',
    })).toBe(true);
    expect(isTripRouteRequestCurrent(activeTicket, {
      ...currentSnapshot,
      stage: 'trip',
      status: 'accepted',
    })).toBe(true);

    // A new route request (destination change/retry/stop progress) supersedes it.
    expect(isTripRouteRequestCurrent(ticket, { ...currentSnapshot, requestId: 6 })).toBe(false);
    // Ride replacement or terminal tombstone invalidates it.
    expect(isTripRouteRequestCurrent(ticket, { ...currentSnapshot, rideId: 'ride-2' })).toBe(false);
    expect(isTripRouteRequestCurrent(ticket, {
      ...currentSnapshot,
      terminalRideId: 'ride-1',
    })).toBe(false);
    expect(isTripRouteRequestCurrent(ticket, { ...currentSnapshot, status: 'completed' })).toBe(false);
    expect(isTripRouteRequestCurrent(ticket, { ...currentSnapshot, status: 'cancelled' })).toBe(false);
    expect(isTripRouteRequestCurrent(ticket, { ...currentSnapshot, stage: 'receipt' })).toBe(false);
    // Auth/session changes invalidate it.
    expect(isTripRouteRequestCurrent(ticket, { ...currentSnapshot, authEpoch: 2 })).toBe(false);
    expect(isTripRouteRequestCurrent(ticket, { ...currentSnapshot, hasSession: false })).toBe(false);
  });

  it('keeps an in-flight retry alive across concurrent WS dispatches but drops a superseded response', async () => {
    let snapshot: TripRouteGuardSnapshot = { ...currentSnapshot };
    let resolveRetry!: (value: HandlerNavigationRouteResponse) => void;
    const retryOutcome = loadTripRoute(
      { from, destination, serverStops },
      {
        route: () => new Promise<HandlerNavigationRouteResponse>((resolve) => {
          resolveRetry = resolve;
        }),
        isCurrent: () => isTripRouteRequestCurrent(ticket, snapshot),
      },
    );
    // Concurrent driver.location + ride.stop_progress + ride.updated dispatch:
    // only the lifecycle status/stop arrays change, not the route identity.
    snapshot = { ...snapshot, status: 'driver_arrived' };
    resolveRetry(routeResponse({ total_distance_m: 3000, total_duration_s: 420 }));
    await expect(retryOutcome).resolves.toMatchObject({
      kind: 'loaded',
      result: { totalDistanceM: 3000, totalDurationS: 420, etaSeconds: 420 },
    });

    let resolveSuperseded!: (value: HandlerNavigationRouteResponse) => void;
    let supersededSnapshot: TripRouteGuardSnapshot = { ...currentSnapshot, requestId: 5 };
    const supersededOutcome = loadTripRoute(
      { from, destination, serverStops },
      {
        route: () => new Promise<HandlerNavigationRouteResponse>((resolve) => {
          resolveSuperseded = resolve;
        }),
        isCurrent: () => isTripRouteRequestCurrent(
          { ...ticket, requestId: 5 },
          supersededSnapshot,
        ),
      },
    );
    // Destination change starts a newer route request.
    supersededSnapshot = { ...supersededSnapshot, requestId: 6 };
    resolveSuperseded(routeResponse());
    await expect(supersededOutcome).resolves.toEqual({ kind: 'stale' });

    let rejectSuperseded!: (reason?: unknown) => void;
    let failureSnapshot: TripRouteGuardSnapshot = { ...currentSnapshot };
    const failureOutcome = loadTripRoute(
      { from, destination, serverStops },
      {
        route: () => new Promise<HandlerNavigationRouteResponse>((_resolve, reject) => {
          rejectSuperseded = reject;
        }),
        isCurrent: () => isTripRouteRequestCurrent(ticket, failureSnapshot),
      },
    );
    // Ride terminates while the retry is in flight.
    failureSnapshot = { ...failureSnapshot, status: 'completed' };
    rejectSuperseded(new Error('late failure'));
    await expect(failureOutcome).resolves.toEqual({ kind: 'stale' });
  });
});

describe('active-trip ETA ownership', () => {
  it('route durations stay route summary data and never become the driver ETA', async () => {
    const loaded = await loadTripRoute(
      { from, destination, serverStops },
      { route: async () => routeResponse({ total_duration_s: 600 }), isCurrent: () => true },
    );
    expect(loaded.kind).toBe('loaded');
    if (loaded.kind !== 'loaded') return;
    expect(loaded.result.etaSeconds).toBe(600);
    expect(loaded.result.totalDurationS).toBe(600);
    expect(riderEtaForStage('home', loaded.result.etaSeconds, undefined)).toBe(600);
    expect(riderEtaForStage('matching', loaded.result.etaSeconds, undefined)).toBeUndefined();
    expect(riderEtaForStage('trip', loaded.result.etaSeconds, undefined)).toBeUndefined();
    expect(riderEtaForStage('trip', loaded.result.etaSeconds, 120)).toBe(120);

    const unknown = await loadTripRoute(
      { from, destination, serverStops },
      { route: async () => routeResponse({ total_duration_s: 300 }), isCurrent: () => true },
    );
    expect(unknown.kind).toBe('loaded');
    if (unknown.kind !== 'loaded') return;
    expect(unknown.result.totalDurationS).toBe(300);
    expect(unknown.result.etaSeconds).toBeUndefined();
    expect(riderEtaForStage('trip', unknown.result.etaSeconds, undefined)).toBeUndefined();
  });

  it('route retry reset clears line, totals and route ETA together', () => {
    const reset = riderRouteRetryReset();
    expect(reset).toEqual({
      routeState: { status: 'error' },
      etaSeconds: undefined,
      totalDistanceM: undefined,
      totalDurationS: undefined,
      rideEta: undefined,
    });
  });
});
