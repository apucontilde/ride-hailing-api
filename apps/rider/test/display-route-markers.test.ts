import { describe, expect, it } from 'vitest';
import type { ModelRide } from '@ride-hailing/api-client';
import {
  parseRouteWaypoints,
  resolveRouteDisplayMarkers,
  resolveTripDisplayMarkers,
} from '../src/features/ride/displayRouteMarkers';
import { parseRiderStops } from '../src/features/ride/stops';

const PICKUP = { lat: 9.93, lng: -84.08, label: 'Raw Pickup' };
const STOP_1 = { lat: 9.935, lng: -84.075, label: 'Raw Stop One' };
const STOP_2 = { lat: 9.94, lng: -84.07, label: 'Raw Stop Two' };
const DROPOFF = { lat: 9.95, lng: -84.06, label: 'Raw Destination' };

const SNAPPED = {
  pickup: { lat: 9.9301, lng: -84.0801 },
  stop1: { lat: 9.9351, lng: -84.0751 },
  stop2: { lat: 9.9401, lng: -84.0701 },
  dropoff: { lat: 9.9501, lng: -84.0601 },
};

interface WireSnappedWaypoint {
  raw_lat: number;
  raw_lng: number;
  snapped_lat?: number | null;
  snapped_lng?: number | null;
  kind?: string;
  sequence?: number;
}

interface RouteResponseFixture {
  polyline: Array<{ lat: number; lng: number }>;
  total_distance_m: number;
  total_duration_s: number;
  is_estimate: boolean;
  snapped_waypoints: WireSnappedWaypoint[];
}

function routeResponse(overrides: Record<string, unknown> = {}): RouteResponseFixture {
  return {
    polyline: [
      { lat: SNAPPED.pickup.lat, lng: SNAPPED.pickup.lng },
      { lat: SNAPPED.dropoff.lat, lng: SNAPPED.dropoff.lng },
    ],
    total_distance_m: 2094,
    total_duration_s: 190,
    is_estimate: false,
    snapped_waypoints: [
      {
        raw_lat: PICKUP.lat,
        raw_lng: PICKUP.lng,
        snapped_lat: SNAPPED.pickup.lat,
        snapped_lng: SNAPPED.pickup.lng,
      },
      {
        raw_lat: STOP_1.lat,
        raw_lng: STOP_1.lng,
        snapped_lat: SNAPPED.stop1.lat,
        snapped_lng: SNAPPED.stop1.lng,
      },
      {
        raw_lat: STOP_2.lat,
        raw_lng: STOP_2.lng,
        snapped_lat: SNAPPED.stop2.lat,
        snapped_lng: SNAPPED.stop2.lng,
      },
      {
        raw_lat: DROPOFF.lat,
        raw_lng: DROPOFF.lng,
        snapped_lat: SNAPPED.dropoff.lat,
        snapped_lng: SNAPPED.dropoff.lng,
      },
    ],
    ...overrides,
  };
}

function makeRide(extra: Record<string, unknown> = {}): ModelRide {
  return {
    id: 'ride-1',
    status: 'in_progress',
    pickup_lat: PICKUP.lat,
    pickup_lng: PICKUP.lng,
    pickup_address: 'Ride Pickup Address',
    pickup_snapped_lat: SNAPPED.pickup.lat,
    pickup_snapped_lng: SNAPPED.pickup.lng,
    dropoff_lat: DROPOFF.lat,
    dropoff_lng: DROPOFF.lng,
    dropoff_address: 'Ride Dropoff Address',
    dropoff_snapped_lat: SNAPPED.dropoff.lat,
    dropoff_snapped_lng: SNAPPED.dropoff.lng,
    ...extra,
  } as unknown as ModelRide;
}

function wireStops(): Array<Record<string, unknown>> {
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
      snapped_lat: SNAPPED.stop1.lat,
      snapped_lng: SNAPPED.stop1.lng,
    },
    {
      id: 's2',
      sequence: 2,
      kind: 'stop',
      lat: STOP_2.lat,
      lng: STOP_2.lng,
      address: 'Raw Stop Two',
      status: 'pending',
      passed_at: null,
      snapped_lat: SNAPPED.stop2.lat,
      snapped_lng: SNAPPED.stop2.lng,
    },
    {
      id: 'dest',
      sequence: 3,
      kind: 'destination',
      lat: DROPOFF.lat,
      lng: DROPOFF.lng,
      address: 'Raw Destination',
      status: 'pending',
      passed_at: null,
      snapped_lat: SNAPPED.dropoff.lat,
      snapped_lng: SNAPPED.dropoff.lng,
    },
  ];
}

