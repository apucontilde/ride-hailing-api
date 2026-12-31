import { describe, expect, it } from 'vitest';
import {
  applyRidePlaceInfo,
  applyRidePlaces,
  parsePlaceInfo,
  parseRideResponse,
  parseRideStop,
  parseRideStops,
  parseRideUpdatedPlaces,
  parseSnapPair,
  type RideSnapshot,
  type RideStopSnapshot,
} from '../src/core/model';
import {
  applyStopProgressToRide,
  mergeAuthoritativeRide,
  parseStopProgressResponse,
} from '../src/core/stops';

const PICKUP = { lat: 40.7128, lng: -74.006 };
const DROPOFF = { lat: 40.758, lng: -73.9855 };
const STOP_1 = { lat: 40.72, lng: -74.0 };
const STOP_2 = { lat: 40.73, lng: -73.99 };

const PICKUP_SNAPPED = { snappedLat: 40.7129, snappedLng: -74.0061 };
const DROPOFF_SNAPPED = { snappedLat: 40.7581, snappedLng: -73.9856 };
const STOP_1_SNAPPED = { snappedLat: 40.7201, snappedLng: -74.0001 };
const STOP_2_SNAPPED = { snappedLat: 40.7301, snappedLng: -73.9901 };

function wireRide(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'ride-1',
    status: 'in_progress',
    version: 7,
    pickup_lat: PICKUP.lat,
    pickup_lng: PICKUP.lng,
    pickup_snapped_lat: PICKUP_SNAPPED.snappedLat,
    pickup_snapped_lng: PICKUP_SNAPPED.snappedLng,
    pickup_address: 'Raw Pickup',
    dropoff_lat: DROPOFF.lat,
    dropoff_lng: DROPOFF.lng,
    dropoff_snapped_lat: DROPOFF_SNAPPED.snappedLat,
    dropoff_snapped_lng: DROPOFF_SNAPPED.snappedLng,
    dropoff_address: 'Raw Dropoff',
    fare_currency: 'USD',
    total_fare: 7.11,
    ...overrides,
  };
}

function wireStops(): Record<string, unknown>[] {
  return [
    {
      id: 's1',
      sequence: 1,
      kind: 'stop',
      lat: STOP_1.lat,
      lng: STOP_1.lng,
      address: 'Raw Stop One',
      status: 'pending',
      passed_at: null,
      snapped_lat: STOP_1_SNAPPED.snappedLat,
      snapped_lng: STOP_1_SNAPPED.snappedLng,
    },
    {
      id: 's2',
      sequence: 2,
      kind: 'stop',
      lat: STOP_2.lat,
      lng: STOP_2.lng,
      address: 'Raw Stop Two',
      status: 'passed',
      passed_at: '2026-12-30T10:00:00Z',
      snapped_lat: STOP_2_SNAPPED.snappedLat,
      snapped_lng: STOP_2_SNAPPED.snappedLng,
    },
    {
      id: 's3',
      sequence: 3,
      kind: 'destination',
      lat: DROPOFF.lat,
      lng: DROPOFF.lng,
      address: 'Raw Dropoff',
      status: 'pending',
      passed_at: null,
      snapped_lat: 40.9999,
      snapped_lng: -73.9999,
    },
  ];
}

function snapshotRide(overrides: Partial<RideSnapshot> = {}): RideSnapshot {
  return {
    id: 'ride-1',
    status: 'in_progress',
    pickup: { ...PICKUP, ...PICKUP_SNAPPED },
    dropoff: { ...DROPOFF, ...DROPOFF_SNAPPED },
    pickupAddress: 'Raw Pickup',
    dropoffAddress: 'Raw Dropoff',
    stops: [
      {
        id: 's1',
        sequence: 1,
        kind: 'stop',
        ...STOP_1,
        ...STOP_1_SNAPPED,
        address: 'Raw Stop One',
        status: 'pending',
        passed_at: null,
      },
      {
        id: 's2',
        sequence: 2,
        kind: 'stop',
        ...STOP_2,
        ...STOP_2_SNAPPED,
        address: 'Raw Stop Two',
        status: 'passed',
        passed_at: '2026-12-30T10:00:00Z',
      },
      {
        id: 's3',
        sequence: 3,
        kind: 'destination',
        ...DROPOFF,
        snappedLat: 40.9999,
        snappedLng: -73.9999,
        address: 'Raw Dropoff',
        status: 'pending',
        passed_at: null,
      },
    ],
    ...overrides,
  };
}

