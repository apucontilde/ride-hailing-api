import { describe, expect, it } from 'vitest';
import { routeStateFromResponse } from '@poc/mapkit';
import { nativePolylineProps } from '@poc/mapkit/react-native';
import { webRouteLine } from '@poc/mapkit/web';
import { routeLineFeature } from '../src/features/trip/routeGeoJson';
import { displayRouteMarkers } from '../src/features/trip/displayMarkers';
import { routeTargetsForStage } from '../src/features/trip/routeTargets';
import {
  planDriverRouteRequest,
  routeWaypointKey,
} from '../src/features/trip/useDriverRoute';
import type { RideStopSnapshot, RideSnapshot } from '../src/core/model';

const DRIVER = { lat: 9.93, lng: -84.08 };
const PICKUP = { lat: 9.94, lng: -84.07 };
const DROPOFF = { lat: 9.95, lng: -84.06 };
const STOP_1 = { lat: 9.935, lng: -84.065 };
const STOP_2 = { lat: 9.945, lng: -84.073 };
const PICKUP_SNAP = { snappedLat: 9.9401, snappedLng: -84.0701 };
const DROPOFF_SNAP = { snappedLat: 9.9501, snappedLng: -84.0601 };
const STOP_1_SNAP = { snappedLat: 9.9351, snappedLng: -84.0651 };
const STOP_2_SNAP = { snappedLat: 9.9451, snappedLng: -84.0731 };

function stop(
  sequence: number,
  coords: { lat: number; lng: number },
  overrides: Partial<RideStopSnapshot> = {},
): RideStopSnapshot {
  return {
    id: `stop-${sequence}`,
    sequence,
    kind: 'stop',
    lat: coords.lat,
    lng: coords.lng,
    status: 'pending',
    passed_at: null,
    ...overrides,
  };
}

function ride(overrides: Partial<RideSnapshot> = {}): RideSnapshot {
  return {
    id: 'ride-1',
    status: 'in_progress',
    pickup: PICKUP,
    dropoff: DROPOFF,
    stops: [
      stop(1, STOP_1, { address: 'Stop one' }),
      stop(2, STOP_2, { address: 'Stop two' }),
      stop(3, DROPOFF, { kind: 'destination' }),
    ],
    ...overrides,
  };
}

const tokens = {
  color: {
    route: '#7BC47F',
    action: '#7BC47F',
    actionInk: '#10240F',
    surface: '#22231F',
    mapBg: '#1B1C19',
    mapGrid: '#30322C',
  },
  size: { routeWidth: '3.5px' },
  duration: { normal: '240ms' },
  motion: { ease: 'ease-out' },
};