describe('Home/quote route snapped_waypoints parsing and display markers', () => {
  it('parses ordered route snapped_waypoints matching the emitted API shape', () => {
    const parsed = parseRouteWaypoints(routeResponse());
    expect(parsed).toEqual([
      {
        lat: PICKUP.lat,
        lng: PICKUP.lng,
        snappedLat: SNAPPED.pickup.lat,
        snappedLng: SNAPPED.pickup.lng,
      },
      {
        lat: STOP_1.lat,
        lng: STOP_1.lng,
        snappedLat: SNAPPED.stop1.lat,
        snappedLng: SNAPPED.stop1.lng,
      },
      {
        lat: STOP_2.lat,
        lng: STOP_2.lng,
        snappedLat: SNAPPED.stop2.lat,
        snappedLng: SNAPPED.stop2.lng,
      },
      {
        lat: DROPOFF.lat,
        lng: DROPOFF.lng,
        snappedLat: SNAPPED.dropoff.lat,
        snappedLng: SNAPPED.dropoff.lng,
      },
    ]);

    // Array order stays canonical; optional extra kind/sequence metadata and
    // malformed/absent snaps are tolerated without reordering.
    const unordered = parseRouteWaypoints([
      {
        sequence: 9,
        raw_lat: PICKUP.lat,
        raw_lng: PICKUP.lng,
        snapped_lat: 0,
        snapped_lng: 0,
      },
      {
        kind: 'dropoff',
        raw_lat: DROPOFF.lat,
        raw_lng: DROPOFF.lng,
        snapped_lat: null,
        snapped_lng: SNAPPED.dropoff.lng,
      },
    ]);
    expect(unordered).toEqual([
      { sequence: 9, lat: PICKUP.lat, lng: PICKUP.lng },
      { kind: 'dropoff', lat: DROPOFF.lat, lng: DROPOFF.lng },
    ]);
  });

  it('resolves ready route markers to snapped coords while preserving raw labels/addresses', () => {
    const result = resolveRouteDisplayMarkers({
      pickup: PICKUP,
      stops: [STOP_1, STOP_2],
      dropoff: DROPOFF,
      route: { status: 'ready' },
      waypoints: routeResponse(),
    });
    expect(result).toEqual({
      pickup: { ...SNAPPED.pickup, label: 'Raw Pickup' },
      stops: [
        { ...SNAPPED.stop1, label: 'Raw Stop One' },
        { ...SNAPPED.stop2, label: 'Raw Stop Two' },
      ],
      dropoff: { ...SNAPPED.dropoff, label: 'Raw Destination' },
    });
  });

  it('forces raw coordinates for the whole itinerary when the route is an estimate', () => {
    const result = resolveRouteDisplayMarkers({
      pickup: PICKUP,
      stops: [STOP_1, STOP_2],
      dropoff: DROPOFF,
      route: { status: 'estimate' },
      waypoints: routeResponse({ is_estimate: true }),
    });
    expect(result).toEqual({
      pickup: PICKUP,
      stops: [STOP_1, STOP_2],
      dropoff: DROPOFF,
    });
  });

  it('falls back raw per malformed snap and entirely when waypoints cannot align', () => {
    const malformedWaypoints = routeResponse();
    malformedWaypoints.snapped_waypoints[1] = {
      ...malformedWaypoints.snapped_waypoints[1],
      snapped_lat: Number.NaN,
      snapped_lng: SNAPPED.stop1.lng,
    };
    const partial = resolveRouteDisplayMarkers({
      pickup: PICKUP,
      stops: [STOP_1, STOP_2],
      dropoff: DROPOFF,
      route: { status: 'ready' },
      waypoints: malformedWaypoints,
    });
    expect(partial).toEqual({
      pickup: { ...SNAPPED.pickup, label: 'Raw Pickup' },
      stops: [
        STOP_1,
        { ...SNAPPED.stop2, label: 'Raw Stop Two' },
      ],
      dropoff: { ...SNAPPED.dropoff, label: 'Raw Destination' },
    });

    const missingStopWaypoint = routeResponse();
    missingStopWaypoint.snapped_waypoints = missingStopWaypoint.snapped_waypoints.filter(
      (waypoint) => waypoint.raw_lat !== STOP_1.lat,
    );
    expect(resolveRouteDisplayMarkers({
      pickup: PICKUP,
      stops: [STOP_1, STOP_2],
      dropoff: DROPOFF,
      route: { status: 'ready' },
      waypoints: missingStopWaypoint,
    })).toEqual({ pickup: PICKUP, stops: [STOP_1, STOP_2], dropoff: DROPOFF });

    const wrongKind = routeResponse();
    wrongKind.snapped_waypoints[0] = { ...wrongKind.snapped_waypoints[0], kind: 'stop' };
    expect(resolveRouteDisplayMarkers({
      pickup: PICKUP,
      stops: [STOP_1, STOP_2],
      dropoff: DROPOFF,
      route: { status: 'ready' },
      waypoints: wrongKind,
    })).toEqual({ pickup: PICKUP, stops: [STOP_1, STOP_2], dropoff: DROPOFF });

    expect(resolveRouteDisplayMarkers({
      pickup: PICKUP,
      stops: [STOP_1, STOP_2],
      dropoff: DROPOFF,
      route: { status: 'ready' },
      waypoints: [],
    })).toEqual({ pickup: PICKUP, stops: [STOP_1, STOP_2], dropoff: DROPOFF });
  });

  it('rejects stale same-shaped waypoint snapshots whose raw coordinates do not echo the new draft', () => {
    const staleWaypoints = routeResponse();
    const newPickup = { lat: 10.01, lng: -84.21, label: 'New Pickup' };
    const newStop1 = { lat: 10.02, lng: -84.2, label: 'New Stop One' };
    const newStop2 = { lat: 10.03, lng: -84.19, label: 'New Stop Two' };
    const newDropoff = { lat: 10.04, lng: -84.18, label: 'New Destination' };
    const result = resolveRouteDisplayMarkers({
      pickup: newPickup,
      stops: [newStop1, newStop2],
      dropoff: newDropoff,
      route: { status: 'ready' },
      waypoints: staleWaypoints,
    });
    expect(result).toEqual({
      pickup: newPickup,
      stops: [newStop1, newStop2],
      dropoff: newDropoff,
    });

    // A single mismatched raw endpoint also rejects the whole snapshot; only
    // exact echoed raw values are accepted, never nearby geometry.
    const nearPickup = { lat: PICKUP.lat + 0.000001, lng: PICKUP.lng };
    expect(resolveRouteDisplayMarkers({
      pickup: nearPickup,
      stops: [STOP_1, STOP_2],
      dropoff: DROPOFF,
      route: { status: 'ready' },
      waypoints: staleWaypoints,
    })).toEqual({
      pickup: nearPickup,
      stops: [STOP_1, STOP_2],
      dropoff: DROPOFF,
    });

    // Reordered stops keep the same shape but fail the raw-order echo check.
    expect(resolveRouteDisplayMarkers({
      pickup: PICKUP,
      stops: [STOP_2, STOP_1],
      dropoff: DROPOFF,
      route: { status: 'ready' },
      waypoints: staleWaypoints,
    })).toEqual({
      pickup: PICKUP,
      stops: [STOP_2, STOP_1],
      dropoff: DROPOFF,
    });
  });
});

