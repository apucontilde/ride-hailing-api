import { describe, expect, it } from 'vitest';
import { routeStateFromResponse } from '@poc/mapkit';
import { nativePolylineProps } from '@poc/mapkit/react-native';
import { webRouteLine } from '@poc/mapkit/web';
import { routeLineFeature, routeLinePaint } from '../src/features/trip/routeGeoJson';
import { displayRouteMarkers } from '../src/features/trip/displayMarkers';
import { resolveMapDisplayPoints, resolveMapFramingPoints } from '../src/features/trip/mapTypes';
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
    expect(nativeLine).not.toBeNull();
    if (!nativeLine) return;
    expect(routeLineFeature(nativeLine).geometry.coordinates).toEqual([
      [DRIVER.lng, DRIVER.lat],
      [DROPOFF.lng, DROPOFF.lat],
    ]);
    expect(routeLinePaint(nativeLine)['line-color']).toBe(tokens.color.route);
    expect(routeLinePaint(nativeLine)['line-width']).toBe(3.5);
  });

  it('keeps no line at all when the route response failed or was empty', () => {
    expect(routeStateFromResponse(null)).toEqual({ status: 'error' });
    expect(routeStateFromResponse({ polyline: [] })).toEqual({ status: 'error' });
    expect(routeStateFromResponse({ polyline: [DRIVER] }, { failed: true })).toEqual({ status: 'error' });
    expect(webRouteLine({ status: 'error' }, tokens)).toBeNull();
    expect(nativePolylineProps({ status: 'error' }, tokens)).toBeNull();
  });
});

