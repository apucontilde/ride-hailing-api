import { describe, expect, it, vi } from 'vitest';
import type { CallArgs, OperationDescriptor } from '@ride-hailing/api-client';
import { estimateBreakdownRows } from '../src/features/ride/estimateBreakdown';
import {
  addStop,
  canAddStop,
  itineraryStopKeys,
  moveStop,
  removeStop,
  RIDE_MAX_STOPS,
  stopsForApi,
} from '../src/features/ride/itinerary';
import { geocodePlaceLabel, normalizeGeocodePlace } from '../src/features/ride/places';
import { formatDistanceMeters, formatDurationSeconds, routeSummaryText } from '../src/features/ride/routeSummary';
import { normalizeNearbyDriverCount } from '../src/features/home/nearbyDrivers';
import { placeSearchCopy } from '../src/features/search/copy';
import { RiderApi } from '../src/services/api';

vi.mock('react-native', () => ({
  Platform: { OS: 'web' },
  View: () => null,
  Text: () => null,
  Pressable: () => null,
  TextInput: () => null,
  ScrollView: () => null,
  SafeAreaView: () => null,
}));

vi.mock('react-native-svg', async () => {
  const React = await import('react');
  const Svg = ({ children }: { children?: import('react').ReactNode }) =>
    React.createElement('svg', null, children);
  const shape = (name: string) => (props: Record<string, unknown>) =>
    React.createElement(name, props);
  return {
    default: Svg,
    Circle: shape('circle'),
    Line: shape('line'),
    Path: shape('path'),
    Polygon: shape('polygon'),
    Polyline: shape('polyline'),
    Rect: shape('rect'),
  };
});

describe('nearby driver normalization', () => {
  it('counts a valid array and preserves zero', () => {
    expect(normalizeNearbyDriverCount([])).toBe(0);
    expect(normalizeNearbyDriverCount([{ driver_id: 'd1' }, { driver_id: 'd2' }])).toBe(2);
    expect(normalizeNearbyDriverCount([null, 7, { driver_id: 'd1' }])).toBe(1);
  });

  it('treats missing or malformed payloads as unknown, never zero', () => {
    expect(normalizeNearbyDriverCount(undefined)).toBeUndefined();
    expect(normalizeNearbyDriverCount(null)).toBeUndefined();
    expect(normalizeNearbyDriverCount({ drivers: [] })).toBeUndefined();
    expect(normalizeNearbyDriverCount('2')).toBeUndefined();
  });
});

describe('itinerary stops', () => {
  const stop = (lat: number, label?: string) => ({ lat, lng: -84, label });

  it('adds in order and caps at RIDE_MAX_STOPS', () => {
    let stops: readonly ReturnType<typeof stop>[] = [];
    for (let index = 0; index < RIDE_MAX_STOPS; index += 1) {
      stops = addStop(stops, stop(index + 1));
    }
    expect(stops).toHaveLength(RIDE_MAX_STOPS);
    expect(canAddStop(stops)).toBe(false);
    expect(addStop(stops, stop(99))).toBe(stops);
  });

  it('removes and moves rows up/down without mutating input', () => {
    const original = [stop(1), stop(2), stop(3)];
    expect(removeStop(original, 1).map((item) => item.lat)).toEqual([1, 3]);
    expect(removeStop(original, 9)).toBe(original);
    expect(moveStop(original, 0, 'down').map((item) => item.lat)).toEqual([2, 1, 3]);
    expect(moveStop(original, 2, 'up').map((item) => item.lat)).toEqual([1, 3, 2]);
    expect(moveStop(original, 1, 'up').map((item) => item.lat)).toEqual([2, 1, 3]);
    expect(moveStop(original, 1, 'down').map((item) => item.lat)).toEqual([1, 3, 2]);
    expect(original.map((item) => item.lat)).toEqual([1, 2, 3]);
    // Boundary/out-of-range moves are no-ops returning the same array.
    expect(moveStop(original, 0, 'up')).toBe(original);
    expect(moveStop(original, 2, 'down')).toBe(original);
    expect(moveStop(original, -1, 'down')).toBe(original);
    expect(moveStop(original, 3, 'up')).toBe(original);
    expect(moveStop([stop(1)], 0, 'up')).toEqual([stop(1)]);
    expect(moveStop([stop(1)], 0, 'down')).toHaveLength(1);
  });

  it('derives stable stop row keys across moves and duplicate occurrences', () => {
    const first = { lat: 1, lng: -84, label: 'A' };
    const second = { lat: 2, lng: -84, label: 'B' };
    const third = { lat: 3, lng: -84 };
    const stops = [first, second, third];
    const keys = itineraryStopKeys(stops);
    expect(new Set(keys).size).toBe(3);
    const moved = moveStop(stops, 1, 'up');
    const movedKeys = itineraryStopKeys(moved);
    expect(movedKeys).toEqual([keys[1], keys[0], keys[2]]);
    expect(itineraryStopKeys([first, first, first])).toEqual([
      '1,-84,A',
      '1,-84,A#1',
      '1,-84,A#2',
    ]);
  });

  it('maps stops to the shared API payload shape', () => {
    expect(stopsForApi([stop(1, '  First  '), stop(2), { lat: 3, lng: 4, label: '' }])).toEqual([
      { lat: 1, lng: -84, address: 'First' },
      { lat: 2, lng: -84 },
      { lat: 3, lng: 4 },
    ]);
  });

  it('sends the identical ordered stops from price, requestRide and waypointRoute', async () => {
    class RecordingApi extends RiderApi {
      readonly calls: Array<{ id: string; args: CallArgs }> = [];
      override async call<T>(operation: OperationDescriptor<T>, args: CallArgs = {}): Promise<T> {
        this.calls.push({ id: operation.id, args });
        return { estimates: [] } as unknown as T;
      }
    }
    const api = new RecordingApi();
    const pickup = { lat: 1, lng: 2 };
    const dropoff = { lat: 9, lng: 10 };
    const stops = [stop(3, 'A'), stop(4, 'B')];
    await api.price(pickup, dropoff, stops);
    await api.requestRide({ pickup, dropoff, stops, paymentMethodType: 'cash' }, 'key-1');
    await api.waypointRoute(pickup, dropoff, stops);
    expect(api.calls.map((call) => call.id)).toEqual([
      'postEstimatesPrice',
      'postRides',
      'postNavigationRoute',
    ]);
    const priceBody = api.calls[0]?.args.body as Record<string, unknown>;
    const rideBody = api.calls[1]?.args.body as Record<string, unknown>;
    const routeBody = api.calls[2]?.args.body as Record<string, unknown>;
    expect(priceBody.stops).toEqual(rideBody.stops);
    expect(routeBody.stops).toEqual(priceBody.stops);
    expect(routeBody).toEqual({
      pickup_lat: 1,
      pickup_lng: 2,
      dropoff_lat: 9,
      dropoff_lng: 10,
      stops: [
        { lat: 3, lng: -84, address: 'A' },
        { lat: 4, lng: -84, address: 'B' },
      ],
    });
    expect(api.calls[2]?.args.query).toBeUndefined();
    expect(api.calls[1]?.args.headers).toEqual({ 'Idempotency-Key': 'key-1' });
  });
});

