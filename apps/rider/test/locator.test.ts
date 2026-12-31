import { describe, expect, it } from 'vitest';
import {
  displayItineraryFramingPoints,
  displayLocatorItineraryPoints,
  firstValidLocation,
  hasLocatorItinerary,
  isValidLocation,
  locatorBounds,
  locatorCopy,
  locatorItineraryPoints,
  mapCenterPoint,
  mapFraming,
  mapFramingPoints,
  resolveLocatorPress,
  type LocatorFocus,
} from '@poc/mapkit';

const WITH_TRIP = { hasLocation: true, hasItinerary: true } as const;
const NO_TRIP = { hasLocation: true, hasItinerary: false } as const;
const NO_LOCATION = { hasLocation: false, hasItinerary: true } as const;

describe('map locator state machine', () => {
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
    expect(isValidLocation(undefined)).toBe(false);
    expect(hasLocatorItinerary({ lat: 9.93, lng: -84.08 }, undefined)).toBe(false);
    expect(hasLocatorItinerary({ lat: 9.93, lng: -84.08 }, { lat: 9.94, lng: -84.07 })).toBe(true);
  });

  it('picks the first real coordinate and centers collapsed framing explicitly', () => {
    expect(firstValidLocation(undefined, { lat: 0, lng: 0 }, { lat: 9.93, lng: -84.08 }))
      .toEqual({ lat: 9.93, lng: -84.08 });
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

  it('centers a rider-only login map on the person marker and frames fallback points with it', () => {
    const city = { lat: 37.7749, lng: -122.4194 };
    expect(mapCenterPoint({ rider: city })).toEqual(city);
    expect(mapCenterPoint({ rider: city, pickup: { lat: 1, lng: 1 } })).toEqual(city);
    expect(mapFramingPoints({ rider: city })).toEqual([city]);
    expect(mapFramingPoints({
      pickup: { lat: 9.93, lng: -84.08 },
      dropoff: { lat: 9.94, lng: -84.07 },
      rider: city,
    })).toEqual([
      { lat: 9.93, lng: -84.08 },
      { lat: 9.94, lng: -84.07 },
    ]);
  });
});

describe('map locator copy and itinerary bounds', () => {
  it('follows the next action and exposes a clear unavailable state', () => {
    expect(locatorCopy('idle', WITH_TRIP, { locationStatus: 'ready' }).label)
      .toBe('Center on current location');
    expect(locatorCopy('current', WITH_TRIP, { locationStatus: 'ready' }).label)
      .toBe('Show whole trip');
    expect(locatorCopy('itinerary', WITH_TRIP, { locationStatus: 'ready' }).label)
      .toBe('Center on current location');
    expect(locatorCopy('current', NO_TRIP, { locationStatus: 'ready' }).label)
      .toBe('Center on current location');
    expect(locatorCopy('idle', NO_LOCATION, { locationStatus: 'denied' })).toMatchObject({
      label: 'Location permission denied',
      unavailable: true,
    });
    expect(locatorCopy('idle', NO_LOCATION, { locationStatus: 'error' }).label)
      .toBe('Location unavailable');
    expect(locatorCopy('idle', NO_LOCATION, { locationStatus: 'loading', pending: true })).toMatchObject({
      label: 'Locating current location…',
      busy: true,
    });
  });

  it('orders pickup, stops, dropoff, route bounds, driver, and rider', () => {
    const points = locatorItineraryPoints({
      pickup: { lat: 1, lng: 1 },
      stops: [
        { lat: 2, lng: 2 },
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
    expect(locatorBounds([])).toBeNull();
  });

  it('resolves snapped display locator points while excluding raw off-road coords', () => {
    const pickup = { lat: 9.93, lng: -84.08, snappedLat: 9.931, snappedLng: -84.081 };
    const offRoadStop = { lat: 12, lng: -88, snappedLat: 9.94, snappedLng: -84.07 };
    const dropoff = { lat: 9.95, lng: -84.05, snappedLat: 9.949, snappedLng: -84.052 };
    const routePoint = { lat: 9.945, lng: -84.06 };
    expect(displayLocatorItineraryPoints({
      pickup,
      stops: [offRoadStop],
      dropoff,
      route: [routePoint],
      driver: { lat: 5, lng: 5 },
      rider: { lat: 6, lng: 6 },
    })).toEqual([
      { lat: 9.931, lng: -84.081 },
      { lat: 9.94, lng: -84.07 },
      { lat: 9.949, lng: -84.052 },
      routePoint,
      { lat: 5, lng: 5 },
      { lat: 6, lng: 6 },
    ]);
    expect(displayItineraryFramingPoints({
      pickup,
      stops: [offRoadStop],
      dropoff,
      route: [routePoint],
    })).toEqual([
      { lat: 9.931, lng: -84.081 },
      { lat: 9.94, lng: -84.07 },
      { lat: 9.949, lng: -84.052 },
      routePoint,
    ]);
    // Raw-pin estimates force raw coords for the whole itinerary.
    expect(displayLocatorItineraryPoints({
      pickup,
      stops: [offRoadStop],
      dropoff,
      forceRaw: true,
    })).toEqual([
      { lat: 9.93, lng: -84.08 },
      { lat: 12, lng: -88 },
      { lat: 9.95, lng: -84.05 },
    ]);
  });
});