describe('driver route targets by stage (ordered waypoints)', () => {
  it('routes in_progress driver → pending stops in sequence order → destination', () => {
    expect(routeTargetsForStage('in_progress', DRIVER, ride())).toEqual({
      from: DRIVER,
      waypoints: [STOP_1, STOP_2, DROPOFF],
    });
  });

  it('drops passed stops from the in-progress route and never duplicates the destination sentinel', () => {
    const target = routeTargetsForStage('in_progress', DRIVER, ride({
      stops: [
        stop(2, STOP_2, { status: 'passed', passed_at: '2026-12-29T10:00:00Z' }),
        stop(1, STOP_1),
        stop(3, DROPOFF, { kind: 'destination' }),
      ],
    }));
    expect(target?.waypoints).toEqual([STOP_1, DROPOFF]);
    expect(target?.waypoints).toHaveLength(2);
  });

  it('ignores invalid-coordinate stop rows and sequence-sorts the rest', () => {
    const target = routeTargetsForStage('in_progress', DRIVER, ride({
      stops: [
        stop(2, { lat: 0, lng: 0 }),
        stop(3, { lat: Number.NaN, lng: -84.07 }),
        stop(4, STOP_2),
        stop(1, STOP_1),
        stop(5, DROPOFF, { kind: 'destination' }),
      ],
    }));
    expect(target?.waypoints).toEqual([STOP_1, STOP_2, DROPOFF]);
  });

  it('keeps enroute and arrived on driver → pickup with no intermediate stop preview', () => {
    for (const stage of ['enroute', 'arrived'] as const) {
      expect(routeTargetsForStage(stage, DRIVER, ride())).toEqual({
        from: DRIVER,
        waypoints: [PICKUP],
      });
    }
  });

  it('never fabricates an origin from pickup/offer when the driver fix is missing or invalid', () => {
    expect(routeTargetsForStage('in_progress', undefined, ride())).toBeUndefined();
    expect(routeTargetsForStage('enroute', undefined, ride())).toBeUndefined();
    expect(routeTargetsForStage('arrived', null, ride())).toBeUndefined();
    expect(routeTargetsForStage('in_progress', { lat: 0, lng: 0 }, ride())).toBeUndefined();
    expect(routeTargetsForStage('in_progress', { lat: Number.NaN, lng: -84.08 }, ride())).toBeUndefined();
  });

  it('leaves the target unset when the stage destination is missing or invalid', () => {
    expect(routeTargetsForStage('in_progress', DRIVER, ride({ dropoff: undefined }))).toBeUndefined();
    expect(routeTargetsForStage('enroute', DRIVER, ride({ pickup: undefined }))).toBeUndefined();
    expect(routeTargetsForStage('in_progress', DRIVER, null)).toBeUndefined();
  });

  it('fails honestly (no direct route) when post-accept stops failed to load', () => {
    expect(routeTargetsForStage('in_progress', DRIVER, ride({
      stops: [],
      stopsUnavailable: true,
    }))).toBeUndefined();
    // Enroute still targets pickup: stops are not previewed before in_progress.
    expect(routeTargetsForStage('enroute', DRIVER, ride({
      stops: [],
      stopsUnavailable: true,
    }))).toEqual({ from: DRIVER, waypoints: [PICKUP] });
  });

  it('still allows a direct ride with only the destination sentinel', () => {
    expect(routeTargetsForStage('in_progress', DRIVER, ride({
      stops: [stop(1, DROPOFF, { kind: 'destination' })],
    }))?.waypoints).toEqual([DROPOFF]);
  });

  it('never draws a pre-accept route preview on stage none', () => {
    expect(routeTargetsForStage('none', DRIVER, null)).toBeUndefined();
    expect(routeTargetsForStage('none', DRIVER, ride())).toBeUndefined();
    expect(routeTargetsForStage('completed', DRIVER, ride())).toBeUndefined();
  });

  it('sends raw pickup/dropoff/pending-stop coordinates only, never snapped fields', () => {
    const snappedRide = ride({
      pickup: { ...PICKUP, ...PICKUP_SNAP },
      dropoff: { ...DROPOFF, ...DROPOFF_SNAP },
      stops: [
        stop(1, STOP_1, { ...STOP_1_SNAP, address: 'Stop one' }),
        stop(2, STOP_2, { ...STOP_2_SNAP, status: 'passed', passed_at: '2026-12-30T10:00:00Z' }),
        stop(3, DROPOFF, { kind: 'destination', ...DROPOFF_SNAP }),
      ],
    });
    expect(routeTargetsForStage('enroute', DRIVER, snappedRide)).toEqual({
      from: DRIVER,
      waypoints: [PICKUP],
    });
    expect(routeTargetsForStage('arrived', DRIVER, snappedRide)).toEqual({
      from: DRIVER,
      waypoints: [PICKUP],
    });
    const inProgress = routeTargetsForStage('in_progress', DRIVER, snappedRide);
    expect(inProgress).toEqual({
      from: DRIVER,
      waypoints: [STOP_1, DROPOFF],
    });
    for (const waypoint of inProgress?.waypoints ?? []) {
      expect(waypoint).not.toHaveProperty('snappedLat');
      expect(waypoint).not.toHaveProperty('snappedLng');
    }
    expect(inProgress?.from).not.toHaveProperty('snappedLat');
  });
});

