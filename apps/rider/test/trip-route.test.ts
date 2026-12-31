import { describe, expect, it, vi } from 'vitest';
import type { HandlerNavigationRouteResponse, ModelRideStop } from '@ride-hailing/api-client';
import {
  TRIP_ROUTE_ERROR_MESSAGE,
  requestTripWaypointRoute,
  tripRouteStopsFromServer,
} from '../src/features/ride/tripRoute';

function serverStop(
  sequence: number,
  kind: string,
  lat: number,
  lng: number,
  address?: string,
): ModelRideStop {
  return {
    sequence,
    kind,
    lat,
    lng,
    ...(address !== undefined ? { address } : {}),
  };
}

const from = { lat: 40.7128, lng: -74.006, label: 'Pickup' };
const destination = { lat: 40.758, lng: -73.9855, label: 'Destination' };
type TripPoint = { lat: number; lng: number; label?: string };

function routeMock(overrides: Partial<HandlerNavigationRouteResponse> = {}) {
  return vi.fn(async (...args: [TripPoint, TripPoint, readonly TripPoint[]]) => {
    void args;
    return routeResponse(overrides);
  });
}
const serverStops = [
  serverStop(1, 'stop', 40.73, -73.99, '  Transit Center  '),
  serverStop(2, 'stop', 40.74, -73.98, 'Museum'),
  serverStop(3, 'destination', 40.758, -73.9855, 'Destination'),
];

function routeResponse(
  overrides: Partial<HandlerNavigationRouteResponse> = {},
): HandlerNavigationRouteResponse {
  return {
    polyline: [from, { lat: 40.73, lng: -73.99 }, destination],
    total_distance_m: 1200,
    total_duration_s: 240,
    is_estimate: false,
    snapped_waypoints: [],
    ...overrides,
  };
}

