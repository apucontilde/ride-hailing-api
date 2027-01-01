import { describe, expect, it } from 'vitest';
import {
  displayItineraryFramingPoints,
  displayLocatorItineraryPoints,
  firstValidLocation,
  hasLocatorItinerary,
  isValidLocation,
  itineraryFramingPoints,
  locatorBounds,
  locatorCopy,
  locatorItineraryPoints,
  mapCenterPoint,
  mapFraming,
  mapFramingPoints,
  resolveLocatorPress,
  type LocatorFocus,
} from '../src/locator.js';
import {
  displayItineraryFramingPoints as displayFramingFromBarrel,
  displayLocatorItineraryPoints as displayLocatorFromBarrel,
  itineraryFramingPoints as framingFromBarrel,
} from '../src/index.js';

const WITH_TRIP = { hasLocation: true, hasItinerary: true } as const;
const NO_TRIP = { hasLocation: true, hasItinerary: false } as const;
const NO_LOCATION = { hasLocation: false, hasItinerary: true } as const;

describe('shared map locator state machine', () => {
  it('cycles idle -> current -> itinerary -> current when a trip exists', () => {
    let focus: LocatorFocus = 'idle';

    const first = resolveLocatorPress(focus, WITH_TRIP);
    expect(first).toEqual({ focus: 'current', action: 'center-current' });
    focus = first.focus;

    const second = resolveLocatorPress(focus, WITH_TRIP);
    expect(second).toEqual({ focus: 'itinerary', action: 'fit-itinerary' });
    focus = second.focus;

    const third = resolveLocatorPress(focus, WITH_TRIP);
    expect(third).toEqual({ focus: 'current', action: 'center-current' });
    focus = third.focus;

    const fourth = resolveLocatorPress(focus, WITH_TRIP);
    expect(fourth).toEqual({ focus: 'itinerary', action: 'fit-itinerary' });
  });

  it('keeps focusing the current location when there is no itinerary', () => {
    const first = resolveLocatorPress('idle', NO_TRIP);
    expect(first).toEqual({ focus: 'current', action: 'center-current' });
    const second = resolveLocatorPress(first.focus, NO_TRIP);
    expect(second).toEqual({ focus: 'current', action: 'center-current' });
    const third = resolveLocatorPress(second.focus, NO_TRIP);
    expect(third).toEqual({ focus: 'current', action: 'center-current' });
    expect(resolveLocatorPress('itinerary', NO_TRIP)).toEqual({
      focus: 'current',
      action: 'center-current',
    });
  });

  it('never centers on a coordinate without a current-location fix', () => {
    expect(resolveLocatorPress('idle', NO_LOCATION)).toEqual({
      focus: 'idle',
      action: 'unavailable',
    });
    expect(resolveLocatorPress('current', NO_LOCATION)).toEqual({
      focus: 'idle',
      action: 'unavailable',
    });
    expect(resolveLocatorPress('itinerary', NO_LOCATION)).toEqual({
      focus: 'idle',
      action: 'unavailable',
    });
  });

  it('rejects placeholder, non-finite, and out-of-range coordinates', () => {
    expect(isValidLocation({ lat: 9.93, lng: -84.08 })).toBe(true);
    expect(isValidLocation({ lat: 0, lng: 0 })).toBe(false);
    expect(isValidLocation({ lat: Number.NaN, lng: -84.08 })).toBe(false);
    expect(isValidLocation({ lat: 91, lng: 0.1 })).toBe(false);
    expect(isValidLocation({ lat: 9.93, lng: 181 })).toBe(false);
    expect(isValidLocation(undefined)).toBe(false);
    expect(hasLocatorItinerary({ lat: 9.93, lng: -84.08 }, undefined)).toBe(false);
    expect(hasLocatorItinerary({ lat: 9.93, lng: -84.08 }, { lat: 0, lng: 0 })).toBe(false);
    expect(hasLocatorItinerary({ lat: 9.93, lng: -84.08 }, { lat: 9.94, lng: -84.07 })).toBe(true);
  });

  it('picks the first real coordinate for initial camera sync', () => {
    expect(firstValidLocation(undefined, { lat: 0, lng: 0 }, { lat: 9.93, lng: -84.08 }))
      .toEqual({ lat: 9.93, lng: -84.08 });
    expect(firstValidLocation(null, { lat: Number.NaN, lng: -84.08 })).toBeUndefined();
  });

  it('centers a rider-only login map on the rider person marker', () => {
    expect(mapCenterPoint({ rider: { lat: 37.7749, lng: -122.4194 } }))
      .toEqual({ lat: 37.7749, lng: -122.4194 });
    expect(mapCenterPoint({ rider: { lat: 0, lng: 0 } })).toBeUndefined();
    expect(mapCenterPoint({ rider: null, current: { lat: 9.93, lng: -84.08 } }))
      .toEqual({ lat: 9.93, lng: -84.08 });
  });

  it('keeps one shared center priority across web and native maps', () => {
    const rider = { lat: 1, lng: 1 };
    const driver = { lat: 2, lng: 2 };
    const pickup = { lat: 3, lng: 3 };
    const dropoff = { lat: 4, lng: 4 };
    const current = { lat: 5, lng: 5 };
    expect(mapCenterPoint({ rider, driver, pickup, dropoff, current })).toEqual(rider);
    expect(mapCenterPoint({ rider: null, driver, pickup, dropoff, current })).toEqual(driver);
    expect(mapCenterPoint({ rider: { lat: 0, lng: 0 }, driver: null, pickup, dropoff, current }))
      .toEqual(pickup);
    expect(mapCenterPoint({ driver: null, pickup: null, dropoff, current })).toEqual(dropoff);
    expect(mapCenterPoint({ driver: null, pickup: { lat: 0, lng: 0 }, dropoff: null, current }))
      .toEqual(current);
    expect(mapCenterPoint({})).toBeUndefined();
  });

  it('keeps pickup/dropoff framing priority and falls back to rider marker then current fix', () => {
    const rider = { lat: 1, lng: 1 };
    const pickup = { lat: 3, lng: 3 };
    const dropoff = { lat: 4, lng: 4 };
    const current = { lat: 5, lng: 5 };
    expect(mapFramingPoints({ pickup, dropoff, current, rider })).toEqual([pickup, dropoff]);
    expect(mapFramingPoints({ pickup, current, rider })).toEqual([pickup]);
    expect(mapFramingPoints({ rider })).toEqual([rider]);
    expect(mapFramingPoints({ current })).toEqual([current]);
    expect(mapFramingPoints({ current, rider })).toEqual([rider]);
    expect(mapFramingPoints({ rider: { lat: 0, lng: 0 }, current })).toEqual([current]);
    expect(mapFramingPoints({ rider: { lat: 0, lng: 0 } })).toEqual([]);
    expect(mapFramingPoints({})).toEqual([]);
  });

  it('centers a single point explicitly instead of fitting it to max zoom', () => {
    expect(mapFraming([])).toBeNull();
    expect(mapFraming([{ lat: 0, lng: 0 }])).toBeNull();
    expect(mapFraming([{ lat: 9.93, lng: -84.08 }])).toEqual({
      kind: 'center',
      center: { lat: 9.93, lng: -84.08 },
    });
    expect(mapFraming([
      { lat: 9.93, lng: -84.08 },
      { lat: 9.94, lng: -84.07 },
    ])).toEqual({
      kind: 'bounds',
      bounds: { west: -84.08, south: 9.93, east: -84.07, north: 9.94 },
    });
  });
});

