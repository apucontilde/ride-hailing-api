import { describe, expect, it } from 'vitest';
import {
  hasRiderFramingItinerary,
  riderFramingPoints,
  riderItineraryKey,
  riderMapFraming,
} from '../src/features/map/framing';

const pickup = { lat: 40.7128, lng: -74.006, label: 'Pickup' };
const stop = { lat: 40.75, lng: -73.95, label: 'Stop' };
const dropoff = { lat: 40.758, lng: -73.9855, label: 'Destination' };
const routePoint = { lat: 40.77, lng: -73.96 };
const readyRoute = {
  status: 'ready' as const,
  coordinates: [pickup, routePoint, dropoff],
};

describe('rider map framing', () => {
  it('frames pickup, pending stops, dropoff and unique route geometry', () => {
    expect(riderFramingPoints({
      pickup,
      stops: [stop, { ...pickup, label: 'Duplicate pickup' }],
      dropoff,
      route: readyRoute,
    })).toEqual([
      { lat: pickup.lat, lng: pickup.lng },
      { lat: stop.lat, lng: stop.lng },
      { lat: dropoff.lat, lng: dropoff.lng },
      { lat: routePoint.lat, lng: routePoint.lng },
    ]);
    expect(riderMapFraming({
      pickup,
      stops: [stop],
      dropoff,
      route: readyRoute,
    })).toEqual({
      kind: 'bounds',
      bounds: { west: -74.006, south: 40.7128, east: -73.95, north: 40.77 },
    });
  });

  it('excludes route geometry on route errors and falls back to the rider marker', () => {
    expect(riderFramingPoints({
      pickup,
      stops: [stop],
      dropoff,
      route: { status: 'error' },
    })).toEqual([
      { lat: pickup.lat, lng: pickup.lng },
      { lat: stop.lat, lng: stop.lng },
      { lat: dropoff.lat, lng: dropoff.lng },
    ]);
    expect(riderFramingPoints({
      rider: { lat: 37.7749, lng: -122.4194, label: 'You' },
      current: { lat: 37.7, lng: -122.4 },
      route: { status: 'error' },
    })).toEqual([{ lat: 37.7749, lng: -122.4194 }]);
    expect(riderMapFraming({
      rider: { lat: 37.7749, lng: -122.4194, label: 'You' },
      route: { status: 'error' },
    })).toEqual({
      kind: 'center',
      center: { lat: 37.7749, lng: -122.4194 },
    });
  });

  it('builds the auto-fit trigger only from endpoints and pending stops', () => {
    const base = riderItineraryKey({ pickup, stops: [stop], dropoff });
    expect(riderItineraryKey({
      pickup: { ...pickup, label: 'Renamed pickup' },
      stops: [{ ...stop, label: 'Renamed stop' }],
      dropoff: { ...dropoff, label: 'Renamed destination' },
    })).toBe(base);
    expect(riderItineraryKey({ pickup, stops: [], dropoff })).not.toBe(base);
    expect(riderItineraryKey({ pickup, stops: [stop], dropoff: { lat: 40.76, lng: -73.98 } }))
      .not.toBe(base);
    expect(hasRiderFramingItinerary({ pickup, stops: [stop], dropoff })).toBe(true);
    expect(hasRiderFramingItinerary({ stops: [stop] })).toBe(true);
    expect(hasRiderFramingItinerary({})).toBe(false);
  });

  it('resolves snapped display points and excludes raw off-road coords from framing bounds', () => {
    const snappedPickup = { ...pickup, snappedLat: 40.713, snappedLng: -74.0065 };
    const offRoadStop = {
      lat: 42.5,
      lng: -70.5,
      label: 'Far off-road stop',
      snappedLat: 40.75,
      snappedLng: -73.95,
    };
    const snappedDropoff = { ...dropoff, snappedLat: 40.7585, snappedLng: -73.986 };
    const malformedStop = { lat: 40.72, lng: -73.99, snappedLat: 0, snappedLng: 0 };

    expect(riderFramingPoints({
      pickup: snappedPickup,
      stops: [offRoadStop, malformedStop],
      dropoff: snappedDropoff,
      route: readyRoute,
    })).toEqual([
      { lat: 40.713, lng: -74.0065 },
      { lat: 40.75, lng: -73.95 },
      { lat: 40.72, lng: -73.99 },
      { lat: 40.7585, lng: -73.986 },
      // Ready route geometry is included as-is (already server-snapped by the API).
      { lat: pickup.lat, lng: pickup.lng },
      { lat: routePoint.lat, lng: routePoint.lng },
      { lat: dropoff.lat, lng: dropoff.lng },
    ]);
    const framing = riderMapFraming({
      pickup: snappedPickup,
      stops: [offRoadStop],
      dropoff: snappedDropoff,
      route: readyRoute,
    });
    expect(framing).toEqual({
      kind: 'bounds',
      bounds: {
        west: -74.0065,
        south: pickup.lat,
        east: -73.95,
        north: routePoint.lat,
      },
    });
  });

  it('keeps stops outside endpoint bounds included and preserves ready route geometry', () => {
    const outsideStop = { lat: 41.5, lng: -75.5, label: 'Outside' };
    const points = riderFramingPoints({
      pickup,
      stops: [outsideStop],
      dropoff,
      route: readyRoute,
    });
    expect(points).toContainEqual({ lat: outsideStop.lat, lng: outsideStop.lng });
    expect(points).toContainEqual({ lat: routePoint.lat, lng: routePoint.lng });
    expect(riderMapFraming({
      pickup,
      stops: [outsideStop],
      dropoff,
      route: readyRoute,
    })?.kind).toBe('bounds');
    expect(riderMapFraming({
      pickup,
      stops: [outsideStop],
      dropoff,
      route: readyRoute,
    })).toEqual({
      kind: 'bounds',
      bounds: {
        west: -75.5,
        south: pickup.lat,
        east: -73.96,
        north: 41.5,
      },
    });
  });

  it('forces raw coordinates for the whole itinerary on estimate routes', () => {
    const snappedPickup = { ...pickup, snappedLat: 40.713, snappedLng: -74.0065 };
    const snappedStop = {
      ...stop,
      lat: 42.5,
      lng: -70.5,
      snappedLat: 40.75,
      snappedLng: -73.95,
    };
    const snappedDropoff = { ...dropoff, snappedLat: 40.7585, snappedLng: -73.986 };
    const estimateRoute = {
      status: 'estimate' as const,
      coordinates: [pickup, dropoff],
    };
    expect(riderFramingPoints({
      pickup: snappedPickup,
      stops: [snappedStop],
      dropoff: snappedDropoff,
      route: estimateRoute,
    })).toEqual([
      { lat: pickup.lat, lng: pickup.lng },
      { lat: snappedStop.lat, lng: snappedStop.lng },
      { lat: dropoff.lat, lng: dropoff.lng },
    ]);
    expect(riderMapFraming({
      pickup: snappedPickup,
      stops: [snappedStop],
      dropoff: snappedDropoff,
      route: estimateRoute,
    })).toEqual({
      kind: 'bounds',
      bounds: {
        west: -74.006,
        south: pickup.lat,
        east: -70.5,
        north: snappedStop.lat,
      },
    });
  });

  it('keeps valid snapped coords on error routes and excludes raw off-road coords', () => {
    const snappedPickup = {
      ...pickup,
      lat: 42.5,
      lng: -70.5,
      snappedLat: 40.713,
      snappedLng: -74.0065,
    };
    const snappedStop = {
      ...stop,
      lat: 43.5,
      lng: -69.5,
      snappedLat: 40.75,
      snappedLng: -73.95,
    };
    const snappedDropoff = { ...dropoff, snappedLat: 40.7585, snappedLng: -73.986 };
    expect(riderFramingPoints({
      pickup: snappedPickup,
      stops: [snappedStop],
      dropoff: snappedDropoff,
      route: { status: 'error' },
    })).toEqual([
      { lat: 40.713, lng: -74.0065 },
      { lat: 40.75, lng: -73.95 },
      { lat: 40.7585, lng: -73.986 },
    ]);
    expect(riderMapFraming({
      pickup: snappedPickup,
      stops: [snappedStop],
      dropoff: snappedDropoff,
      route: { status: 'error' },
    })).toEqual({
      kind: 'bounds',
      bounds: {
        west: -74.0065,
        south: 40.713,
        east: -73.95,
        north: 40.7585,
      },
    });
  });

  it('frames every bend of a dense curved route plus pending stops', () => {
    const pendingStops = [
      { lat: 40.73, lng: -73.99, label: 'Stop 1' },
      { lat: 40.9, lng: -73.8, label: 'Stop 2' },
    ];
    const routeBends = [
      { lat: 40.701, lng: -74.021 },
      { lat: 40.695, lng: -74.034 },
      { lat: 40.703, lng: -74.048 },
      { lat: 40.718, lng: -74.05 },
      { lat: 40.741, lng: -73.962 },
      { lat: 40.726, lng: -73.938 },
      { lat: 40.738, lng: -73.91 },
      { lat: 40.752, lng: -73.945 },
    ];
    const curvedRoute = {
      status: 'ready' as const,
      coordinates: [
        pickup,
        ...routeBends.slice(0, 4),
        pendingStops[0]!,
        ...routeBends.slice(4),
        dropoff,
      ],
    };
    expect(riderFramingPoints({
      pickup,
      stops: pendingStops,
      dropoff,
      route: curvedRoute,
    })).toEqual([
      { lat: pickup.lat, lng: pickup.lng },
      ...pendingStops.map((stop) => ({ lat: stop.lat, lng: stop.lng })),
      { lat: dropoff.lat, lng: dropoff.lng },
      ...routeBends,
    ]);
    expect(riderMapFraming({
      pickup,
      stops: pendingStops,
      dropoff,
      route: curvedRoute,
    })).toEqual({
      kind: 'bounds',
      bounds: { west: -74.05, south: 40.695, east: -73.8, north: 40.9 },
    });
    // The curved route geometry contributes to framing even without endpoints.
    expect(riderFramingPoints({
      route: { status: 'estimate', coordinates: curvedRoute.coordinates },
    })).toEqual(curvedRoute.coordinates.map(({ lat, lng }) => ({ lat, lng })));
  });

  it('keys the itinerary on resolved display points and refits once on snapped hydration', () => {
    const rawKey = riderItineraryKey({ pickup, stops: [stop], dropoff });
    const readyRouteWithGeometry = {
      status: 'ready' as const,
      coordinates: [pickup, routePoint, dropoff],
    };
    const hydratedPickup = { ...pickup, snappedLat: 40.713, snappedLng: -74.0065 };
    const hydratedStop = { ...stop, snappedLat: 40.7505, snappedLng: -73.9505 };
    const hydratedDropoff = { ...dropoff, snappedLat: 40.7585, snappedLng: -73.986 };
    const hydratedKey = riderItineraryKey({
      pickup: hydratedPickup,
      stops: [hydratedStop],
      dropoff: hydratedDropoff,
      route: readyRouteWithGeometry,
    });
    expect(hydratedKey).not.toBe(rawKey);
    const renamedRouteWithGeometry = {
      status: 'ready' as const,
      coordinates: [hydratedPickup, { lat: 40.99, lng: -73.5 }, hydratedDropoff],
    };
    expect(hydratedKey).toBe(riderItineraryKey({
      pickup: { ...hydratedPickup, label: 'Renamed' },
      stops: [hydratedStop],
      dropoff: hydratedDropoff,
      route: renamedRouteWithGeometry,
    }));
    expect(riderItineraryKey({
      pickup: hydratedPickup,
      stops: [hydratedStop],
      dropoff: hydratedDropoff,
      route: { status: 'error' },
    })).toBe(hydratedKey);
    expect(riderItineraryKey({
      pickup: hydratedPickup,
      stops: [hydratedStop],
      dropoff: hydratedDropoff,
      route: { status: 'estimate' },
    })).toBe(rawKey);
    expect(hasRiderFramingItinerary({
      pickup: hydratedPickup,
      stops: [hydratedStop],
      dropoff: hydratedDropoff,
      route: readyRouteWithGeometry,
    })).toBe(true);
  });
});
