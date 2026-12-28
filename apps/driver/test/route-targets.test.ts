import { describe, expect, it } from 'vitest';
import { routeStateFromResponse } from '@poc/mapkit';
import { nativePolylineProps } from '@poc/mapkit/react-native';
import { webRouteLine } from '@poc/mapkit/web';
import { routeLineFeature } from '../src/features/trip/routeGeoJson';
import { routeEndpointsForStage } from '../src/features/trip/routeTargets';

const DRIVER = { lat: 9.93, lng: -84.08 };
const PICKUP = { lat: 9.94, lng: -84.07 };
const DROPOFF = { lat: 9.95, lng: -84.06 };
const RIDE = { pickup: PICKUP, dropoff: DROPOFF };
const OFFER = { pickup: PICKUP, dropoff: DROPOFF };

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

describe('driver route endpoints by stage', () => {
  it('uses driver → dropoff while a trip is in progress', () => {
    expect(routeEndpointsForStage('in_progress', DRIVER, RIDE, OFFER)).toEqual({
      from: DRIVER,
      to: DROPOFF,
    });
  });

  it('keeps enroute and arrived on driver → pickup', () => {
    expect(routeEndpointsForStage('enroute', DRIVER, RIDE, OFFER)).toEqual({
      from: DRIVER,
      to: PICKUP,
    });
    expect(routeEndpointsForStage('arrived', DRIVER, RIDE, OFFER)).toEqual({
      from: DRIVER,
      to: PICKUP,
    });
  });

  it('never fabricates an origin from pickup/offer when the driver fix is missing or invalid', () => {
    expect(routeEndpointsForStage('in_progress', undefined, RIDE, OFFER)).toBeUndefined();
    expect(routeEndpointsForStage('enroute', undefined, RIDE, OFFER)).toBeUndefined();
    expect(routeEndpointsForStage('arrived', null, RIDE, OFFER)).toBeUndefined();
    expect(routeEndpointsForStage('in_progress', { lat: 0, lng: 0 }, RIDE, OFFER)).toBeUndefined();
    expect(routeEndpointsForStage('in_progress', { lat: Number.NaN, lng: -84.08 }, RIDE, OFFER)).toBeUndefined();
  });

  it('leaves the target unset when the stage destination is missing or invalid', () => {
    expect(routeEndpointsForStage('in_progress', DRIVER, { pickup: PICKUP })).toBeUndefined();
    expect(routeEndpointsForStage('enroute', DRIVER, { dropoff: DROPOFF })).toBeUndefined();
    expect(routeEndpointsForStage('in_progress', DRIVER, null, null)).toBeUndefined();
    expect(routeEndpointsForStage('in_progress', DRIVER, RIDE, null)).toEqual({ from: DRIVER, to: DROPOFF });
  });

  it('keeps the pre-trip offer preview on driver → dropoff when a valid fix exists', () => {
    expect(routeEndpointsForStage('none', DRIVER, null, OFFER)).toEqual({
      from: DRIVER,
      to: DROPOFF,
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