describe('trip waypoint route', () => {
  it('filters intermediate pending stops by kind/status in sequence order', () => {
    expect(tripRouteStopsFromServer([
      serverStop(9, 'destination', 40.758, -73.9855, 'Destination'),
      serverStop(2, 'stop', 40.74, -73.98, 'Museum'),
      serverStop(1, 'stop', 40.73, -73.99, '  Transit Center  '),
    ])).toEqual([
      { lat: 40.73, lng: -73.99, label: 'Transit Center' },
      { lat: 40.74, lng: -73.98, label: 'Museum' },
    ]);
    expect(tripRouteStopsFromServer([
      serverStop(1, 'stop', 40.73, -73.99),
      { id: 'bad' },
      { sequence: 2, kind: 'stop', lat: Number.NaN, lng: -73 },
    ])).toEqual([{ lat: 40.73, lng: -73.99 }]);
    expect(tripRouteStopsFromServer(undefined)).toEqual([]);
  });

  it('excludes passed stops from on-trip route waypoints', () => {
    expect(tripRouteStopsFromServer([
      {
        ...serverStop(1, 'stop', 40.73, -73.99, 'Passed Stop'),
        status: 'passed',
        passed_at: '2026-12-29T10:00:00Z',
      },
      {
        ...serverStop(2, 'stop', 40.74, -73.98, 'Pending Stop'),
        status: 'pending',
        passed_at: null,
      },
      serverStop(3, 'destination', 40.758, -73.9855, 'Destination'),
    ])).toEqual([{ lat: 40.74, lng: -73.98, label: 'Pending Stop' }]);
  });

  it('destination change issues one waypoint route without the destination sentinel', async () => {
    const route = routeMock();
    const result = await requestTripWaypointRoute(
      { from, destination, serverStops },
      { route, isCurrent: () => true },
    );
    expect(route).toHaveBeenCalledTimes(1);
    expect(route).toHaveBeenCalledWith(from, destination, [
      { lat: 40.73, lng: -73.99, label: 'Transit Center' },
      { lat: 40.74, lng: -73.98, label: 'Museum' },
    ]);
    expect(result).toMatchObject({
      routeState: { status: 'ready' },
      etaSeconds: 240,
    });
  });

  it('route requests with server stops omit stops already marked passed', async () => {
    const route = routeMock();
    await requestTripWaypointRoute(
      {
        from,
        destination,
        serverStops: [
          {
            ...serverStop(1, 'stop', 40.73, -73.99, 'Passed Stop'),
            status: 'passed',
            passed_at: '2026-12-29T10:00:00Z',
          },
          {
            ...serverStop(2, 'stop', 40.74, -73.98, 'Museum'),
            status: 'pending',
            passed_at: null,
          },
          serverStop(3, 'destination', 40.758, -73.9855, 'Destination'),
        ],
      },
      { route, isCurrent: () => true },
    );
    expect(route).toHaveBeenCalledTimes(1);
    expect(route).toHaveBeenCalledWith(from, destination, [
      { lat: 40.74, lng: -73.98, label: 'Museum' },
    ]);
  });

  it('destination conflict reconciliation uses the refreshed server stops', async () => {
    const route = routeMock({ is_estimate: true });
    const conflictedStops = [
      serverStop(1, 'stop', 40.735, -73.995, 'Updated Stop'),
      serverStop(2, 'destination', 40.759, -73.986, 'New Destination'),
    ];
    const result = await requestTripWaypointRoute(
      { from, destination: { lat: 40.759, lng: -73.986 }, serverStops: conflictedStops },
      { route, isCurrent: () => true },
    );
    expect(route).toHaveBeenCalledTimes(1);
    expect(route.mock.calls[0]?.[2]).toEqual([
      { lat: 40.735, lng: -73.995, label: 'Updated Stop' },
    ]);
    expect(result?.routeState.status).toBe('estimate');
  });

  it('route retry reuses the same server stops and excludes the destination sentinel', async () => {
    const route = routeMock({ total_duration_s: 300 });
    const result = await requestTripWaypointRoute(
      { from, destination, serverStops },
      { route, isCurrent: () => true },
    );
    expect(route).toHaveBeenCalledTimes(1);
    expect(route.mock.calls[0]?.[2]).toHaveLength(2);
    expect(result?.etaSeconds).toBeUndefined();
  });

  it('rejects malformed 200 route payloads as an error', async () => {
    await expect(requestTripWaypointRoute(
      { from, destination, serverStops },
      {
        route: async () => routeResponse({ polyline: [{ lat: 40.7128, lng: -74.006 }] }),
        isCurrent: () => true,
      },
    )).rejects.toThrow(TRIP_ROUTE_ERROR_MESSAGE);
  });

  it('returns stale route results as undefined and suppresses late failures', async () => {
    let current = true;
    const staleResult = await requestTripWaypointRoute(
      { from, destination, serverStops },
      {
        route: async () => {
          current = false;
          return routeResponse();
        },
        isCurrent: () => current,
      },
    );
    expect(staleResult).toBeUndefined();

    let failingCurrent = true;
    const staleFailure = await requestTripWaypointRoute(
      { from, destination, serverStops },
      {
        route: async () => {
          failingCurrent = false;
          throw new Error('late route failure');
        },
        isCurrent: () => failingCurrent,
      },
    );
    expect(staleFailure).toBeUndefined();
  });

  it('propagates current route failures', async () => {
    await expect(requestTripWaypointRoute(
      { from, destination, serverStops },
      {
        route: async () => {
          throw new Error('Route unavailable.');
        },
        isCurrent: () => true,
      },
    )).rejects.toThrow('Route unavailable.');
  });

  it('retains parsed route snapped_waypoints alongside route state and clears them on error/stale', async () => {
    const snappedWaypoints = [
      {
        raw_lat: from.lat,
        raw_lng: from.lng,
        snapped_lat: 40.7129,
        snapped_lng: -74.0061,
      },
      {
        raw_lat: 40.73,
        raw_lng: -73.99,
        snapped_lat: 40.7301,
        snapped_lng: -73.9901,
      },
      {
        raw_lat: destination.lat,
        raw_lng: destination.lng,
        snapped_lat: 40.7581,
        snapped_lng: -73.9856,
      },
    ];
    const result = await requestTripWaypointRoute(
      { from, destination, serverStops },
      {
        route: async () => routeResponse({
          snapped_waypoints: snappedWaypoints,
        } as unknown as Partial<HandlerNavigationRouteResponse>),
        isCurrent: () => true,
      },
    );
    expect(result?.routeState.status).toBe('ready');
    expect(result?.snappedWaypoints).toEqual([
      {
        lat: from.lat,
        lng: from.lng,
        snappedLat: 40.7129,
        snappedLng: -74.0061,
      },
      {
        lat: 40.73,
        lng: -73.99,
        snappedLat: 40.7301,
        snappedLng: -73.9901,
      },
      {
        lat: destination.lat,
        lng: destination.lng,
        snappedLat: 40.7581,
        snappedLng: -73.9856,
      },
    ]);

    // Malformed 200 with snaps still rejects as error (no carried waypoints).
    await expect(requestTripWaypointRoute(
      { from, destination, serverStops },
      {
        route: async () => routeResponse({
          polyline: [{ lat: from.lat, lng: from.lng }],
          snapped_waypoints: snappedWaypoints,
        } as unknown as Partial<HandlerNavigationRouteResponse>),
        isCurrent: () => true,
      },
    )).rejects.toThrow(TRIP_ROUTE_ERROR_MESSAGE);

    // A stale response with snaps resolves undefined so callers clear/totals
    // together and never retain stale snapped waypoints.
    let current = true;
    const stale = await requestTripWaypointRoute(
      { from, destination, serverStops },
      {
        route: async () => {
          current = false;
          return routeResponse({
            snapped_waypoints: snappedWaypoints,
          } as unknown as Partial<HandlerNavigationRouteResponse>);
        },
        isCurrent: () => current,
      },
    );
    expect(stale).toBeUndefined();
  });
});
