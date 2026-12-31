import { describe, expect, it } from 'vitest';
import type { ModelRide, ModelRideStop } from '@ride-hailing/api-client';
import {
  applyRideUpdatedPlaceInfo,
  applyRiderPlaceInfoToRide,
  applyRiderPlaceInfoToStops,
  applyRiderRidePlaceInfo,
  applyStopProgressToStops,
  mergeRiderStops,
  parseRiderPlaceInfo,
  parseRiderRideEndpointSnaps,
  parseRiderRideEndpoints,
  parseRiderRideUpdatedPlaces,
  parseRiderStops,
  parseSnapPair,
  type RiderRideStop,
} from '../src/features/ride/stops';

const PICKUP = { lat: 9.93, lng: -84.08 };
const DROPOFF = { lat: 9.95, lng: -84.06 };
const PICKUP_SNAPPED = { snappedLat: 9.9301, snappedLng: -84.0801 };
const DROPOFF_SNAPPED = { snappedLat: 9.9501, snappedLng: -84.0601 };
const STOP_1_SNAPPED = { snappedLat: 9.9351, snappedLng: -84.0751 };
const STOP_2_SNAPPED = { snappedLat: 9.9401, snappedLng: -84.0701 };

function makeRide(extra: Record<string, unknown> = {}): ModelRide {
  return {
    id: 'ride-1',
    rider_id: 'rider-1',
    status: 'in_progress',
    version: 4,
    pickup_lat: PICKUP.lat,
    pickup_lng: PICKUP.lng,
    pickup_address: 'Raw Pickup',
    dropoff_lat: DROPOFF.lat,
    dropoff_lng: DROPOFF.lng,
    dropoff_address: 'Raw Dropoff',
    ...extra,
  } as unknown as ModelRide;
}

function wireStop(extra: Record<string, unknown> = {}): ModelRideStop {
  return {
    id: 's1',
    sequence: 1,
    kind: 'stop',
    lat: 9.935,
    lng: -84.075,
    address: 'Raw Stop One',
    status: 'pending',
    passed_at: null,
    ...extra,
  } as unknown as ModelRideStop;
}

function destinationStop(extra: Record<string, unknown> = {}): ModelRideStop {
  return {
    id: 'dest',
    sequence: 3,
    kind: 'destination',
    lat: 9.95,
    lng: -84.06,
    address: 'Raw Dropoff',
    status: 'pending',
    passed_at: null,
    ...extra,
  } as unknown as ModelRideStop;
}

const MALFORMED_SNAP_PAIRS: Array<[unknown, unknown]> = [
  [PICKUP_SNAPPED.snappedLat, null],
  [null, PICKUP_SNAPPED.snappedLng],
  [PICKUP_SNAPPED.snappedLat, undefined],
  ['9.93', -84.08],
  [Number.NaN, -84.08],
  [9.93, Number.POSITIVE_INFINITY],
  [91, -84.08],
  [9.93, 181],
  [0, 0],
  [-0, 0],
];