describe('shared map locator copy and itinerary bounds', () => {
  it('follows the next action and exposes a clear unavailable state', () => {
    expect(locatorCopy('idle', WITH_TRIP, { locationStatus: 'ready' }).label)
      .toBe('Center on current location');
    expect(locatorCopy('current', WITH_TRIP, { locationStatus: 'ready' })).toMatchObject({
      label: 'Show whole trip',
      icon: 'route',
      selected: true,
    });
    expect(locatorCopy('itinerary', WITH_TRIP, { locationStatus: 'ready' })).toMatchObject({
      label: 'Center on current location',
      icon: 'map-pin',
      selected: true,
    });
    expect(locatorCopy('current', NO_TRIP, { locationStatus: 'ready' }).label)
      .toBe('Center on current location');
    expect(locatorCopy('idle', NO_LOCATION, { locationStatus: 'denied' })).toMatchObject({
      label: 'Location permission denied',
      icon: 'alert-circle',
      unavailable: true,
      selected: false,
    });
    expect(locatorCopy('idle', NO_LOCATION, { locationStatus: 'error' }).label)
      .toBe('Location unavailable');
    expect(locatorCopy('idle', NO_LOCATION, { locationStatus: 'loading', pending: true })).toMatchObject({
      label: 'Locating current location…',
      icon: 'refresh',
      busy: true,
      selected: false,
    });
    expect(locatorCopy('bogus' as LocatorFocus, NO_LOCATION, { locationStatus: 'idle' })).toMatchObject({
      label: 'Location unavailable',
      unavailable: true,
    });
  });

  it('orders pickup, stops, dropoff, route bounds, driver, and rider', () => {
    const points = locatorItineraryPoints({
      pickup: { lat: 1, lng: 1 },
      stops: [
        { lat: 2, lng: 2 },
        { lat: 0, lng: 0 },
        { lat: 3, lng: 3 },
      ],
      dropoff: { lat: 4, lng: 4 },
      route: [{ lat: 1.5, lng: 1.5 }],
      driver: { lat: 5, lng: 5 },
      rider: { lat: 6, lng: 6 },
    });
    expect(points).toEqual([
      { lat: 1, lng: 1 },
      { lat: 2, lng: 2 },
      { lat: 3, lng: 3 },
      { lat: 4, lng: 4 },
      { lat: 1.5, lng: 1.5 },
      { lat: 5, lng: 5 },
      { lat: 6, lng: 6 },
    ]);
    expect(locatorBounds(points)).toEqual({ west: 1, south: 1, east: 6, north: 6 });
    expect(locatorBounds([{ lat: 0, lng: 0 }])).toBeNull();
    expect(locatorBounds([])).toBeNull();
  });

  it('frames valid stops outside pickup/dropoff bounds and route geometry, deduping', () => {
    expect(framingFromBarrel).toBe(itineraryFramingPoints);
    const points = itineraryFramingPoints({
      pickup: { lat: 9.93, lng: -84.08 },
      stops: [
        { lat: 9.93, lng: -84.08 },
        { lat: 10.5, lng: -85.2 },
        { lat: 0, lng: 0 },
        { lat: Number.NaN, lng: -84.1 },
        null,
        { lat: 9.94, lng: -84.07 },
      ],
      dropoff: { lat: 9.94, lng: -84.07 },
      route: [
        { lat: 9.93, lng: -84.08 },
        { lat: 10.6, lng: -85.3 },
        { lat: 9.94, lng: -84.07 },
      ],
    });
    expect(points).toEqual([
      { lat: 9.93, lng: -84.08 },
      { lat: 10.5, lng: -85.2 },
      { lat: 9.94, lng: -84.07 },
      { lat: 10.6, lng: -85.3 },
    ]);
    expect(locatorBounds(points)).toEqual({
      west: -85.3,
      south: 9.93,
      east: -84.07,
      north: 10.6,
    });
    expect(mapFraming(points)).toEqual({
      kind: 'bounds',
      bounds: { west: -85.3, south: 9.93, east: -84.07, north: 10.6 },
    });
    expect(itineraryFramingPoints({})).toEqual([]);
    expect(itineraryFramingPoints({
      pickup: { lat: 0, lng: 0 },
      stops: [{ lat: 91, lng: 1 }],
      route: [{ lat: Number.NaN, lng: 1 }],
    })).toEqual([]);
  });

  it('frames every bend of a dense curved route plus pending stops outside endpoint bounds', () => {
    const pickup = { lat: 40.7128, lng: -74.006 };
    const stops = [
      { lat: 40.73, lng: -73.99 },
      { lat: 40.9, lng: -73.8 },
    ];
    const dropoff = { lat: 40.758, lng: -73.9855 };
    // Dense curved road geometry with hairpin bends outside the endpoint/stop box.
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
    const curvedRoute = [
      pickup,
      ...routeBends.slice(0, 4),
      stops[0]!,
      ...routeBends.slice(4),
      dropoff,
    ];
    // Endpoint duplicates are collapsed; every unique curve bend stays in order.
    expect(itineraryFramingPoints({
      pickup,
      stops,
      dropoff,
      route: curvedRoute,
    })).toEqual([
      pickup,
      ...stops,
      dropoff,
      ...routeBends,
    ]);
    expect(locatorBounds(itineraryFramingPoints({
      pickup,
      stops,
      dropoff,
      route: curvedRoute,
    }))).toEqual({
      west: -74.05,
      south: 40.695,
      east: -73.8,
      north: 40.9,
    });
    expect(mapFraming(itineraryFramingPoints({
      pickup,
      stops,
      dropoff,
      route: curvedRoute,
    }))).toEqual({
      kind: 'bounds',
      bounds: { west: -74.05, south: 40.695, east: -73.8, north: 40.9 },
    });

    const snappedPickup = { ...pickup, snappedLat: 40.713, snappedLng: -74.0065 };
    const snappedDropoff = { ...dropoff, snappedLat: 40.7585, snappedLng: -73.986 };
    const snappedCurvedRoute = [
      { lat: 40.713, lng: -74.0065 },
      ...routeBends.slice(0, 4),
      stops[0]!,
      ...routeBends.slice(4),
      { lat: 40.7585, lng: -73.986 },
    ];
    expect(displayItineraryFramingPoints({
      pickup: snappedPickup,
      stops,
      dropoff: snappedDropoff,
      route: snappedCurvedRoute,
    })).toEqual([
      { lat: 40.713, lng: -74.0065 },
      ...stops,
      { lat: 40.7585, lng: -73.986 },
      ...routeBends,
    ]);
    const points = displayLocatorItineraryPoints({
      pickup: snappedPickup,
      stops,
      dropoff: snappedDropoff,
      route: snappedCurvedRoute,
      driver: { lat: 40.7, lng: -74.02 },
      rider: { lat: 40.715, lng: -74.01 },
    });
    expect(points).toEqual([
      { lat: 40.713, lng: -74.0065 },
      ...stops,
      { lat: 40.7585, lng: -73.986 },
      ...snappedCurvedRoute,
      { lat: 40.7, lng: -74.02 },
      { lat: 40.715, lng: -74.01 },
    ]);
  });

  it('resolves snapped framing/locator points and excludes raw off-road coords', () => {
    expect(displayFramingFromBarrel).toBe(displayItineraryFramingPoints);
    expect(displayLocatorFromBarrel).toBe(displayLocatorItineraryPoints);
    const pickup = { lat: 9.93, lng: -84.08, snappedLat: 9.931, snappedLng: -84.081 };
    const stop = { lat: 11.5, lng: -86.5, snappedLat: 10.4, snappedLng: -85.4 };
    const dropoff = { lat: 9.95, lng: -84.05, snappedLat: 9.949, snappedLng: -84.052 };
    const invalidSnapStop = { lat: 9.96, lng: -84.04, snappedLat: 0, snappedLng: 0 };
    const route = [
      { lat: 9.931, lng: -84.081 },
      { lat: 10.6, lng: -85.6 },
      { lat: 9.949, lng: -84.052 },
    ];
    const expected = [
      { lat: 9.931, lng: -84.081 },
      { lat: 10.4, lng: -85.4 },
      { lat: 9.96, lng: -84.04 },
      { lat: 9.949, lng: -84.052 },
      { lat: 10.6, lng: -85.6 },
    ];
    const points = displayItineraryFramingPoints({
      pickup,
      stops: [stop, invalidSnapStop],
      dropoff,
      route,
    });
    expect(points).toEqual(expected);
    // Raw off-road coordinates never enter the framing bounds when snapped exists.
    expect(locatorBounds(points)).toEqual({
      west: -85.6,
      south: 9.931,
      east: -84.04,
      north: 10.6,
    });

    const driver = { lat: 5, lng: 5, snappedLat: 10.9, snappedLng: -85.9 };
    const rider = { lat: 6, lng: 6, snappedLat: 10.8, snappedLng: -85.8 };
    expect(displayLocatorItineraryPoints({
      pickup,
      stops: [stop, invalidSnapStop],
      dropoff,
      route,
      driver,
      rider,
    })).toEqual([
      { lat: 9.931, lng: -84.081 },
      { lat: 10.4, lng: -85.4 },
      { lat: 9.96, lng: -84.04 },
      { lat: 9.949, lng: -84.052 },
      ...route,
      { lat: 5, lng: 5 },
      { lat: 6, lng: 6 },
    ]);

    // A raw-pin estimate route forces raw coordinates for the whole itinerary.
    expect(displayItineraryFramingPoints({
      pickup,
      stops: [stop],
      dropoff,
      forceRaw: true,
    })).toEqual([
      { lat: 9.93, lng: -84.08 },
      { lat: 11.5, lng: -86.5 },
      { lat: 9.95, lng: -84.05 },
    ]);
    expect(displayLocatorItineraryPoints({
      pickup,
      dropoff,
      forceRaw: true,
      rider,
    })).toEqual([
      { lat: 9.93, lng: -84.08 },
      { lat: 9.95, lng: -84.05 },
      { lat: 6, lng: 6 },
    ]);
    expect(displayItineraryFramingPoints({})).toEqual([]);
  });
});
