import { describe, expect, it } from 'vitest';
import { routeStateFromResponse } from '@poc/mapkit';
import { nativePolylineProps } from '@poc/mapkit/react-native';
import { webRouteLine } from '@poc/mapkit/web';
import { routeLineFeature } from '../src/features/trip/routeGeoJson';
import { routeTargetsForStage } from '../src/features/trip/routeTargets';
import type { RideStopSnapshot, RideSnapshot } from '../src/core/model';

const DRIVER = { lat: 9.93, lng: -84.08 };
const PICKUP = { lat: 9.94, lng: -84.07 };
const DROPOFF = { lat: 9.95, lng: -84.06 };
const STOP_1 = { lat: 9.935, lng: -84.065 };
const STOP_2 = { lat: 9.945, lng: -84.073 };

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