describe('geocode normalization', () => {
  it('uses the returned place name/address and keeps null place empty', () => {
    expect(normalizeGeocodePlace(null)).toBeUndefined();
    expect(normalizeGeocodePlace({})).toBeUndefined();
    const place = normalizeGeocodePlace({
      id: 'place-1',
      name: 'E2E Destination Plaza',
      address: '1 E2E Way',
      lat: 40.758,
      lng: -73.9855,
    });
    expect(place).toMatchObject({ name: 'E2E Destination Plaza', address: '1 E2E Way' });
    expect(geocodePlaceLabel(place)).toBe('1 E2E Way');
    expect(geocodePlaceLabel(normalizeGeocodePlace({ name: 'Only name' }))).toBe('Only name');
    expect(geocodePlaceLabel(undefined)).toBeUndefined();
  });
});

describe('route summary honesty', () => {
  it('formats known distance and duration', () => {
    expect(formatDistanceMeters(850)).toBe('850 m');
    expect(formatDistanceMeters(2094)).toBe('2.1 km');
    expect(formatDurationSeconds(190)).toBe('4 min');
    expect(routeSummaryText(2094, 190)).toBe('2.1 km · 4 min');
  });

  it('renders unknown or missing duration as ETA unavailable, never a countdown', () => {
    expect(formatDurationSeconds(300)).toBeUndefined();
    expect(formatDurationSeconds(undefined)).toBeUndefined();
    expect(routeSummaryText(1650, 300)).toBe('1.6 km · ETA unavailable');
    expect(routeSummaryText(undefined, undefined)).toBe('ETA unavailable');
  });
});

describe('selected tier breakdown', () => {
  it('formats API major units with API currency and includes multipliers/uplift', () => {
    const rows = estimateBreakdownRows(
      {
        vehicle_type: 'sedan',
        base_fare: 2.5,
        distance_fare: 3.71,
        time_fare: 0.9,
        surge_multiplier: 1.25,
        demand_multiplier: 1.25,
        supply_multiplier: 1,
        grade_uplift_pct: 0.045,
        total: 7.11,
        currency: 'USD',
      },
      undefined,
    );
    const byLabel = Object.fromEntries(rows.map((row) => [row.label, row.value]));
    expect(byLabel['Base fare']).toBe('$2.50');
    expect(byLabel['Distance fare']).toBe('$3.71');
    expect(byLabel['Time fare']).toBe('$0.90');
    expect(byLabel['Conditions multiplier']).toBe('1.25×');
    expect(byLabel['Demand multiplier']).toBe('1.25×');
    expect(byLabel['Supply multiplier']).toBe('1×');
    expect(byLabel['Grade uplift']).toBe('+4.5%');
    expect(byLabel.Total).toBe('$7.11');
  });

  it('omits grade uplift when it is absent or zero', () => {
    const rows = estimateBreakdownRows(
      { total: 5, base_fare: 1, distance_fare: 2, time_fare: 2, currency: 'EUR', grade_uplift_pct: 0 },
      undefined,
    );
    expect(rows.some((row) => row.label === 'Grade uplift')).toBe(false);
    expect(rows.at(-1)).toEqual({ label: 'Total', value: '€5.00' });
  });
});

describe('stop search copy', () => {
  it('labels stop search distinctly from destination search', () => {
    expect(placeSearchCopy('stop')).toEqual({
      title: 'Add a stop',
      placeholder: 'Search a stop',
    });
  });
});
