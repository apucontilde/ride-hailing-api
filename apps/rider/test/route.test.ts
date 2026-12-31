import { describe, expect, it } from 'vitest';
import { tokens as roleTokens } from '@poc/tokens';
import { polylineProps } from '@poc/mapkit';
import { routeStateFromApi } from '../src/features/map/route';
// routeStateFromApi wraps the shared strict routeStateFromResponse.
import { routeLineFeature, routeLinePaint } from '../src/features/map/routeGeoJson';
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

  it('keeps API geometry and marks estimates dashed', () => {
    const state = routeStateFromApi({
      polyline: [{ lat: 1, lng: 2 }, { lat: 3, lng: 4 }],
      is_estimate: true,
      snapped_waypoints: [],
    }, false);
    expect(state.status).toBe('estimate');
    const props = polylineProps(state, tokens);
    expect(props?.dashed).toBe(true);
    expect(props?.coordinates).toHaveLength(2);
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
    expect(routeLineFeature(line).geometry).toEqual({
      type: 'LineString',
      coordinates: [[2, 1], [4, 3]],
    });
    expect(routeLinePaint(line)['line-color']).toBe(roleTokens.color.route);
  });
});
