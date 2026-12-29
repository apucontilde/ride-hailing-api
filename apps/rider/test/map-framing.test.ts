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
});
