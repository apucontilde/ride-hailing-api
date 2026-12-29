import { describe, expect, it, vi } from 'vitest';
import type { HandlerNavigationRouteResponse, HandlerEstimatesPriceResponse } from '@ride-hailing/api-client';
import { QUOTE_ROUTE_ERROR_MESSAGE, loadLiveQuote } from '../src/features/home/quoteLoader';

const pickup = { lat: 40.7128, lng: -74.006 };
const dropoff = { lat: 40.758, lng: -73.9855 };
const stops = [
  { lat: 40.73, lng: -73.99, label: 'Transit Center' },
  { lat: 40.74, lng: -73.98, label: 'Museum' },
  { lat: 40.75, lng: -73.97 },
];

function routeResponse(
  overrides: Partial<HandlerNavigationRouteResponse> = {},
): HandlerNavigationRouteResponse {
  return {
    polyline: [pickup, ...stops, dropoff],
    total_distance_m: 2094,
    total_duration_s: 190,
    is_estimate: false,
    ...overrides,
  };
}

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
    const route = vi.fn(async (from: typeof pickup, to: typeof dropoff) => {
      events.push('route');
      expect(from).toEqual(pickup);
      expect(to).toEqual(dropoff);
      return routeResponse();
    });
    const price = vi.fn(async (from: typeof pickup, to: typeof dropoff, list: typeof stops) => {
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
