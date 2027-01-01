import { describe, expect, it } from 'vitest';
import { tokens as roleTokens } from '@poc/tokens';
import { polylineProps, routeLinePaint, toGeoJsonLine } from '@poc/mapkit';
import { webPolylineLayer, webRouteLine } from '@poc/mapkit/web';
import { routeStateFromApi } from '../src/features/map/route';
// routeStateFromApi wraps the shared strict routeStateFromResponse.
import { mapKitTokens } from '../src/features/map/tokens';
import type { UiTheme } from '@poc/ui';

const tokens = mapKitTokens({
  color: {
    route: roleTokens.color.route,
    action: roleTokens.color.action,
    actionInk: roleTokens.color.actionInk,
    surface: roleTokens.color.surface,
    mapBg: roleTokens.color.mapBg,
    mapGrid: roleTokens.color.mapGrid,
  },
  size: { routeWidth: 3.5 },
  duration: { normal: '240ms' },
  easing: 'ease-out',
} as unknown as UiTheme);

describe('route honesty', () => {
  it('maps a failed route to error with no polyline props', () => {
    const state = routeStateFromApi({
      polyline: [{ lat: 1, lng: 2 }],
      snapped_waypoints: [],
    }, true);
    expect(state).toEqual({ status: 'error' });
    expect(polylineProps(state, tokens)).toBeNull();
  });

  it('keeps API geometry and marks estimates dashed with butt caps behind the banner', () => {
    const rawGeometry = [{ lat: 1, lng: 2 }, { lat: 3, lng: 4 }];
    const state = routeStateFromApi({
      polyline: rawGeometry,
      is_estimate: true,
      snapped_waypoints: [],
    }, false);
    expect(state.status).toBe('estimate');
    expect(state.status === 'error' ? [] : state.coordinates).toEqual(rawGeometry);
    const props = polylineProps(state, tokens);
    expect(props?.dashed).toBe(true);
    expect(props?.lineJoin).toBe('round');
    expect(props?.lineCap).toBe('butt');
    expect(props?.coordinates).toEqual(rawGeometry);
    if (!props) return;
    const layer = webPolylineLayer(props);
    expect(layer.layout['line-join']).toBe('round');
    expect(layer.layout['line-cap']).toBe('butt');
    expect(layer.paint['line-dasharray']).toEqual([
      Number.parseFloat(roleTokens.size.routeWidth) * 2,
      Number.parseFloat(roleTokens.size.routeWidth),
    ]);
    const feature = webRouteLine(state, tokens)?.feature;
    expect(feature?.geometry.coordinates).toEqual(rawGeometry.map((point) => [point.lng, point.lat]));
  });

  it('treats an empty or one-point polyline as an error, never a straight line', () => {
    expect(routeStateFromApi({ polyline: [], snapped_waypoints: [] }, false))
      .toEqual({ status: 'error' });
    expect(routeStateFromApi({ polyline: [{ lat: 1, lng: 2 }], snapped_waypoints: [] }, false))
      .toEqual({ status: 'error' });
  });

  it('rejects a malformed 200 payload as a whole instead of filtering a partial line', () => {
    expect(routeStateFromApi({
      polyline: [{ lat: 1, lng: 2 }, { lat: undefined, lng: 2 }, { lat: 3, lng: 4 }],
      snapped_waypoints: [],
    }, false)).toEqual({ status: 'error' });
    expect(routeStateFromApi({
      polyline: [{ lat: 1, lng: 2 }, { lat: Number.NaN, lng: 4 }],
      snapped_waypoints: [],
    }, false)).toEqual({ status: 'error' });
    expect(routeStateFromApi({
      polyline: [{ lat: 1, lng: 2 }, { lat: 91, lng: 4 }],
      snapped_waypoints: [],
    }, false)).toEqual({ status: 'error' });
    expect(routeStateFromApi({ snapped_waypoints: [] }, false)).toEqual({ status: 'error' });
  });

  it('keeps route honesty independent of additive snapped_waypoints', () => {
    const response = {
      polyline: [{ lat: 1, lng: 2 }, { lat: 3, lng: 4 }],
      is_estimate: false,
      snapped_waypoints: [
        {
          raw_lat: 1,
          raw_lng: 2,
          snapped_lat: 1.001,
          snapped_lng: 2.001,
        },
      ],
    };
    const ready = routeStateFromApi(
      response as unknown as Parameters<typeof routeStateFromApi>[0],
      false,
    );
    expect(ready).toEqual({
      status: 'ready',
      coordinates: [{ lat: 1, lng: 2 }, { lat: 3, lng: 4 }],
    });
    const failed = routeStateFromApi(
      response as unknown as Parameters<typeof routeStateFromApi>[0],
      true,
    );
    expect(failed).toEqual({ status: 'error' });
    expect(polylineProps(failed, tokens)).toBeNull();
  });

  it('preserves dense curved API geometry verbatim through ordered stops', () => {
    const pickup = { lat: 40.7132, lng: -74.0058 };
    const stop1 = { lat: 40.73, lng: -73.99 };
    const stop2 = { lat: 40.741, lng: -73.962 };
    const dropoff = { lat: 40.7584, lng: -73.986 };
    const legBends = (from: { lat: number; lng: number }, to: { lat: number; lng: number }) => {
      const dLat = to.lat - from.lat;
      const dLng = to.lng - from.lng;
      const length = Math.hypot(dLat, dLng);
      const perpLat = -dLng / length;
      const perpLng = dLat / length;
      return [0.2, 0.45, 0.7].map((t, index) => {
        const offset = (index % 2 === 0 ? 1 : -1) * 0.0006;
        return {
          lat: Number((from.lat + dLat * t + perpLat * offset).toFixed(7)),
          lng: Number((from.lng + dLng * t + perpLng * offset).toFixed(7)),
        };
      });
    };
    const polyline = [
      pickup,
      ...legBends(pickup, stop1),
      stop1,
      ...legBends(stop1, stop2),
      stop2,
      ...legBends(stop2, dropoff),
      dropoff,
    ];
    const state = routeStateFromApi({
      polyline,
      is_estimate: false,
      snapped_waypoints: [],
    }, false);
    expect(state).toEqual({ status: 'ready', coordinates: polyline });
    if (state.status === 'error') return;
    expect(state.coordinates).toHaveLength(polyline.length);
    expect(state.coordinates).toEqual(polyline);

    const stopIndex = (target: { lat: number; lng: number }) =>
      state.coordinates.findIndex((point) => point.lat === target.lat && point.lng === target.lng);
    expect(stopIndex(pickup)).toBe(0);
    expect(stopIndex(stop1)).toBeGreaterThan(stopIndex(pickup));
    expect(stopIndex(stop2)).toBeGreaterThan(stopIndex(stop1));
    expect(stopIndex(dropoff)).toBe(polyline.length - 1);
    expect(stopIndex(stop1) - stopIndex(pickup)).toBeGreaterThan(1);
    expect(stopIndex(stop2) - stopIndex(stop1)).toBeGreaterThan(1);
    expect(stopIndex(dropoff) - stopIndex(stop2)).toBeGreaterThan(1);

    const props = polylineProps(state, tokens);
    expect(props?.coordinates).toEqual(polyline);
    if (!props) return;
    const feature = toGeoJsonLine(props);
    expect(feature.geometry.coordinates).toEqual(
      polyline.map((point) => [point.lng, point.lat]),
    );
    expect(feature.geometry.coordinates).toHaveLength(polyline.length);
    const web = webRouteLine(state, tokens);
    expect(web?.props.coordinates).toEqual(polyline);
    expect(web?.feature.geometry.coordinates).toEqual(feature.geometry.coordinates);
    expect(web?.layer.layout['line-join']).toBe('round');
    expect(web?.layer.layout['line-cap']).toBe('round');
    expect(web?.layer.paint['line-dasharray']).toBeUndefined();
  });

  it('keeps repeated interior points and bend order without dedupe or smoothing', () => {
    const polyline = [
      { lat: 9.93, lng: -84.08 },
      { lat: 9.931, lng: -84.079 },
      { lat: 9.931, lng: -84.079 },
      { lat: 9.932, lng: -84.081 },
      { lat: 9.94, lng: -84.1 },
    ];
    const state = routeStateFromApi({
      polyline,
      is_estimate: false,
      snapped_waypoints: [],
    }, false);
    expect(state).toEqual({ status: 'ready', coordinates: polyline });
    if (state.status === 'error') return;
    expect(polylineProps(state, tokens)?.coordinates).toEqual(polyline);
    expect(toGeoJsonLine(polylineProps(state, tokens)!).geometry.coordinates).toEqual(
      polyline.map((point) => [point.lng, point.lat]),
    );
  });

  it('outage keeps error state with no line and no retry synthesis', () => {
    const failed = routeStateFromApi(null, true);
    expect(failed).toEqual({ status: 'error' });
    expect(polylineProps(failed, tokens)).toBeNull();
    expect(webRouteLine(failed, tokens)).toBeNull();
  });

  it('packages the same coordinates into GeoJSON with token paint', () => {
    const line = polylineProps(
      routeStateFromApi({
        polyline: [{ lat: 1, lng: 2 }, { lat: 3, lng: 4 }],
        snapped_waypoints: [],
      }, false),
      tokens,
    );
    expect(line).not.toBeNull();
    if (!line) return;
    expect(toGeoJsonLine(line).geometry).toEqual({
      type: 'LineString',
      coordinates: [[2, 1], [4, 3]],
    });
    const paint = routeLinePaint(line);
    expect(paint['line-color']).toBe(roleTokens.color.route);
    expect(paint['line-width']).toBe(Number.parseFloat(roleTokens.size.routeWidth));
    expect(webPolylineLayer(line).paint).toEqual(paint);
    expect(webPolylineLayer(line).layout).toEqual({
      'line-join': 'round',
      'line-cap': 'round',
    });
  });
});
