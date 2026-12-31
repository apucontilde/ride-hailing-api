import { describe, expect, it, vi } from 'vitest';
import type { HandlerNavigationRouteResponse, HandlerEstimatesPriceResponse } from '@ride-hailing/api-client';
import type { ApiPoint } from '../src/services/api';
import { QUOTE_ROUTE_ERROR_MESSAGE, loadLiveQuote } from '../src/features/home/quoteLoader';
import {
  EMPTY_QUOTE_ROUTE_SNAPSHOT,
  quoteRouteSnapshotFromResult,
  quoteRouteSnapshotWithState,
  quoteSnappedWaypointsForInputs,
} from '../src/features/home/useLiveQuote';
import { parseRouteWaypoints } from '../src/features/ride/displayRouteMarkers';

const pickup = { lat: 40.7128, lng: -74.006 };
const dropoff = { lat: 40.758, lng: -73.9855 };
const stops = [
  { lat: 40.73, lng: -73.99, label: 'Transit Center' },
  { lat: 40.74, lng: -73.98, label: 'Museum' },
  { lat: 40.75, lng: -73.97 },
];

type RouteResponseOverrides = Partial<
  Omit<HandlerNavigationRouteResponse, 'snapped_waypoints'>
> & {
  readonly snapped_waypoints?: unknown;
};

function routeResponse(
  overrides: RouteResponseOverrides = {},
): HandlerNavigationRouteResponse {
  return {
    polyline: [pickup, ...stops, dropoff],
    total_distance_m: 2094,
    total_duration_s: 190,
    is_estimate: false,
    snapped_waypoints: [],
    ...overrides,
  } as unknown as HandlerNavigationRouteResponse;
}

const snappedWaypoints = [
  {
    raw_lat: pickup.lat,
    raw_lng: pickup.lng,
    snapped_lat: 40.713,
    snapped_lng: -74.0065,
  },
  {
    raw_lat: stops[0].lat,
    raw_lng: stops[0].lng,
    snapped_lat: 40.7305,
    snapped_lng: -73.9905,
  },
  {
    raw_lat: dropoff.lat,
    raw_lng: dropoff.lng,
    snapped_lat: 40.7585,
    snapped_lng: -73.986,
  },
];

const priceResponse: HandlerEstimatesPriceResponse = {
  estimates: [
    {
      vehicle_type: 'sedan',
      base_fare: 2.5,
      distance_fare: 3.71,
      time_fare: 0.9,
      total: 7.11,
      currency: 'USD',
    },
  ],
};