describe('trip display marker resolution from ride/stop snaps', () => {
  it('uses valid ride/stop snaps while preserving raw labels/addresses and stop metadata', () => {
    const result = resolveTripDisplayMarkers({
      pickup: { lat: PICKUP.lat, lng: PICKUP.lng, label: 'Draft Pickup' },
      dropoff: { lat: DROPOFF.lat, lng: DROPOFF.lng, label: 'Draft Destination' },
      ride: makeRide(),
      stops: wireStops(),
      route: { status: 'ready' },
    });
    expect(result.pickup).toEqual({ ...SNAPPED.pickup, label: 'Draft Pickup' });
    expect(result.dropoff).toEqual({ ...SNAPPED.dropoff, label: 'Draft Destination' });
    expect(result.stops).toEqual([
      { ...SNAPPED.stop1, label: 'Raw Stop One' },
      { ...SNAPPED.stop2, label: 'Raw Stop Two' },
    ]);
    expect(result.stops).toHaveLength(2);
    expect(result.stopRows).toHaveLength(2);
    expect(result.stopRows[0]).toEqual({
      id: 's1',
      sequence: 1,
      kind: 'stop',
      lat: SNAPPED.stop1.lat,
      lng: SNAPPED.stop1.lng,
      address: 'Raw Stop One',
      status: 'pending',
      passed_at: null,
      snappedLat: SNAPPED.stop1.lat,
      snappedLng: SNAPPED.stop1.lng,
    });
  });

  it('renders pending intermediate stops only and the destination once as dropoff', () => {
    const stops = wireStops();
    stops[0] = {
      ...stops[0],
      status: 'passed',
      passed_at: '2026-12-30T09:00:00Z',
    };
    const result = resolveTripDisplayMarkers({
      pickup: { lat: PICKUP.lat, lng: PICKUP.lng, label: 'Draft Pickup' },
      dropoff: { lat: DROPOFF.lat, lng: DROPOFF.lng, label: 'Draft Destination' },
      ride: makeRide(),
      stops,
      route: { status: 'ready' },
    });
    expect(result.stops).toEqual([{ ...SNAPPED.stop2, label: 'Raw Stop Two' }]);
    expect(result.stops.some((stop) => stop.label === 'Raw Destination')).toBe(false);
    expect(result.stopRows.map((stop) => stop.kind)).toEqual(['stop']);
    expect(result.dropoff).toEqual({ ...SNAPPED.dropoff, label: 'Draft Destination' });
  });

  it('forces raw coordinates for the whole itinerary on an estimate route', () => {
    const result = resolveTripDisplayMarkers({
      pickup: { lat: PICKUP.lat, lng: PICKUP.lng, label: 'Draft Pickup' },
      dropoff: { lat: DROPOFF.lat, lng: DROPOFF.lng, label: 'Draft Destination' },
      ride: makeRide(),
      stops: wireStops(),
      route: { status: 'estimate' },
    });
    expect(result.pickup).toEqual({ lat: PICKUP.lat, lng: PICKUP.lng, label: 'Draft Pickup' });
    expect(result.dropoff).toEqual({ lat: DROPOFF.lat, lng: DROPOFF.lng, label: 'Draft Destination' });
    expect(result.stops).toEqual([
      { lat: STOP_1.lat, lng: STOP_1.lng, label: 'Raw Stop One' },
      { lat: STOP_2.lat, lng: STOP_2.lng, label: 'Raw Stop Two' },
    ]);
  });

  it('falls back raw when ride/stop snaps are malformed without dropping markers', () => {
    const ride = makeRide({
      pickup_snapped_lat: 0,
      pickup_snapped_lng: 0,
      dropoff_snapped_lat: 95,
      dropoff_snapped_lng: DROPOFF.lng,
    });
    const stops = wireStops();
    stops[0] = { ...stops[0], snapped_lat: SNAPPED.stop1.lat, snapped_lng: null };
    stops[1] = {
      ...stops[1],
      snapped_lat: SNAPPED.stop2.lat,
      snapped_lng: Number.POSITIVE_INFINITY,
    };
    const result = resolveTripDisplayMarkers({
      pickup: { lat: PICKUP.lat, lng: PICKUP.lng, label: 'Draft Pickup' },
      dropoff: { lat: DROPOFF.lat, lng: DROPOFF.lng, label: 'Draft Destination' },
      ride,
      stops,
      route: { status: 'ready' },
    });
    expect(result.pickup).toEqual({ lat: PICKUP.lat, lng: PICKUP.lng, label: 'Draft Pickup' });
    expect(result.dropoff).toEqual({
      lat: DROPOFF.lat,
      lng: DROPOFF.lng,
      label: 'Draft Destination',
    });
    expect(result.stops).toEqual([
      { lat: STOP_1.lat, lng: STOP_1.lng, label: 'Raw Stop One' },
      { lat: STOP_2.lat, lng: STOP_2.lng, label: 'Raw Stop Two' },
    ]);
  });

  it('uses top-level ride dropoff, never the destination sentinel snap, and falls back to ride raw endpoints', () => {
    const sentinelOnly = makeRide({
      pickup_snapped_lat: null,
      pickup_snapped_lng: null,
      dropoff_snapped_lat: null,
      dropoff_snapped_lng: null,
    });
    const result = resolveTripDisplayMarkers({
      ride: sentinelOnly,
      stops: wireStops(),
      route: { status: 'ready' },
    });
    expect(result.pickup).toEqual({
      lat: PICKUP.lat,
      lng: PICKUP.lng,
      label: 'Ride Pickup Address',
    });
    // The sentinel row carries a valid snap, but the authoritative top-level
    // dropoff is raw-only so the destination marker stays raw.
    expect(result.dropoff).toEqual({
      lat: DROPOFF.lat,
      lng: DROPOFF.lng,
      label: 'Ride Dropoff Address',
    });
  });

  it('accepts already-parsed stop rows and preserves snaps in trip markers', () => {
    const parsedStops = parseRiderStops(wireStops());
    const result = resolveTripDisplayMarkers({
      ride: makeRide(),
      stops: parsedStops,
      route: { status: 'ready' },
    });
    expect(result.stops).toHaveLength(2);
    expect(result.stops[0]).toEqual({ ...SNAPPED.stop1, label: 'Raw Stop One' });
    expect(result.stopRows[0]).toMatchObject({
      sequence: 1,
      kind: 'stop',
      status: 'pending',
      address: 'Raw Stop One',
    });
  });
});