describe('rider stops snapped fields', () => {
  it('parses flat normalized snaps from stop snapped_lat/lng while preserving metadata', () => {
    const parsed = parseRiderStops([
      wireStop({
        snapped_lat: STOP_1_SNAPPED.snappedLat,
        snapped_lng: STOP_1_SNAPPED.snappedLng,
        status: 'passed',
        passed_at: '2026-12-30T09:00:00Z',
      }),
      destinationStop({
        snapped_lat: DROPOFF_SNAPPED.snappedLat,
        snapped_lng: DROPOFF_SNAPPED.snappedLng,
      }),
    ]);
    expect(parsed).toEqual([
      {
        id: 's1',
        sequence: 1,
        kind: 'stop',
        lat: 9.935,
        lng: -84.075,
        address: 'Raw Stop One',
        status: 'passed',
        passed_at: '2026-12-30T09:00:00Z',
        ...STOP_1_SNAPPED,
      },
      {
        id: 'dest',
        sequence: 3,
        kind: 'destination',
        lat: 9.95,
        lng: -84.06,
        address: 'Raw Dropoff',
        status: 'pending',
        passed_at: null,
        ...DROPOFF_SNAPPED,
      },
    ]);
  });

  it('treats malformed/one-sided/non-finite/out-of-range/(0,0) snaps as absent without dropping rows', () => {
    for (const [lat, lng] of MALFORMED_SNAP_PAIRS) {
      expect(parseSnapPair(lat, lng)).toBeUndefined();
      const parsed = parseRiderStops([
        wireStop({ snapped_lat: lat, snapped_lng: lng }),
        destinationStop(),
      ]);
      expect(parsed).toHaveLength(2);
      expect(parsed[0]).toEqual({
        id: 's1',
        sequence: 1,
        kind: 'stop',
        lat: 9.935,
        lng: -84.075,
        address: 'Raw Stop One',
        status: 'pending',
        passed_at: null,
      });
      expect(parsed[0]).not.toHaveProperty('snappedLat');
      expect(parsed[0]).not.toHaveProperty('snappedLng');
      expect(parsed[1]?.kind).toBe('destination');
    }
  });

  it('still drops malformed raw coordinate rows while malformed snaps keep valid raw rows', () => {
    const parsed = parseRiderStops([
      wireStop({ lat: 0, lng: 0, snapped_lat: STOP_1_SNAPPED.snappedLat, snapped_lng: STOP_1_SNAPPED.snappedLng }),
      wireStop({ id: 's2', lat: 95, lng: -84, sequence: 2 }),
      wireStop({ id: 's3', lat: 9.94, lng: -84.07, sequence: 3, snapped_lat: 0, snapped_lng: 0 }),
    ]);
    expect(parsed).toHaveLength(1);
    expect(parsed[0]).toMatchObject({ id: 's3', lat: 9.94, lng: -84.07 });
    expect(parsed[0]).not.toHaveProperty('snappedLat');
  });

  it('preserves already-normalized snapped fields when incoming stops are re-parsed in merge', () => {
    const normalized: RiderRideStop = {
      id: 's1',
      sequence: 1,
      kind: 'stop',
      lat: 9.935,
      lng: -84.075,
      address: 'Raw Stop One',
      status: 'pending',
      passed_at: null,
      ...STOP_1_SNAPPED,
    };
    expect(parseRiderStops([normalized])).toEqual([normalized]);

    const passed: RiderRideStop = {
      ...normalized,
      status: 'passed',
      passed_at: '2026-12-30T09:30:00Z',
    };
    const merged = mergeRiderStops([passed], [
      wireStop({
        status: 'pending',
        snapped_lat: STOP_2_SNAPPED.snappedLat,
        snapped_lng: STOP_2_SNAPPED.snappedLng,
      }),
    ]);
    expect(merged[0]).toEqual({
      ...normalized,
      ...STOP_2_SNAPPED,
      status: 'passed',
      passed_at: '2026-12-30T09:30:00Z',
    });
  });

  it('preserves snapped fields and metadata through monotonic stop progress and never passes destination', () => {
    const stops = parseRiderStops([
      wireStop({
        snapped_lat: STOP_1_SNAPPED.snappedLat,
        snapped_lng: STOP_1_SNAPPED.snappedLng,
      }),
      destinationStop({
        snapped_lat: DROPOFF_SNAPPED.snappedLat,
        snapped_lng: DROPOFF_SNAPPED.snappedLng,
      }),
    ]);
    const matched = applyStopProgressToStops(stops, {
      rideId: 'ride-1',
      stopId: 's1',
      sequence: 1,
      status: 'passed',
      passedAt: '2026-12-30T10:00:00Z',
    });
    expect(matched[0]).toMatchObject({
      id: 's1',
      sequence: 1,
      kind: 'stop',
      address: 'Raw Stop One',
      status: 'passed',
      passed_at: '2026-12-30T10:00:00Z',
      ...STOP_1_SNAPPED,
    });
    const destinationAttempt = applyStopProgressToStops(matched, {
      rideId: 'ride-1',
      stopId: 'dest',
      sequence: 3,
      status: 'passed',
      passedAt: '2026-12-30T10:01:00Z',
    });
    expect(destinationAttempt).toBe(matched);
    expect(destinationAttempt[1]).toMatchObject({
      kind: 'destination',
      status: 'pending',
      ...DROPOFF_SNAPPED,
    });

    const stalePending = mergeRiderStops(matched, [
      wireStop({
        status: 'pending',
        snapped_lat: STOP_1_SNAPPED.snappedLat,
        snapped_lng: STOP_1_SNAPPED.snappedLng,
      }),
      destinationStop({
        snapped_lat: DROPOFF_SNAPPED.snappedLat,
        snapped_lng: DROPOFF_SNAPPED.snappedLng,
      }),
    ]);
    expect(stalePending[0]).toMatchObject({
      status: 'passed',
      passed_at: '2026-12-30T10:00:00Z',
      ...STOP_1_SNAPPED,
    });
    expect(stalePending[1]).toMatchObject({ kind: 'destination', ...DROPOFF_SNAPPED });
  });

  it('drops stale snaps when an authoritative refresh supplies raw-only stops', () => {
    const current = parseRiderStops([
      wireStop({
        status: 'passed',
        passed_at: '2026-12-30T09:30:00Z',
        snapped_lat: STOP_1_SNAPPED.snappedLat,
        snapped_lng: STOP_1_SNAPPED.snappedLng,
      }),
    ]);
    const refreshed = mergeRiderStops(current, [wireStop({ status: 'pending' })]);
    expect(refreshed[0]).toEqual({
      id: 's1',
      sequence: 1,
      kind: 'stop',
      lat: 9.935,
      lng: -84.075,
      address: 'Raw Stop One',
      status: 'passed',
      passed_at: '2026-12-30T09:30:00Z',
    });
  });
});