describe('live quote loader', () => {
  it('issues one waypoint route request for N ordered stops, then one price call', async () => {
    const events: string[] = [];
    const route = vi.fn(async (
      from: ApiPoint,
      to: ApiPoint,
      list: readonly ApiPoint[],
    ) => {
      events.push('route');
      expect(from).toEqual(pickup);
      expect(to).toEqual(dropoff);
      expect(list).toEqual(stops);
      return routeResponse();
    });
    const price = vi.fn(async (
      from: ApiPoint,
      to: ApiPoint,
      list: readonly ApiPoint[],
    ) => {
      events.push('price');
      expect(from).toEqual(pickup);
      expect(to).toEqual(dropoff);
      expect(list).toEqual(stops);
      return priceResponse;
    });

    const result = await loadLiveQuote(
      { from: pickup, to: dropoff, stops },
      { route, price, isCurrent: () => true },
    );

    expect(route).toHaveBeenCalledTimes(1);
    expect(price).toHaveBeenCalledTimes(1);
    expect(events).toEqual(['route', 'price']);
    expect(route.mock.calls[0]?.[2]).toEqual(stops);
    expect(result).toMatchObject({
      routeState: { status: 'ready' },
      estimates: priceResponse.estimates,
      etaSeconds: 190,
      totalDistanceM: 2094,
      totalDurationS: 190,
      currency: 'USD',
    });
  });

  it('preserves estimate semantics and still prices the same itinerary', async () => {
    const route = vi.fn(async () => routeResponse({ is_estimate: true }));
    const price = vi.fn(async () => priceResponse);
    const result = await loadLiveQuote(
      { from: pickup, to: dropoff, stops },
      { route, price, isCurrent: () => true },
    );
    expect(result?.routeState.status).toBe('estimate');
    expect(price).toHaveBeenCalledTimes(1);
  });

  it('clears the route and never calls price when the route request fails', async () => {
    const route = vi.fn(async () => {
      throw new Error('failed to calculate route');
    });
    const price = vi.fn(async () => priceResponse);
    await expect(loadLiveQuote(
      { from: pickup, to: dropoff, stops },
      { route, price, isCurrent: () => true },
    )).rejects.toThrow('failed to calculate route');
    expect(price).not.toHaveBeenCalled();
  });

  it('rejects a malformed 200 route before requesting price (no partial line)', async () => {
    const malformed: HandlerNavigationRouteResponse = {
      polyline: [{ lat: 40.7128, lng: -74.006 }, { lat: undefined, lng: -73.99 }],
      total_distance_m: 100,
      total_duration_s: 10,
      snapped_waypoints: [],
    };
    const price = vi.fn(async () => priceResponse);
    await expect(loadLiveQuote(
      { from: pickup, to: dropoff, stops },
      { route: async () => malformed, price, isCurrent: () => true },
    )).rejects.toThrow(QUOTE_ROUTE_ERROR_MESSAGE);

    await expect(loadLiveQuote(
      { from: pickup, to: dropoff, stops },
      {
        route: async () => routeResponse({ polyline: [pickup] }),
        price,
        isCurrent: () => true,
      },
    )).rejects.toThrow(QUOTE_ROUTE_ERROR_MESSAGE);
    expect(price).not.toHaveBeenCalled();
  });

  it('stops issuing price after the effect goes stale while the route is in flight', async () => {
    let current = true;
    const price = vi.fn(async () => priceResponse);
    const result = await loadLiveQuote(
      { from: pickup, to: dropoff, stops },
      {
        route: async () => {
          current = false;
          return routeResponse();
        },
        price,
        isCurrent: () => current,
      },
    );
    expect(result).toBeUndefined();
    expect(price).not.toHaveBeenCalled();
  });

  it('discards a stale price result after a newer selection or unmount', async () => {
    let current = true;
    const result = await loadLiveQuote(
      { from: pickup, to: dropoff, stops },
      {
        route: async () => routeResponse(),
        price: async () => {
          current = false;
          return priceResponse;
        },
        isCurrent: () => current,
      },
    );
    expect(result).toBeUndefined();
  });

  it('parses and retains additive route snapped_waypoints without changing raw request inputs', async () => {
    const route = vi.fn(async (
      from: ApiPoint,
      to: ApiPoint,
      list: readonly ApiPoint[],
    ) => {
      expect(from).toEqual(pickup);
      expect(to).toEqual(dropoff);
      expect(list).toEqual(stops);
      return routeResponse({ snapped_waypoints: snappedWaypoints });
    });
    const price = vi.fn(async (
      from: ApiPoint,
      to: ApiPoint,
      list: readonly ApiPoint[],
    ) => {
      expect(from).toEqual(pickup);
      expect(to).toEqual(dropoff);
      expect(list).toEqual(stops);
      return priceResponse;
    });

    const result = await loadLiveQuote(
      { from: pickup, to: dropoff, stops },
      { route, price, isCurrent: () => true },
    );

    expect(route).toHaveBeenCalledTimes(1);
    expect(price).toHaveBeenCalledTimes(1);
    expect(result?.snappedWaypoints).toEqual([
      {
        lat: pickup.lat,
        lng: pickup.lng,
        snappedLat: 40.713,
        snappedLng: -74.0065,
      },
      {
        lat: stops[0].lat,
        lng: stops[0].lng,
        snappedLat: 40.7305,
        snappedLng: -73.9905,
      },
      {
        lat: dropoff.lat,
        lng: dropoff.lng,
        snappedLat: 40.7585,
        snappedLng: -73.986,
      },
    ]);
  });

  it('retains raw-only estimate waypoints and tolerates absent/malformed entries', async () => {
    const price = vi.fn(async () => priceResponse);
    const estimate = await loadLiveQuote(
      { from: pickup, to: dropoff, stops },
      {
        route: async () => routeResponse({
          is_estimate: true,
          snapped_waypoints: [
            { raw_lat: pickup.lat, raw_lng: pickup.lng, snapped_lat: null },
            { raw_lat: dropoff.lat, raw_lng: dropoff.lng, snapped_lat: 0, snapped_lng: 0 },
          ],
        }),
        price,
        isCurrent: () => true,
      },
    );
    expect(estimate?.routeState.status).toBe('estimate');
    expect(estimate?.snappedWaypoints).toEqual([
      { lat: pickup.lat, lng: pickup.lng },
      { lat: dropoff.lat, lng: dropoff.lng },
    ]);

    const absent = await loadLiveQuote(
      { from: pickup, to: dropoff, stops },
      {
        route: async () => routeResponse({ snapped_waypoints: 'not-an-array' }),
        price,
        isCurrent: () => true,
      },
    );
    expect(absent?.snappedWaypoints).toEqual([]);
  });

  it('never leaks waypoints through stale, unmounted, or failed route/price responses', async () => {
    let current = true;
    const staleAfterRoute = await loadLiveQuote(
      { from: pickup, to: dropoff, stops },
      {
        route: async () => {
          current = false;
          return routeResponse({ snapped_waypoints: snappedWaypoints });
        },
        price: vi.fn(async () => priceResponse),
        isCurrent: () => current,
      },
    );
    expect(staleAfterRoute).toBeUndefined();

    current = true;
    const staleAfterPrice = await loadLiveQuote(
      { from: pickup, to: dropoff, stops },
      {
        route: async () => routeResponse({ snapped_waypoints: snappedWaypoints }),
        price: async () => {
          current = false;
          return priceResponse;
        },
        isCurrent: () => current,
      },
    );
    expect(staleAfterPrice).toBeUndefined();

    const price = vi.fn(async () => priceResponse);
    await expect(loadLiveQuote(
      { from: pickup, to: dropoff, stops },
      {
        route: async () => routeResponse({
          polyline: [pickup],
          snapped_waypoints: snappedWaypoints,
        }),
        price,
        isCurrent: () => true,
      },
    )).rejects.toThrow(QUOTE_ROUTE_ERROR_MESSAGE);
    expect(price).not.toHaveBeenCalled();

    await expect(loadLiveQuote(
      { from: pickup, to: dropoff, stops },
      {
        route: async () => routeResponse({ snapped_waypoints: snappedWaypoints }),
        price: async () => {
          throw new Error('price failed');
        },
        isCurrent: () => true,
      },
    )).rejects.toThrow('price failed');
  });

  it('applies and clears snappedWaypoints atomically with route state and totals', () => {
    const snapshot = quoteRouteSnapshotFromResult({
      routeState: { status: 'ready', coordinates: [pickup, dropoff] },
      etaSeconds: 190,
      totalDistanceM: 2094,
      totalDurationS: 190,
      snappedWaypoints: [
        {
          lat: pickup.lat,
          lng: pickup.lng,
          snappedLat: 40.713,
          snappedLng: -74.0065,
        },
      ],
    });
    expect(snapshot).toEqual({
      routeState: { status: 'ready', coordinates: [pickup, dropoff] },
      etaSeconds: 190,
      totalDistanceM: 2094,
      totalDurationS: 190,
      snappedWaypoints: [
        {
          lat: pickup.lat,
          lng: pickup.lng,
          snappedLat: 40.713,
          snappedLng: -74.0065,
        },
      ],
    });

    expect(quoteRouteSnapshotFromResult({
      routeState: { status: 'estimate', coordinates: [pickup, dropoff] },
      etaSeconds: 190,
      totalDistanceM: 2094,
      totalDurationS: 190,
    }).snappedWaypoints).toEqual([]);

    expect(quoteRouteSnapshotWithState(snapshot, { status: 'error' })).toEqual({
      ...EMPTY_QUOTE_ROUTE_SNAPSHOT,
      etaSeconds: 190,
      totalDistanceM: 2094,
      totalDurationS: 190,
    });
    expect(quoteRouteSnapshotWithState(snapshot, {
      status: 'ready',
      coordinates: [pickup, dropoff],
    }).snappedWaypoints).toEqual(snapshot.snappedWaypoints);
    expect(EMPTY_QUOTE_ROUTE_SNAPSHOT).toMatchObject({
      routeState: { status: 'error' },
      etaSeconds: undefined,
      totalDistanceM: undefined,
      totalDurationS: undefined,
      snappedWaypoints: [],
    });
  });

  it('hides a stale same-shaped waypoint snapshot synchronously on a new draft while keeping atomic clearing', () => {
    const oldWaypoints = parseRouteWaypoints({
      snapped_waypoints: [
        {
          raw_lat: pickup.lat,
          raw_lng: pickup.lng,
          snapped_lat: 40.713,
          snapped_lng: -74.0065,
        },
        {
          raw_lat: dropoff.lat,
          raw_lng: dropoff.lng,
          snapped_lat: 40.7585,
          snapped_lng: -73.986,
        },
      ],
    });
    const snapshot = quoteRouteSnapshotFromResult({
      routeState: { status: 'ready', coordinates: [pickup, dropoff] },
      etaSeconds: 190,
      totalDistanceM: 2094,
      totalDurationS: 190,
      snappedWaypoints: oldWaypoints,
    });
    // Same raw itinerary still applies its parsed waypoints.
    expect(quoteSnappedWaypointsForInputs(
      snapshot.snappedWaypoints,
      pickup,
      dropoff,
      [],
      true,
    )).toEqual(oldWaypoints);
    // Same shape, different raw coordinates: stale snapshot is cleared for the
    // very render the new draft appears (before the quote effect reloads).
    const newPickup = { lat: pickup.lat + 0.01, lng: pickup.lng - 0.01 };
    const newDropoff = { lat: dropoff.lat + 0.01, lng: dropoff.lng - 0.01 };
    expect(quoteSnappedWaypointsForInputs(
      snapshot.snappedWaypoints,
      newPickup,
      newDropoff,
      [],
      true,
    )).toEqual([]);
    // Disabled quote retains its snapshot for the active-trip map.
    expect(quoteSnappedWaypointsForInputs(
      snapshot.snappedWaypoints,
      newPickup,
      newDropoff,
      [],
      false,
    )).toEqual(oldWaypoints);
    // Parsed snapped waypoints still clear atomically with route error state.
    expect(quoteRouteSnapshotWithState(snapshot, { status: 'error' }).snappedWaypoints).toEqual([]);
  });

  it('ignores a route failure that arrives after stale cleanup', async () => {
    let current = true;
    const price = vi.fn(async () => priceResponse);
    const result = await loadLiveQuote(
      { from: pickup, to: dropoff, stops },
      {
        route: async () => {
          current = false;
          throw new Error('late failure');
        },
        price,
        isCurrent: () => current,
      },
    );
    expect(result).toBeUndefined();
    expect(price).not.toHaveBeenCalled();
  });
});