describe('driver ride snapped coordinate parsing', () => {
  it('normalizes ride pickup/dropoff and stop snapped pairs while preserving raw data', () => {
    const parsed = parseRideResponse({
      ride: wireRide(),
      stops: wireStops(),
    });
    expect(parsed).not.toBeNull();
    expect(parsed?.pickup).toEqual({ ...PICKUP, ...PICKUP_SNAPPED });
    expect(parsed?.dropoff).toEqual({ ...DROPOFF, ...DROPOFF_SNAPPED });
    expect(parsed?.pickupAddress).toBe('Raw Pickup');
    expect(parsed?.dropoffAddress).toBe('Raw Dropoff');
    expect(parsed?.version).toBe(7);
    expect(parsed?.stopsUnavailable).toBeUndefined();
    expect(parsed?.stops).toEqual([
      {
        id: 's1',
        sequence: 1,
        kind: 'stop',
        ...STOP_1,
        ...STOP_1_SNAPPED,
        address: 'Raw Stop One',
        status: 'pending',
        passed_at: null,
      },
      {
        id: 's2',
        sequence: 2,
        kind: 'stop',
        ...STOP_2,
        ...STOP_2_SNAPPED,
        address: 'Raw Stop Two',
        status: 'passed',
        passed_at: '2026-12-30T10:00:00Z',
      },
      {
        id: 's3',
        sequence: 3,
        kind: 'destination',
        ...DROPOFF,
        snappedLat: 40.9999,
        snappedLng: -73.9999,
        address: 'Raw Dropoff',
        status: 'pending',
        passed_at: null,
      },
    ]);
  });

  it('keeps top-level ride dropoff authoritative over destination sentinel snap values', () => {
    const parsed = parseRideResponse({
      ride: wireRide({
        dropoff_snapped_lat: DROPOFF_SNAPPED.snappedLat,
        dropoff_snapped_lng: DROPOFF_SNAPPED.snappedLng,
      }),
      stops: wireStops(),
    });
    expect(parsed?.dropoff).toEqual({ ...DROPOFF, ...DROPOFF_SNAPPED });
    expect(parsed?.stops[2]).toMatchObject({ snappedLat: 40.9999, snappedLng: -73.9999 });

    const withoutTopLevelSnap = parseRideResponse({
      ride: wireRide({ dropoff_snapped_lat: null, dropoff_snapped_lng: null }),
      stops: wireStops(),
    });
    expect(withoutTopLevelSnap?.dropoff).toEqual(DROPOFF);
    expect(withoutTopLevelSnap?.dropoff).not.toHaveProperty('snappedLat');
    expect(withoutTopLevelSnap?.dropoff).not.toHaveProperty('snappedLng');
    expect(withoutTopLevelSnap?.stops[2]).toMatchObject({ snappedLat: 40.9999, snappedLng: -73.9999 });
  });

  it('treats malformed/one-sided/non-finite/out-of-range/(0,0) snapped pairs as absent without rejecting ride or stops', () => {
    const malformed: Array<[unknown, unknown]> = [
      [PICKUP_SNAPPED.snappedLat, null],
      [null, PICKUP_SNAPPED.snappedLng],
      ['40.71', -74.006],
      [Number.NaN, -74.006],
      [40.71, Number.POSITIVE_INFINITY],
      [91, -74.006],
      [40.71, 181],
      [0, 0],
    ];
    for (const [lat, lng] of malformed) {
      expect(parseSnapPair(lat, lng)).toBeUndefined();
      const parsed = parseRideResponse({
        ride: wireRide({
          pickup_snapped_lat: lat,
          pickup_snapped_lng: lng,
          dropoff_snapped_lat: lat,
          dropoff_snapped_lng: lng,
        }),
        stops: [
          {
            id: 's1',
            sequence: 1,
            kind: 'stop',
            ...STOP_1,
            address: 'Raw Stop One',
            status: 'pending',
            passed_at: null,
            snapped_lat: lat,
            snapped_lng: lng,
          },
          {
            id: 's2',
            sequence: 2,
            kind: 'destination',
            ...DROPOFF,
            status: 'pending',
          },
        ],
      });
      expect(parsed).not.toBeNull();
      expect(parsed?.stopsUnavailable).toBeUndefined();
      expect(parsed?.pickup).toEqual(PICKUP);
      expect(parsed?.dropoff).toEqual(DROPOFF);
      expect(parsed?.pickup).not.toHaveProperty('snappedLat');
      expect(parsed?.dropoff).not.toHaveProperty('snappedLng');
      expect(parsed?.stops).toHaveLength(2);
      expect(parsed?.stops[0]).toEqual({
        id: 's1',
        sequence: 1,
        kind: 'stop',
        ...STOP_1,
        address: 'Raw Stop One',
        status: 'pending',
        passed_at: null,
      });
      expect(parsed?.stops[1]).toMatchObject({ id: 's2', kind: 'destination', ...DROPOFF });
    }
  });

  it('falls back to raw when snapped fields are omitted entirely (legacy/raw payload)', () => {
    const parsed = parseRideResponse({
      ride: wireRide({
        pickup_snapped_lat: undefined,
        pickup_snapped_lng: undefined,
        dropoff_snapped_lat: undefined,
        dropoff_snapped_lng: undefined,
      }),
      stops: [
        { id: 's1', sequence: 1, kind: 'stop', ...STOP_1, status: 'pending' },
      ],
    });
    expect(parsed?.pickup).toEqual(PICKUP);
    expect(parsed?.dropoff).toEqual(DROPOFF);
    expect(parsed?.stops[0]).toEqual({
      id: 's1',
      sequence: 1,
      kind: 'stop',
      ...STOP_1,
      status: 'pending',
      passed_at: null,
    });
  });

  it('tightens top-level raw ride coordinates to finite/in-range values without rejecting the ride', () => {
    const parsed = parseRideResponse({
      ride: wireRide({
        pickup_lat: 91,
        pickup_lng: -74.006,
        pickup_snapped_lat: PICKUP_SNAPPED.snappedLat,
        pickup_snapped_lng: PICKUP_SNAPPED.snappedLng,
        dropoff_lat: 40.758,
        dropoff_lng: Number.POSITIVE_INFINITY,
      }),
      stops: [],
    });
    expect(parsed).not.toBeNull();
    expect(parsed?.pickup).toBeUndefined();
    expect(parsed?.dropoff).toBeUndefined();
    expect(parsed?.stopsUnavailable).toBeUndefined();
  });

  it('keeps normalized snapped fields when parsing already-normalized stop rows', () => {
    const stop: RideStopSnapshot = {
      id: 's1',
      sequence: 1,
      kind: 'stop',
      ...STOP_1,
      ...STOP_1_SNAPPED,
      status: 'pending',
      passed_at: null,
    };
    expect(parseRideStop(stop)).toEqual(stop);
    expect(parseRideStops([stop])).toEqual({ stops: [stop], ok: true });
  });
});