describe('driver route request plan ignores snapped-only hydration', () => {
  const snappedOnlyChanges = [
    ride({
      pickup: { ...PICKUP, ...PICKUP_SNAP },
      dropoff: { ...DROPOFF, ...DROPOFF_SNAP },
      stops: [
        stop(1, STOP_1, { ...STOP_1_SNAP }),
        stop(2, STOP_2, { ...STOP_2_SNAP }),
        stop(3, DROPOFF, { kind: 'destination', ...DROPOFF_SNAP }),
      ],
    }),
    ride({
      pickup: { ...PICKUP, snappedLat: 9.9411, snappedLng: -84.0711 },
      dropoff: { ...DROPOFF, snappedLat: 9.9511, snappedLng: -84.0611 },
      stops: [
        stop(1, STOP_1, { snappedLat: 9.9361, snappedLng: -84.0661 }),
        stop(2, STOP_2, { snappedLat: 9.9461, snappedLng: -84.0741 }),
        stop(3, DROPOFF, { kind: 'destination' }),
      ],
    }),
  ];

  it('derives the same raw request key/plan across snapped-only ride hydration', () => {
    const targets = snappedOnlyChanges.map((snappedRide) =>
      routeTargetsForStage('in_progress', DRIVER, snappedRide)!,
    );
    expect(targets[0]).toEqual(targets[1]);
    expect(routeWaypointKey(targets[0]?.waypoints)).toBe(
      routeWaypointKey(targets[1]?.waypoints),
    );
    const plan = planDriverRouteRequest(targets[0]?.from, targets[0]?.waypoints);
    expect(plan).toEqual({
      from: DRIVER,
      waypoints: [STOP_1, STOP_2, DROPOFF],
      key: `${STOP_1.lat},${STOP_1.lng};${STOP_2.lat},${STOP_2.lng};${DROPOFF.lat},${DROPOFF.lng}`,
    });
  });

  it('drops extra snapped properties from origin/waypoints and changes key only on raw changes', () => {
    const snappedDriver = { ...DRIVER, snappedLat: 9.9311, snappedLng: -84.0811 };
    const snappedStop = { ...STOP_1, ...STOP_1_SNAP };
    const plan = planDriverRouteRequest(snappedDriver, [snappedStop, DROPOFF]);
    expect(plan?.from).toEqual(DRIVER);
    expect(plan?.from).not.toHaveProperty('snappedLat');
    expect(plan?.waypoints[0]).toEqual(STOP_1);
    expect(plan?.waypoints[0]).not.toHaveProperty('snappedLat');
    const rawChanged = planDriverRouteRequest(DRIVER, [
      { ...STOP_1, lat: STOP_1.lat + 0.001 },
      DROPOFF,
    ]);
    expect(rawChanged?.key).not.toBe(plan?.key);
    expect(planDriverRouteRequest(undefined, [DROPOFF])).toBeUndefined();
    expect(planDriverRouteRequest({ lat: 0, lng: 0 }, [DROPOFF])).toBeUndefined();
    expect(planDriverRouteRequest(DRIVER, [])).toBeUndefined();
  });
});

