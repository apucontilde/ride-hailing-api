import { tokens as riderTokens } from '@poc/tokens';
import { describe, expect, it } from 'vitest';
import {
  MAP_ATTRIBUTION,
  MAP_STYLE_URL,
  mapStyleContract,
  markerColors,
  type LatLng,
} from '../src/contract.js';
import * as routeModule from '../src/route.js';
import { polylineProps, routeStateFromResponse, type RouteResponseLike } from '../src/route.js';
import { webRouteLine } from '../src/adapters/web.js';
import { nativePolylineProps } from '../src/adapters/react-native.js';

const geometry = [{ lat: 9.9333, lng: -84.0833 }, { lat: 9.94, lng: -84.1 }];

describe('shared map contract', () => {
  it('uses the hosted road-detail style with visible attribution and token colors', () => {
    const contract = mapStyleContract(riderTokens);
    expect(contract.styleUrl).toBe(MAP_STYLE_URL);
    expect(contract.styleUrl).toBe('https://tiles.openfreemap.org/styles/positron');
    expect(contract.attribution.visible).toBe(true);
    expect(contract.attribution.notice).toBe(MAP_ATTRIBUTION);
    expect(contract.colors.background).toBe(riderTokens.color.mapBg);
    expect(markerColors(riderTokens).vehicle).toBe(riderTokens.color.route);
    expect(markerColors(riderTokens).pickup).toBe(riderTokens.color.action);
    expect(markerColors(riderTokens).destination).toBe(riderTokens.color.fg);
    expect(markerColors(riderTokens).destination).not.toBe(markerColors(riderTokens).pickup);
  });

  it('never draws a line on error', () => {
    const state = routeStateFromResponse({ polyline: geometry, is_estimate: false }, { failed: true });
    expect(state).toEqual({ status: 'error' });
    expect(polylineProps(state, riderTokens)).toBeNull();
    expect(webRouteLine(state, riderTokens)).toBeNull();
    expect(nativePolylineProps(state, riderTokens)).toBeNull();
  });

  it('is solid when ready and dashed when the API flags an estimate', () => {
    const ready = polylineProps(routeStateFromResponse({ polyline: geometry }), riderTokens);
    const estimate = polylineProps(
      routeStateFromResponse({ polyline: geometry, is_estimate: true }),
      riderTokens,
    );
    expect(ready?.dashed).toBe(false);
    expect(ready?.color).toBe(riderTokens.color.route);
    expect(ready?.width).toBe(Number.parseFloat(riderTokens.size.routeWidth));
    expect(estimate?.dashed).toBe(true);
    expect(estimate?.dashArray?.length).toBe(2);
    expect(webRouteLine(routeStateFromResponse({ polyline: geometry }), riderTokens)?.layer.type)
      .toBe('line');
  });

  it('rejects malformed, short, non-finite, and out-of-range route responses', () => {
    const valid = geometry[0]!;
    const cases: Array<RouteResponseLike | null | undefined> = [
      undefined,
      null,
      {},
      { polyline: null as unknown as LatLng[] },
      { polyline: 'not-an-array' as unknown as LatLng[] },
      { polyline: [] },
      { polyline: [valid] },
      { polyline: [valid, { lat: Number.NaN, lng: -84.1 }] },
      { polyline: [valid, { lat: 9.94, lng: Number.POSITIVE_INFINITY }] },
      { polyline: [valid, { lat: 91, lng: -84.1 }] },
      { polyline: [valid, { lat: -91, lng: -84.1 }] },
      { polyline: [valid, { lat: 9.94, lng: 181 }] },
      { polyline: [valid, { lat: 9.94, lng: -181 }] },
      { polyline: [valid, null as unknown as LatLng] },
      { polyline: [valid, {} as LatLng] },
      { polyline: [valid, { lat: '9.94', lng: -84.1 } as unknown as LatLng] },
    ];
    for (const response of cases) {
      expect(routeStateFromResponse(response)).toEqual({ status: 'error' });
    }
  });

  it('never exports or computes a client-side road snap from route geometry', () => {
    expect('snapPickupToRoad' in routeModule).toBe(false);
    const ready = routeStateFromResponse({
      polyline: [
        { lat: 9.93, lng: -84.08 },
        { lat: 9.931, lng: -84.079 },
        { lat: 9.936, lng: -84.077 },
        { lat: 9.94, lng: -84.1 },
      ],
    });
    // Route geometry is rendered exactly as the API sent it.
    expect(ready).toEqual({
      status: 'ready',
      coordinates: [
        { lat: 9.93, lng: -84.08 },
        { lat: 9.931, lng: -84.079 },
        { lat: 9.936, lng: -84.077 },
        { lat: 9.94, lng: -84.1 },
      ],
    });
  });

  it('accepts the API zero-length degenerate two-point polyline contract', () => {
    const point = { lat: 9.9333, lng: -84.0833 };
    const zeroLengthApiResponse = {
      polyline: [point, point],
      is_estimate: false,
      total_distance_m: 0,
      total_duration_s: 0,
      total_ascent_m: 0,
      total_descent_m: 0,
      elevation_aware: false,
    };
    const ready = routeStateFromResponse(zeroLengthApiResponse);
    expect(ready).toEqual({ status: 'ready', coordinates: [point, point] });
    expect(polylineProps(ready, riderTokens)?.coordinates).toEqual([point, point]);

    const estimate = routeStateFromResponse({ ...zeroLengthApiResponse, is_estimate: true });
    expect(estimate).toEqual({ status: 'estimate', coordinates: [point, point] });
    expect(polylineProps(estimate, riderTokens)?.dashed).toBe(true);
    // A one-point polyline is still rejected (the API emits [p,p] instead).
    expect(routeStateFromResponse({ ...zeroLengthApiResponse, polyline: [point] }))
      .toEqual({ status: 'error' });
  });

  it('keeps estimate semantics for strictly valid geometry and never synthesizes a line', () => {
    const estimate = routeStateFromResponse({ polyline: geometry, is_estimate: true });
    expect(estimate).toEqual({ status: 'estimate', coordinates: geometry });
    expect(polylineProps(estimate, riderTokens)?.dashed).toBe(true);

    const ready = routeStateFromResponse({ polyline: geometry, is_estimate: false });
    expect(ready).toEqual({ status: 'ready', coordinates: geometry });

    expect(
      routeStateFromResponse({ polyline: geometry, is_estimate: true }, { failed: true }),
    ).toEqual({ status: 'error' });
    expect(routeStateFromResponse({ polyline: geometry, is_estimate: true }, { failed: false }))
      .toEqual({ status: 'estimate', coordinates: geometry });
  });
});