describe('WS PlaceInfo snapped fields and ride application', () => {
  it('parses PlaceInfo raw + snapped pairs and ignores malformed snaps safely', () => {
    const place = parsePlaceInfo({
      lat: DROPOFF.lat,
      lng: DROPOFF.lng,
      address: 'New Raw Dropoff',
      snapped_lat: DROPOFF_SNAPPED.snappedLat,
      snapped_lng: DROPOFF_SNAPPED.snappedLng,
    });
    expect(place).toEqual({
      ...DROPOFF,
      ...DROPOFF_SNAPPED,
      address: 'New Raw Dropoff',
    });

    const malformed = parsePlaceInfo({
      lat: DROPOFF.lat,
      lng: DROPOFF.lng,
      address: 'New Raw Dropoff',
      snapped_lat: 0,
      snapped_lng: 0,
    });
    expect(malformed).toEqual({ ...DROPOFF, address: 'New Raw Dropoff' });
    expect(parsePlaceInfo({ lat: 'bad', lng: DROPOFF.lng })).toBeUndefined();
  });

  it('parses flat and wrapped ride.updated place updates', () => {
    const place = {
      lat: DROPOFF.lat,
      lng: DROPOFF.lng,
      address: 'New Raw Dropoff',
      snapped_lat: DROPOFF_SNAPPED.snappedLat,
      snapped_lng: DROPOFF_SNAPPED.snappedLng,
    };
    expect(parseRideUpdatedPlaces({
      type: 'ride.updated',
      ride_id: 'ride-1',
      status: 'in_progress',
      dropoff: place,
    })).toEqual({
      dropoff: { ...DROPOFF, ...DROPOFF_SNAPPED, address: 'New Raw Dropoff' },
    });
    expect(parseRideUpdatedPlaces({
      type: 'ride.updated',
      data: { ride_id: 'ride-1', pickup: place },
    })).toEqual({
      pickup: { ...DROPOFF, ...DROPOFF_SNAPPED, address: 'New Raw Dropoff' },
    });
    expect(parseRideUpdatedPlaces({ type: 'ride.updated', ride_id: 'ride-1' })).toBeUndefined();
  });

  it('replaces raw+snapped dropoff on destination change and preserves intermediate stops', () => {
    const current = snapshotRide();
    const next = applyRidePlaceInfo(current, {
      type: 'ride.updated',
      ride_id: 'ride-1',
      status: 'in_progress',
      dropoff: {
        lat: 40.8,
        lng: -73.9,
        address: 'Changed Destination',
        snapped_lat: 40.8001,
        snapped_lng: -73.9001,
      },
    });
    expect(next).not.toBe(current);
    expect(next?.dropoff).toEqual({
      lat: 40.8,
      lng: -73.9,
      snappedLat: 40.8001,
      snappedLng: -73.9001,
    });
    expect(next?.dropoffAddress).toBe('Changed Destination');
    expect(next?.pickup).toEqual(current.pickup);
    expect(next?.pickupAddress).toBe('Raw Pickup');
    expect(next?.stops).toBe(current.stops);
    expect(next?.stops).toEqual(current.stops);
  });

  it('uses raw fallback when the new PlaceInfo has no valid snap and preserves address when omitted', () => {
    const current = snapshotRide();
    const next = applyRidePlaceInfo(current, {
      type: 'ride.updated',
      ride_id: 'ride-1',
      dropoff: {
        lat: 40.8,
        lng: -73.9,
        snapped_lat: 40.8001,
      },
    });
    expect(next?.dropoff).toEqual({ lat: 40.8, lng: -73.9 });
    expect(next?.dropoff).not.toHaveProperty('snappedLat');
    expect(next?.dropoff).not.toHaveProperty('snappedLng');
    // Omitted address and stops metadata are preserved.
    expect(next?.dropoffAddress).toBe('Raw Dropoff');
    expect(next?.stops).toEqual(current.stops);
  });

  it('updates pickup PlaceInfo, ignores wrong-ride frames, and leaves unrelated fields intact', () => {
    const current = snapshotRide();
    expect(applyRidePlaceInfo(current, {
      type: 'ride.updated',
      ride_id: 'other-ride',
      dropoff: { lat: 40.8, lng: -73.9, snapped_lat: 40.8001, snapped_lng: -73.9001 },
    })).toBe(current);
    expect(applyRidePlaceInfo(current, {
      type: 'ride.updated',
      ride_id: 'ride-1',
      status: 'in_progress',
    })).toBe(current);
    expect(applyRidePlaceInfo(null, {
      type: 'ride.updated',
      ride_id: 'ride-1',
      pickup: { lat: 40.7, lng: -74.1 },
    })).toBeNull();

    const next = applyRidePlaceInfo(current, {
      type: 'ride.updated',
      ride_id: 'ride-1',
      pickup: {
        lat: 40.7,
        lng: -74.1,
        address: 'Changed Pickup',
        snapped_lat: 40.7001,
        snapped_lng: -74.1001,
      },
    });
    expect(next?.pickup).toEqual({
      lat: 40.7,
      lng: -74.1,
      snappedLat: 40.7001,
      snappedLng: -74.1001,
    });
    expect(next?.pickupAddress).toBe('Changed Pickup');
    expect(next?.dropoff).toEqual(current.dropoff);
    expect(next?.stops).toBe(current.stops);
  });

  it('sanitizes invalid snap fields passed through a manual RidePlaceUpdate', () => {
    const current = snapshotRide();
    const next = applyRidePlaces(current, {
      dropoff: {
        lat: 40.8,
        lng: -73.9,
        snappedLat: 0,
        snappedLng: 0,
      },
    });
    expect(next.dropoff).toEqual({ lat: 40.8, lng: -73.9 });
    expect(next.stops).toBe(current.stops);
  });

  it('rejects older-version PlaceInfo updates and never downgrades a newer version', () => {
    const current = snapshotRide({ version: 7 });
    const stale = applyRidePlaceInfo(current, {
      type: 'ride.updated',
      data: {
        ride_id: 'ride-1',
        version: 6,
        dropoff: {
          lat: 40.8,
          lng: -73.9,
          address: 'Stale Destination',
          snapped_lat: 40.8001,
          snapped_lng: -73.9001,
        },
      },
    });
    expect(stale).toBe(current);
    expect(stale?.version).toBe(7);
    expect(stale?.dropoffAddress).toBe('Raw Dropoff');
    expect(stale?.dropoff).toEqual(current.dropoff);
  });
});

