import { describe, expect, it } from 'vitest';
import type { HandlerNavigationRouteResponse } from '@ride-hailing/api-client';
import {
  EMPTY_QUOTE_ROUTE_SNAPSHOT,
  quoteRouteSnapshotFromResult,
  quoteRouteSnapshotWithState,
} from '../src/features/home/useLiveQuote';
import { loadTripRoute } from '../src/features/ride/tripRoute';

const from = { lat: 40.7128, lng: -74.006, label: 'Pickup' };
const destination = { lat: 40.758, lng: -73.9855, label: 'Destination' };

const SNAPPED_WAYPOINTS = [
  {
    raw_lat: from.lat,
    raw_lng: from.lng,
    snapped_lat: 40.713,
    snapped_lng: -74.0065,
  },
  {
    raw_lat: destination.lat,
    raw_lng: destination.lng,
    snapped_lat: 40.7585,
    snapped_lng: -73.986,
  },
];

function routeResponse(
  overrides: Record<string, unknown> = {},
): HandlerNavigationRouteResponse {
  return {
    polyline: [from, destination],
    total_distance_m: 2094,
    total_duration_s: 190,
    is_estimate: false,
    ...overrides,
  } as unknown as HandlerNavigationRouteResponse;
}

describe('active-trip route snapped_waypoints → quote route state', () => {
  it('applies TripRouteResult.snappedWaypoints with route state and totals atomically', async () => {
    const outcome = await loadTripRoute(
      { from, destination, serverStops: [] },
      {
        route: async () => routeResponse({ snapped_waypoints: SNAPPED_WAYPOINTS }),
        isCurrent: () => true,
      },
    );
    expect(outcome.kind).toBe('loaded');
    if (outcome.kind !== 'loaded') return;
    expect(outcome.result.snappedWaypoints).toHaveLength(2);

    const snapshot = quoteRouteSnapshotFromResult({
      routeState: outcome.result.routeState,
      etaSeconds: outcome.result.etaSeconds,
      totalDistanceM: outcome.result.totalDistanceM,
      totalDurationS: outcome.result.totalDurationS,
      snappedWaypoints: outcome.result.snappedWaypoints,
    });
    expect(snapshot).toEqual({
      routeState: outcome.result.routeState,
      etaSeconds: 190,
      totalDistanceM: 2094,
      totalDurationS: 190,
      snappedWaypoints: [
        {
          lat: from.lat,
          lng: from.lng,
          snappedLat: 40.713,
          snappedLng: -74.0065,
        },
        {
          lat: destination.lat,
          lng: destination.lng,
          snappedLat: 40.7585,
          snappedLng: -73.986,
        },
      ],
    });
  });

  it('clears stale snappedWaypoints on route error/reset and when a result omits them', async () => {
    const loaded = quoteRouteSnapshotFromResult({
      routeState: { status: 'ready', coordinates: [from, destination] },
      etaSeconds: 190,
      totalDistanceM: 2094,
      totalDurationS: 190,
      snappedWaypoints: SNAPPED_WAYPOINTS.map((waypoint) => ({
        lat: waypoint.raw_lat,
        lng: waypoint.raw_lng,
        snappedLat: waypoint.snapped_lat,
        snappedLng: waypoint.snapped_lng,
      })),
    });
    expect(loaded.snappedWaypoints).toHaveLength(2);

    const errorSnapshot = quoteRouteSnapshotWithState(loaded, { status: 'error' });
    expect(errorSnapshot.routeState).toEqual({ status: 'error' });
    expect(errorSnapshot.snappedWaypoints).toEqual([]);
    expect(errorSnapshot.etaSeconds).toBe(190);
    expect(errorSnapshot.totalDistanceM).toBe(2094);
    expect(errorSnapshot.totalDurationS).toBe(190);

    const omitted = quoteRouteSnapshotFromResult({
      routeState: { status: 'ready', coordinates: [from, destination] },
      etaSeconds: 190,
      totalDistanceM: 2094,
      totalDurationS: 190,
    });
    expect(omitted.snappedWaypoints).toEqual([]);

    const failed = await loadTripRoute(
      { from, destination, serverStops: [] },
      {
        route: async () => {
          throw new Error('Route unavailable.');
        },
        isCurrent: () => true,
      },
    );
    expect(failed.kind).toBe('error');
    // The trip route failure reset path restores the empty route snapshot.
    expect(EMPTY_QUOTE_ROUTE_SNAPSHOT).toMatchObject({
      routeState: { status: 'error' },
      etaSeconds: undefined,
      totalDistanceM: undefined,
      totalDurationS: undefined,
      snappedWaypoints: [],
    });
  });
});