describe('driver route geometry rendering (curved/dense road polylines)', () => {
  // Multi-bend reference geometry that includes a bend outside the endpoint
  // bounding box so framing must include every API point, not just endpoints.
  const DENSE_CURVED = [
    PICKUP,
    { lat: 9.9405, lng: -84.0692 },
    { lat: 9.941, lng: -84.0683 },
    { lat: 9.9414, lng: -84.0671 },
    STOP_1,
    { lat: 9.9362, lng: -84.0664 },
    { lat: 9.9378, lng: -84.0682 },
    { lat: 9.9389, lng: -84.0698 },
    STOP_2,
    { lat: 9.9458, lng: -84.0726 },
    { lat: 9.9467, lng: -84.0708 },
    { lat: 9.948, lng: -84.0672 },
    { lat: 9.9489, lng: -84.0631 },
    { lat: 9.9494, lng: -84.0612 },
    DROPOFF,
  ];
  const EXPECTED_LNG_LAT: ReadonlyArray<readonly [number, number]> = DENSE_CURVED.map(
    (point) => [point.lng, point.lat] as const,
  );

  it('renders the dense multi-bend API polyline verbatim on web and native', () => {
    const state = routeStateFromResponse({
      polyline: DENSE_CURVED,
      is_estimate: false,
    });
    expect(state).toEqual({ status: 'ready', coordinates: DENSE_CURVED });
    if (state.status !== 'ready') return;

    const webLine = webRouteLine(state, tokens);
    expect(webLine?.props.coordinates).toEqual(DENSE_CURVED);
    expect(webLine?.props.dashed).toBe(false);
    expect(webLine?.feature.geometry.coordinates).toEqual(EXPECTED_LNG_LAT);
    expect(webLine?.feature.geometry.coordinates).toHaveLength(DENSE_CURVED.length);
    expect(webLine?.layer.paint).toMatchObject({
      'line-color': tokens.color.route,
      'line-width': 3.5,
    });
    expect(webLine?.layer.paint['line-dasharray']).toBeUndefined();

    const nativeLine = nativePolylineProps(state, tokens);
    expect(nativeLine?.coordinates).toEqual(DENSE_CURVED);
    expect(nativeLine?.dashed).toBe(false);
    if (!nativeLine) return;
    expect(nativeLine.coordinates).toHaveLength(DENSE_CURVED.length);
    expect(routeLineFeature(nativeLine).geometry.coordinates).toEqual(EXPECTED_LNG_LAT);
    expect(routeLinePaint(nativeLine)).toMatchObject({
      'line-color': tokens.color.route,
      'line-width': 3.5,
    });
    expect(routeLinePaint(nativeLine)['line-dasharray']).toBeUndefined();
  });

  it('keeps estimate geometry verbatim and dashed on web and native', () => {
    const state = routeStateFromResponse({
      polyline: DENSE_CURVED,
      is_estimate: true,
    });
    expect(state).toEqual({ status: 'estimate', coordinates: DENSE_CURVED });
    if (state.status !== 'estimate') return;

    const webLine = webRouteLine(state, tokens);
    expect(webLine?.props.dashed).toBe(true);
    expect(webLine?.feature.geometry.coordinates).toEqual(EXPECTED_LNG_LAT);
    expect(webLine?.layer.paint['line-dasharray']).toEqual(webLine?.props.dashArray);
    expect(webLine?.layer.paint['line-dasharray']?.length).toBe(2);

    const nativeLine = nativePolylineProps(state, tokens);
    expect(nativeLine?.dashed).toBe(true);
    expect(nativeLine?.coordinates).toEqual(DENSE_CURVED);
    if (!nativeLine) return;
    expect(routeLineFeature(nativeLine).geometry.coordinates).toEqual(EXPECTED_LNG_LAT);
    expect(routeLinePaint(nativeLine)['line-dasharray']).toEqual([...nativeLine.dashArray ?? []]);
    expect(nativeLine.dashArray?.length).toBe(2);
  });

  it('adopts the shared mapkit join/cap paint values end-to-end once rider stage 01 exposes them', () => {
    const readyState = routeStateFromResponse({
      polyline: DENSE_CURVED,
      is_estimate: false,
    });
    const estimateState = routeStateFromResponse({
      polyline: DENSE_CURVED,
      is_estimate: true,
    });
    const readyWeb = webRouteLine(readyState, tokens);
    const estimateWeb = webRouteLine(estimateState, tokens);
    const readyNative = nativePolylineProps(readyState, tokens);
    const estimateNative = nativePolylineProps(estimateState, tokens);
    expect(readyWeb).not.toBeNull();
    expect(estimateWeb).not.toBeNull();
    expect(readyNative).not.toBeNull();
    expect(estimateNative).not.toBeNull();
    if (!readyWeb || !estimateWeb || !readyNative || !estimateNative) return;

    // Until the shared mapkit paint contract lands, the installed shared
    // builders do not expose join/cap fields. When they do, the driver adapters
    // must carry ready=round/round and estimate=round/butt without any edit.
    const sharedReady = readyNative as typeof readyNative & {
      readonly lineJoin?: string;
      readonly lineCap?: string;
    };
    const sharedEstimate = estimateNative as typeof estimateNative & {
      readonly lineJoin?: string;
      readonly lineCap?: string;
    };
    if (sharedReady.lineJoin !== undefined || sharedReady.lineCap !== undefined) {
      expect(sharedReady.lineJoin).toBe('round');
      expect(sharedReady.lineCap).toBe('round');
      expect(routeLinePaint(readyNative)).toMatchObject({
        'line-join': 'round',
        'line-cap': 'round',
      });
    }
    if (sharedEstimate.lineJoin !== undefined || sharedEstimate.lineCap !== undefined) {
      expect(sharedEstimate.lineJoin).toBe('round');
      expect(sharedEstimate.lineCap).toBe('butt');
      expect(routeLinePaint(estimateNative)).toMatchObject({
        'line-join': 'round',
        'line-cap': 'butt',
      });
    }
    const webReadyPaint = readyWeb.layer.paint as unknown as Readonly<Record<string, unknown>>;
    if ('line-join' in webReadyPaint || 'line-cap' in webReadyPaint) {
      expect(webReadyPaint['line-join']).toBe('round');
      expect(webReadyPaint['line-cap']).toBe('round');
    }
    const webEstimatePaint = estimateWeb.layer.paint as unknown as Readonly<Record<string, unknown>>;
    if ('line-join' in webEstimatePaint || 'line-cap' in webEstimatePaint) {
      expect(webEstimatePaint['line-join']).toBe('round');
      expect(webEstimatePaint['line-cap']).toBe('butt');
    }
  });

  it('forwards the shared join/cap paint fields to native MapLibre paint without local rules', () => {
    const state = routeStateFromResponse({
      polyline: DENSE_CURVED,
      is_estimate: false,
    });
    const base = nativePolylineProps(state, tokens);
    expect(base).not.toBeNull();
    if (!base) return;
    // Rider stage 01 extends NativePolylineProps with shared lineJoin/lineCap.
    // The driver bridge must carry those shared values through verbatim.
    const sharedReady = { ...base, lineJoin: 'round', lineCap: 'round' } as typeof base;
    expect(routeLinePaint(sharedReady)).toMatchObject({
      'line-color': tokens.color.route,
      'line-width': 3.5,
      'line-join': 'round',
      'line-cap': 'round',
    });
    const estimate = nativePolylineProps(
      routeStateFromResponse({ polyline: DENSE_CURVED, is_estimate: true }),
      tokens,
    );
    expect(estimate).not.toBeNull();
    if (!estimate) return;
    const sharedEstimate = { ...estimate, lineJoin: 'round', lineCap: 'butt' } as typeof estimate;
    const estimatePaint = routeLinePaint(sharedEstimate);
    expect(estimatePaint['line-join']).toBe('round');
    expect(estimatePaint['line-cap']).toBe('butt');
    expect(estimatePaint['line-dasharray']).toEqual([...estimate.dashArray ?? []]);
  });

  it('passes through ordered pending stops, drops passed stops, and never duplicates the destination', () => {
    const passedStop = stop(3, { lat: 9.9462, lng: -84.0712 }, {
      status: 'passed',
      passed_at: '2026-12-30T10:00:00Z',
    });
    const rideWithStops = ride({
      stops: [
        stop(2, STOP_2, { address: 'Stop two' }),
        stop(1, STOP_1, { address: 'Stop one' }),
        passedStop,
        stop(4, DROPOFF, { kind: 'destination' }),
      ],
    });
    const target = routeTargetsForStage('in_progress', DRIVER, rideWithStops);
    expect(target?.waypoints).toEqual([STOP_1, STOP_2, DROPOFF]);
    expect(target?.waypoints.filter((point) => point.lat === DROPOFF.lat && point.lng === DROPOFF.lng))
      .toHaveLength(1);

    const markers = displayRouteMarkers(rideWithStops, { status: 'ready' });
    expect(markers.stops.map((item) => item.sequence)).toEqual([1, 2]);
    expect(markers.stops).not.toContainEqual(expect.objectContaining({ sequence: 3 }));

    const state = routeStateFromResponse({ polyline: DENSE_CURVED, is_estimate: false });
    if (state.status !== 'ready') return;
    expect(webRouteLine(state, tokens)?.feature.geometry.coordinates).toEqual(EXPECTED_LNG_LAT);
    const stopOneIndex = DENSE_CURVED.findIndex((p) => p.lat === STOP_1.lat && p.lng === STOP_1.lng);
    const stopTwoIndex = DENSE_CURVED.findIndex((p) => p.lat === STOP_2.lat && p.lng === STOP_2.lng);
    const dropoffIndex = DENSE_CURVED.findIndex((p) => p.lat === DROPOFF.lat && p.lng === DROPOFF.lng);
    expect(stopOneIndex).toBeGreaterThan(0);
    expect(stopTwoIndex).toBeGreaterThan(stopOneIndex);
    expect(dropoffIndex).toBeGreaterThan(stopTwoIndex);
    expect(DENSE_CURVED.filter((p) => p.lat === DROPOFF.lat && p.lng === DROPOFF.lng)).toHaveLength(1);

    // After the stop is passed, the next route target/geometry drops it.
    const afterPassRide = ride({
      stops: [
        passedStop,
        stop(2, STOP_2),
        stop(1, STOP_1),
        stop(4, DROPOFF, { kind: 'destination' }),
      ],
    });
    const afterPassTarget = routeTargetsForStage('in_progress', DRIVER, afterPassRide);
    expect(afterPassTarget?.waypoints).toEqual([STOP_1, STOP_2, DROPOFF]);
    const afterPassPolyline = DENSE_CURVED.filter(
      (p) => p.lat !== passedStop.lat || p.lng !== passedStop.lng,
    );
    expect(routeStateFromResponse({ polyline: afterPassPolyline, is_estimate: false }))
      .toEqual({ status: 'ready', coordinates: afterPassPolyline });
    expect(webRouteLine({ status: 'ready', coordinates: afterPassPolyline }, tokens)
      ?.feature.geometry.coordinates)
      .not.toContainEqual([passedStop.lng, passedStop.lat]);
  });

  it('frames every curved route bend plus pending stops and destination once', () => {
    const pendingStops = [
      stop(1, STOP_1),
      stop(2, STOP_2),
    ];
    const passedStop = stop(3, { lat: 9.9462, lng: -84.0712 }, { status: 'passed' });
    const rideWithStops = ride({
      stops: [...pendingStops, passedStop, stop(4, DROPOFF, { kind: 'destination' })],
    });
    const markers = displayRouteMarkers(rideWithStops, { status: 'ready' });
    const display = resolveMapDisplayPoints(
      { status: 'ready' },
      rideWithStops.pickup,
      rideWithStops.dropoff,
      markers.stops,
    );
    const framing = resolveMapFramingPoints(
      { status: 'ready', coordinates: DENSE_CURVED },
      display,
    );
    for (const point of DENSE_CURVED) {
      expect(framing).toContainEqual(point);
    }
    for (const pending of markers.stops) {
      expect(framing).toContainEqual({ lat: pending.lat, lng: pending.lng });
    }
    expect(framing).toContainEqual(DROPOFF);
    expect(framing.filter((p) => p.lat === DROPOFF.lat && p.lng === DROPOFF.lng)).toHaveLength(1);
    expect(framing).not.toContainEqual({ lat: passedStop.lat, lng: passedStop.lng });
    // Bends outside the pickup/dropoff bounding box participate in framing.
    const bend = DENSE_CURVED[3]!;
    expect(framing).toContainEqual(bend);
  });

  it('never draws a route line for a failed/outage or empty response', () => {
    const outage = routeStateFromResponse(
      { polyline: DENSE_CURVED, is_estimate: false },
      { failed: true },
    );
    expect(outage).toEqual({ status: 'error' });
    expect(webRouteLine(outage, tokens)).toBeNull();
    expect(nativePolylineProps(outage, tokens)).toBeNull();
    expect(webRouteLine({ status: 'error' }, tokens)).toBeNull();
    expect(nativePolylineProps({ status: 'error' }, tokens)).toBeNull();
  });
});