describe('snapped preservation through authoritative merges and stop progress', () => {
  it('preserves incoming stop snapped fields through authoritative ride merge', () => {
    const current = snapshotRide();
    const incoming = parseRideResponse({
      ride: wireRide({ pickup_snapped_lat: 41.1, pickup_snapped_lng: -74.2 }),
      stops: [
        {
          id: 's1',
          sequence: 1,
          kind: 'stop',
          ...STOP_1,
          ...STOP_1_SNAPPED,
          address: 'Raw Stop One',
          status: 'pending',
          passed_at: null,
        },
        {
          id: 's3',
          sequence: 3,
          kind: 'destination',
          ...DROPOFF,
          address: 'Raw Dropoff',
          status: 'pending',
        },
      ],
    })!;
    const merged = mergeAuthoritativeRide(current, incoming);
    expect(merged.pickup).toEqual({ ...PICKUP, snappedLat: 41.1, snappedLng: -74.2 });
    expect(merged.dropoff).toEqual({ ...DROPOFF, ...DROPOFF_SNAPPED });
    // Incoming stop 1 was stale pending; current stop 2 (passed) is gone only
    // because the authoritative incoming itinerary omitted it. New incoming
    // snapped fields are kept on the retained stop row.
    expect(merged.stops[0]).toMatchObject({
      sequence: 1,
      status: 'pending',
      ...STOP_1_SNAPPED,
    });
  });

  it('keeps passed progress and incoming snapped fields in the same merged stop row', () => {
    const current = snapshotRide({
      stops: [
        {
          id: 's1',
          sequence: 1,
          kind: 'stop',
          ...STOP_1,
          ...STOP_1_SNAPPED,
          address: 'Raw Stop One',
          status: 'passed',
          passed_at: '2026-12-30T09:00:00Z',
        },
      ],
    });
    const incoming = parseRideResponse({
      ride: wireRide(),
      stops: [
        {
          id: 's1',
          sequence: 1,
          kind: 'stop',
          ...STOP_1,
          snapped_lat: 40.7209,
          snapped_lng: -74.0009,
          address: 'Raw Stop One',
          status: 'pending',
          passed_at: null,
        },
      ],
    })!;
    const merged = mergeAuthoritativeRide(current, incoming);
    expect(merged.stops[0]).toMatchObject({
      status: 'passed',
      passed_at: '2026-12-30T09:00:00Z',
      snappedLat: 40.7209,
      snappedLng: -74.0009,
    });
  });

  it('preserves current stops and their snaps when an authoritative status response omits stops', () => {
    const current = snapshotRide();
    const statusResponse = parseRideResponse({
      ride: wireRide({ status: 'driver_arrived', version: 8 }),
    })!;
    expect(statusResponse.stopsUnavailable).toBe(true);
    const merged = mergeAuthoritativeRide(current, statusResponse);
    expect(merged.stops).toEqual(current.stops);
    expect(merged.stops[0]).toMatchObject(STOP_1_SNAPPED);
    expect(merged.stopsUnavailable).toBeUndefined();
    expect(merged.status).toBe('driver_arrived');
    expect(merged.dropoff).toEqual(current.dropoff);
  });

  it('preserves snapped fields through stop progress frames and stop-pass response rows', () => {
    const current = snapshotRide();
    const passed = applyStopProgressToRide(current, {
      rideId: 'ride-1',
      stopId: 's1',
      sequence: 1,
      status: 'passed',
      passedAt: '2026-12-30T10:30:00Z',
    });
    expect(passed?.stops[0]).toMatchObject({
      status: 'passed',
      passed_at: '2026-12-30T10:30:00Z',
      ...STOP_1_SNAPPED,
    });

    const response = parseStopProgressResponse({
      ride_id: 'ride-1',
      stop: {
        id: 's1',
        sequence: 1,
        kind: 'stop',
        ...STOP_1,
        ...STOP_1_SNAPPED,
        address: 'Raw Stop One',
        status: 'passed',
        passed_at: '2026-12-30T10:30:00Z',
      },
    });
    expect(response?.stop).toMatchObject({
      ...STOP_1_SNAPPED,
      address: 'Raw Stop One',
      status: 'passed',
      passed_at: '2026-12-30T10:30:00Z',
    });
  });

  it('never downgrades a newer ride version from an older authoritative response', () => {
    const current = snapshotRide({ version: 8 });
    const staleIncoming = parseRideResponse({ ride: wireRide({ version: 7 }), stops: wireStops() })!;
    const mergedStale = mergeAuthoritativeRide(current, staleIncoming);
    expect(mergedStale.version).toBe(8);

    const unversionedIncoming = parseRideResponse({
      ride: wireRide({ version: undefined }),
      stops: wireStops(),
    })!;
    expect(mergeAuthoritativeRide(current, unversionedIncoming).version).toBe(8);

    const newerIncoming = parseRideResponse({ ride: wireRide({ version: 9 }), stops: wireStops() })!;
    expect(mergeAuthoritativeRide(current, newerIncoming).version).toBe(9);
  });

  it('drops stale snapped fields when an authoritative refresh supplies raw-only stops', () => {
    const current = snapshotRide();
    const refreshed = parseRideResponse({
      ride: wireRide({
        pickup_snapped_lat: null,
        pickup_snapped_lng: null,
        dropoff_snapped_lat: null,
        dropoff_snapped_lng: null,
      }),
      stops: [
        {
          id: 's1',
          sequence: 1,
          kind: 'stop',
          ...STOP_1,
          address: 'Raw Stop One',
          status: 'pending',
        },
      ],
    })!;
    const merged = mergeAuthoritativeRide(current, refreshed);
    expect(merged.pickup).toEqual(PICKUP);
    expect(merged.dropoff).toEqual(DROPOFF);
    expect(merged.stops[0]).toEqual({
      id: 's1',
      sequence: 1,
      kind: 'stop',
      ...STOP_1,
      address: 'Raw Stop One',
      status: 'pending',
      passed_at: null,
    });
  });
});