describe('rider ride endpoint snaps and WS PlaceInfo parsing/merging', () => {
  it('parses top-level ride endpoints with normalized snaps and raw address metadata', () => {
    const ride = makeRide({
      pickup_snapped_lat: PICKUP_SNAPPED.snappedLat,
      pickup_snapped_lng: PICKUP_SNAPPED.snappedLng,
      dropoff_snapped_lat: DROPOFF_SNAPPED.snappedLat,
      dropoff_snapped_lng: DROPOFF_SNAPPED.snappedLng,
    });
    expect(parseRiderRideEndpointSnaps(ride)).toEqual({
      pickup: PICKUP_SNAPPED,
      dropoff: DROPOFF_SNAPPED,
    });
    expect(parseRiderRideEndpoints({ ride, stops: [] })).toEqual({
      pickup: { ...PICKUP, address: 'Raw Pickup', ...PICKUP_SNAPPED },
      dropoff: { ...DROPOFF, address: 'Raw Dropoff', ...DROPOFF_SNAPPED },
    });

    for (const [lat, lng] of MALFORMED_SNAP_PAIRS) {
      const malformed = makeRide({
        pickup_snapped_lat: lat,
        pickup_snapped_lng: lng,
        dropoff_snapped_lat: null,
        dropoff_snapped_lng: DROPOFF_SNAPPED.snappedLng,
      });
      expect(parseRiderRideEndpointSnaps(malformed)).toEqual({});
      const endpoints = parseRiderRideEndpoints(malformed);
      expect(endpoints.pickup).toEqual({ ...PICKUP, address: 'Raw Pickup' });
      expect(endpoints.dropoff).toEqual({ ...DROPOFF, address: 'Raw Dropoff' });
    }
  });

  it('parses flat and wrapped ride.updated PlaceInfo with additive snapped fields', () => {
    const place = {
      lat: DROPOFF.lat,
      lng: DROPOFF.lng,
      address: 'Changed Destination',
      snapped_lat: DROPOFF_SNAPPED.snappedLat,
      snapped_lng: DROPOFF_SNAPPED.snappedLng,
    };
    expect(parseRiderPlaceInfo(place)).toEqual({
      ...DROPOFF,
      ...DROPOFF_SNAPPED,
      address: 'Changed Destination',
    });
    expect(parseRiderPlaceInfo({
      lat: DROPOFF.lat,
      lng: DROPOFF.lng,
      snapped_lat: 0,
      snapped_lng: 0,
    })).toEqual(DROPOFF);
    expect(parseRiderPlaceInfo({ lat: 'bad', lng: DROPOFF.lng })).toBeUndefined();

    expect(parseRiderRideUpdatedPlaces({
      type: 'ride.updated',
      ride_id: 'ride-1',
      status: 'in_progress',
      dropoff: place,
    })).toEqual({
      dropoff: { ...DROPOFF, ...DROPOFF_SNAPPED, address: 'Changed Destination' },
    });
    expect(parseRiderRideUpdatedPlaces({
      type: 'ride.updated',
      data: { ride_id: 'ride-1', pickup: { lat: PICKUP.lat, lng: PICKUP.lng } },
    })).toEqual({
      pickup: PICKUP,
    });
    expect(parseRiderRideUpdatedPlaces({ type: 'ride.updated', ride_id: 'ride-1' }))
      .toBeUndefined();
  });

  it('replaces pickup/dropoff raw+snapped fields and clears stale snaps on raw fallback', () => {
    const current = makeRide({
      pickup_snapped_lat: PICKUP_SNAPPED.snappedLat,
      pickup_snapped_lng: PICKUP_SNAPPED.snappedLng,
      dropoff_snapped_lat: DROPOFF_SNAPPED.snappedLat,
      dropoff_snapped_lng: DROPOFF_SNAPPED.snappedLng,
    });
    const changed = applyRiderPlaceInfoToRide(current, {
      dropoff: {
        lat: 9.96,
        lng: -84.04,
        address: 'New Destination',
        snappedLat: 9.9601,
        snappedLng: -84.0401,
      },
    });
    expect(changed).toMatchObject({
      id: 'ride-1',
      status: 'in_progress',
      version: 4,
      pickup_lat: PICKUP.lat,
      pickup_lng: PICKUP.lng,
      pickup_snapped_lat: PICKUP_SNAPPED.snappedLat,
      pickup_snapped_lng: PICKUP_SNAPPED.snappedLng,
      dropoff_lat: 9.96,
      dropoff_lng: -84.04,
      dropoff_address: 'New Destination',
      dropoff_snapped_lat: 9.9601,
      dropoff_snapped_lng: -84.0401,
    });
    expect(changed).not.toBe(current);

    const cleared = applyRideUpdatedPlaceInfo(changed, {
      type: 'ride.updated',
      ride_id: 'ride-1',
      dropoff: { lat: 9.97, lng: -84.03 },
    });
    expect(cleared).toMatchObject({
      dropoff_lat: 9.97,
      dropoff_lng: -84.03,
      dropoff_address: 'New Destination',
      pickup_snapped_lat: PICKUP_SNAPPED.snappedLat,
    });
    expect(cleared).not.toHaveProperty('dropoff_snapped_lat');
    expect(cleared).not.toHaveProperty('dropoff_snapped_lng');
  });

  it('ignores wrong-ride frames and manual malformed snap attempts', () => {
    const current = makeRide({
      dropoff_snapped_lat: DROPOFF_SNAPPED.snappedLat,
      dropoff_snapped_lng: DROPOFF_SNAPPED.snappedLng,
    });
    const wrongRide = applyRideUpdatedPlaceInfo(current, {
      type: 'ride.updated',
      ride_id: 'other-ride',
      dropoff: { lat: 9.96, lng: -84.04 },
    });
    expect(wrongRide).toBe(current);
    expect(applyRideUpdatedPlaceInfo(null, { pickup: PICKUP })).toBeNull();

    const invalidManual = applyRiderPlaceInfoToRide(current, {
      dropoff: { ...DROPOFF, snappedLat: 0, snappedLng: 0 },
    });
    expect(invalidManual).not.toHaveProperty('dropoff_snapped_lat');
    expect(invalidManual).not.toHaveProperty('dropoff_snapped_lng');
    expect(invalidManual).toMatchObject({ dropoff_lat: DROPOFF.lat, dropoff_lng: DROPOFF.lng });
  });

  it('mirrors dropoff updates onto the destination sentinel while preserving sentinel metadata', () => {
    const stops = parseRiderStops([
      wireStop({
        snapped_lat: STOP_1_SNAPPED.snappedLat,
        snapped_lng: STOP_1_SNAPPED.snappedLng,
      }),
      destinationStop({
        snapped_lat: DROPOFF_SNAPPED.snappedLat,
        snapped_lng: DROPOFF_SNAPPED.snappedLng,
      }),
    ]);
    const ride = makeRide({
      pickup_snapped_lat: PICKUP_SNAPPED.snappedLat,
      pickup_snapped_lng: PICKUP_SNAPPED.snappedLng,
      dropoff_snapped_lat: DROPOFF_SNAPPED.snappedLat,
      dropoff_snapped_lng: DROPOFF_SNAPPED.snappedLng,
    });
    const merged = applyRiderRidePlaceInfo(
      { ride, stops },
      {
        type: 'ride.updated',
        ride_id: 'ride-1',
        dropoff: {
          lat: 9.96,
          lng: -84.04,
          address: 'New Destination',
          snapped_lat: 9.9601,
          snapped_lng: -84.0401,
        },
      },
    );
    expect(merged.ride).toMatchObject({
      dropoff_lat: 9.96,
      dropoff_lng: -84.04,
      dropoff_address: 'New Destination',
      dropoff_snapped_lat: 9.9601,
      dropoff_snapped_lng: -84.0401,
    });
    expect(merged.stops[0]).toEqual(stops[0]);
    expect(merged.stops[1]).toEqual({
      id: 'dest',
      sequence: 3,
      kind: 'destination',
      lat: 9.96,
      lng: -84.04,
      address: 'New Destination',
      status: 'pending',
      passed_at: null,
      snappedLat: 9.9601,
      snappedLng: -84.0401,
    });

    const cleared = applyRiderRidePlaceInfo(
      merged,
      {
        type: 'ride.updated',
        ride_id: 'ride-1',
        dropoff: { lat: 9.97, lng: -84.03 },
      },
    );
    expect(cleared.ride).not.toHaveProperty('dropoff_snapped_lat');
    expect(cleared.stops[1]).toMatchObject({
      id: 'dest',
      sequence: 3,
      kind: 'destination',
      lat: 9.97,
      lng: -84.03,
      status: 'pending',
      passed_at: null,
    });
    expect(cleared.stops[1]).not.toHaveProperty('snappedLat');
    expect(cleared.stops[1]).not.toHaveProperty('snappedLng');
  });

  it('returns current references when a frame has no usable places or targets another ride', () => {
    const stops = parseRiderStops([destinationStop()]);
    const ride = makeRide();
    const current = { ride, stops };
    expect(applyRiderRidePlaceInfo(current, { type: 'ride.updated', ride_id: 'ride-1' }))
      .toEqual(current);
    const noPlaces = applyRiderRidePlaceInfo(current, { type: 'ride.updated', ride_id: 'ride-1' });
    expect(noPlaces.ride).toBe(ride);
    expect(noPlaces.stops).toBe(stops);
    const wrongRide = applyRiderRidePlaceInfo(current, {
      type: 'ride.updated',
      ride_id: 'other-ride',
      pickup: PICKUP,
    });
    expect(wrongRide.ride).toBe(ride);
    expect(wrongRide.stops).toBe(stops);
    expect(applyRiderRidePlaceInfo({ ride: null, stops }, {
      type: 'ride.updated',
      ride_id: 'ride-1',
      pickup: PICKUP,
    })).toEqual({ ride: null, stops });
  });

  it('keeps stop-only sentinel helper scoped to destinations', () => {
    const stops = parseRiderStops([
      wireStop(),
      destinationStop({
        snapped_lat: DROPOFF_SNAPPED.snappedLat,
        snapped_lng: DROPOFF_SNAPPED.snappedLng,
      }),
    ]);
    const unchanged = applyRiderPlaceInfoToStops(stops, { pickup: { ...PICKUP } });
    expect(unchanged).toBe(stops);
    const updated = applyRiderPlaceInfoToStops(stops, {
      dropoff: { ...DROPOFF, snappedLat: 9.9502, snappedLng: -84.0602 },
    });
    expect(updated[0]).toBe(stops[0]);
    expect(updated[1]).toMatchObject({ snappedLat: 9.9502, snappedLng: -84.0602 });
  });
});