describe('driver display/marker resolution', () => {
  function snappedRide(): RideSnapshot {
    return ride({
      pickup: { ...PICKUP, ...PICKUP_SNAP },
      dropoff: { ...DROPOFF, ...DROPOFF_SNAP },
      stops: [
        stop(2, STOP_2, { ...STOP_2_SNAP, address: 'Stop two' }),
        stop(1, STOP_1, {
          ...STOP_1_SNAP,
          address: 'Stop one',
          status: 'pending',
          passed_at: null,
        }),
        stop(3, DROPOFF, { kind: 'destination', ...DROPOFF_SNAP, address: 'Sentinel' }),
        stop(4, STOP_2, { ...STOP_2_SNAP, status: 'passed', passed_at: '2026-12-30T10:00:00Z' }),
      ],
    });
  }

  it('uses valid snapped pickup/dropoff/pending stops on a ready route with raw metadata preserved', () => {
    const markers = displayRouteMarkers(snappedRide(), { status: 'ready' });
    expect(markers.pickup).toMatchObject(PICKUP_SNAP);
    expect(markers.dropoff).toMatchObject(DROPOFF_SNAP);
    expect(markers.pickup?.lat).toBe(PICKUP_SNAP.snappedLat);
    expect(markers.pickup?.lng).toBe(PICKUP_SNAP.snappedLng);
    expect(markers.dropoff?.lat).toBe(DROPOFF_SNAP.snappedLat);
    expect(markers.dropoff?.lng).toBe(DROPOFF_SNAP.snappedLng);
    expect(markers.stops.map((item) => ({
      sequence: item.sequence,
      lat: item.lat,
      lng: item.lng,
      address: item.address,
      kind: item.kind,
      status: item.status,
      passed_at: item.passed_at,
    }))).toEqual([
      {
        sequence: 1,
        lat: STOP_1_SNAP.snappedLat,
        lng: STOP_1_SNAP.snappedLng,
        address: 'Stop one',
        kind: 'stop',
        status: 'pending',
        passed_at: null,
      },
      {
        sequence: 2,
        lat: STOP_2_SNAP.snappedLat,
        lng: STOP_2_SNAP.snappedLng,
        address: 'Stop two',
        kind: 'stop',
        status: 'pending',
        passed_at: null,
      },
    ]);
    // Destination sentinel and passed stops are never markers.
    expect(markers.stops.some((item) => item.kind === 'destination')).toBe(false);
    expect(markers.stops.some((item) => item.status === 'passed')).toBe(false);
  });

  it('forces raw coordinates for the whole itinerary when the route is an estimate', () => {
    const markers = displayRouteMarkers(snappedRide(), { status: 'estimate' });
    expect(markers.pickup).toMatchObject(PICKUP);
    expect(markers.pickup?.lat).toBe(PICKUP.lat);
    expect(markers.pickup?.lng).toBe(PICKUP.lng);
    expect(markers.dropoff?.lat).toBe(DROPOFF.lat);
    expect(markers.dropoff?.lng).toBe(DROPOFF.lng);
    expect(markers.stops.map((item) => ({
      sequence: item.sequence,
      lat: item.lat,
      lng: item.lng,
      address: item.address,
    }))).toEqual([
      { sequence: 1, ...STOP_1, address: 'Stop one' },
      { sequence: 2, ...STOP_2, address: 'Stop two' },
    ]);
  });

  it('falls back to raw when snaps are absent/invalid and still resolves on error/null routes', () => {
    const rawRide = ride({
      pickup: { ...PICKUP, snappedLat: 0, snappedLng: 0 },
      dropoff: { ...DROPOFF, snappedLat: 9.95 },
      stops: [
        stop(1, STOP_1, { snappedLat: Number.NaN, snappedLng: -84.065 }),
        stop(3, DROPOFF, { kind: 'destination' }),
      ],
    });
    for (const route of [{ status: 'error' as const }, null]) {
      const markers = displayRouteMarkers(rawRide, route);
      expect(markers.pickup?.lat).toBe(PICKUP.lat);
      expect(markers.pickup?.lng).toBe(PICKUP.lng);
      expect(markers.dropoff?.lat).toBe(DROPOFF.lat);
      expect(markers.dropoff?.lng).toBe(DROPOFF.lng);
      expect(markers.stops).toHaveLength(1);
      expect(markers.stops[0]?.sequence).toBe(1);
      expect(markers.stops[0]?.lat).toBe(STOP_1.lat);
      expect(markers.stops[0]?.lng).toBe(STOP_1.lng);
    }
    expect(displayRouteMarkers(null, { status: 'ready' })).toEqual({
      stops: [],
    });
  });
});

describe('driver route rendering during an in-progress trip', () => {
  it('draws only API geometry on both web and native adapters', () => {
    const state = routeStateFromResponse({
      polyline: [DRIVER, DROPOFF],
      is_estimate: false,
    });
    expect(state.status).toBe('ready');

    const webLine = webRouteLine(state, tokens);
    expect(webLine?.layer.source).toBe('poc-route-source');
    expect(webLine?.feature.geometry.coordinates).toEqual([
      [DRIVER.lng, DRIVER.lat],
      [DROPOFF.lng, DROPOFF.lat],
    ]);

    const nativeLine = nativePolylineProps(state, tokens);
    expect(nativeLine?.coordinates).toEqual([DRIVER, DROPOFF]);
    expect(routeLineFeature({
      coordinates: nativeLine?.coordinates ?? [],
      color: nativeLine?.lineColor ?? '',
      width: nativeLine?.lineWidth ?? 0,
      dashed: nativeLine?.dashed ?? false,
      dashArray: nativeLine?.dashArray,
    }).geometry.coordinates).toEqual([
      [DRIVER.lng, DRIVER.lat],
      [DROPOFF.lng, DROPOFF.lat],
    ]);
  });

  it('keeps no line at all when the route response failed or was empty', () => {
    expect(routeStateFromResponse(null)).toEqual({ status: 'error' });
    expect(routeStateFromResponse({ polyline: [] })).toEqual({ status: 'error' });
    expect(routeStateFromResponse({ polyline: [DRIVER] }, { failed: true })).toEqual({ status: 'error' });
    expect(webRouteLine({ status: 'error' }, tokens)).toBeNull();
    expect(nativePolylineProps({ status: 'error' }, tokens)).toBeNull();
  });
});
