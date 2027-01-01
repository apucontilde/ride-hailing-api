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
import {
  ROUTE_LINE_CAP_ESTIMATE,
  ROUTE_LINE_CAP_SOLID,
  ROUTE_LINE_JOIN,
  polylineProps,
  routeLineLayout,
  routeLinePaint,
  routeStateFromResponse,
  toGeoJsonLine,
  type RouteResponseLike,
} from '../src/route.js';
import { webPolylineLayer, webRouteLine } from '../src/adapters/web.js';
import {
  nativePolylineLayout,
  nativePolylinePaint,
  nativePolylineProps,
  nativeRouteLine,
} from '../src/adapters/react-native.js';

const geometry = [{ lat: 9.9333, lng: -84.0833 }, { lat: 9.94, lng: -84.1 }];

// Realistic dense, multi-bend road-following geometry (hairpin + sideways bends).
const denseRoadGeometry: LatLng[] = [
  { lat: 9.93, lng: -84.08 },
  { lat: 9.9305, lng: -84.0794 },
  { lat: 9.9312, lng: -84.0787 },
  { lat: 9.9324, lng: -84.0783 },
  { lat: 9.9338, lng: -84.0786 },
  { lat: 9.9351, lng: -84.0794 },
  { lat: 9.936, lng: -84.0806 },
  { lat: 9.9364, lng: -84.0821 },
  { lat: 9.9359, lng: -84.0835 },
  { lat: 9.9348, lng: -84.0846 },
  { lat: 9.9352, lng: -84.0862 },
  { lat: 9.9368, lng: -84.0871 },
  { lat: 9.9382, lng: -84.0878 },
  { lat: 9.9394, lng: -84.0889 },
  { lat: 9.94, lng: -84.09 },
];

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
    expect(ready?.dashArray).toBeUndefined();
    expect(estimate?.dashArray).toEqual([
      Number.parseFloat(riderTokens.size.routeWidth) * 2,
      Number.parseFloat(riderTokens.size.routeWidth),
    ]);
  });

  it('applies shared round joins and solid-round vs dashed-butt caps on web and native paint', () => {
    expect(ROUTE_LINE_JOIN).toBe('round');
    expect(ROUTE_LINE_CAP_SOLID).toBe('round');
    expect(ROUTE_LINE_CAP_ESTIMATE).toBe('butt');

    const readyState = routeStateFromResponse({ polyline: geometry, is_estimate: false });
    const estimateState = routeStateFromResponse({ polyline: geometry, is_estimate: true });
    const ready = polylineProps(readyState, riderTokens);
    const estimate = polylineProps(estimateState, riderTokens);
    if (!ready || !estimate) throw new Error('expected route props');

    expect(ready).toMatchObject({ lineJoin: 'round', lineCap: 'round' });
    expect(estimate).toMatchObject({ lineJoin: 'round', lineCap: 'butt' });

    const width = Number.parseFloat(riderTokens.size.routeWidth);
    const readyLayer = webPolylineLayer(ready);
    // line-join/line-cap are MapLibre LAYOUT properties, never paint: putting
    // them in paint makes MapLibre reject the layer ("unknown property").
    expect(readyLayer.paint).toEqual({
      'line-color': riderTokens.color.route,
      'line-width': width,
    });
    expect(readyLayer.paint).not.toHaveProperty('line-join');
    expect(readyLayer.paint).not.toHaveProperty('line-cap');
    expect(readyLayer.layout).toEqual({
      'line-join': 'round',
      'line-cap': 'round',
    });
    expect(routeLinePaint(ready)).toEqual(readyLayer.paint);
    expect(routeLineLayout(ready)).toEqual(readyLayer.layout);

    const estimateLayer = webPolylineLayer(estimate);
    expect(estimateLayer.paint).toEqual({
      'line-color': riderTokens.color.route,
      'line-width': width,
      'line-dasharray': [width * 2, width],
    });
    expect(estimateLayer.layout).toEqual({
      'line-join': 'round',
      'line-cap': 'butt',
    });
    expect(routeLinePaint(estimate)).toEqual(estimateLayer.paint);

    const nativeReady = nativePolylineProps(readyState, riderTokens);
    expect(nativeReady).toMatchObject({
      lineJoin: 'round',
      lineCap: 'round',
      lineColor: riderTokens.color.route,
      lineWidth: width,
      dashed: false,
    });
    if (!nativeReady) throw new Error('expected native props');
    expect(nativePolylinePaint(nativeReady)).toEqual(readyLayer.paint);
    expect(nativePolylineLayout(nativeReady)).toEqual(readyLayer.layout);

    const nativeEstimate = nativePolylineProps(estimateState, riderTokens);
    expect(nativeEstimate).toMatchObject({ lineJoin: 'round', lineCap: 'butt', dashed: true });
    if (!nativeEstimate) throw new Error('expected native estimate props');
    expect(nativePolylinePaint(nativeEstimate)).toEqual(estimateLayer.paint);
    expect(nativePolylineLayout(nativeEstimate)).toEqual(estimateLayer.layout);

    const nativeLine = nativeRouteLine(readyState, riderTokens);
    expect(nativeLine?.paint).toEqual(readyLayer.paint);
    expect(nativeLine?.layout).toEqual(readyLayer.layout);
    expect(nativeLine?.feature.properties).toMatchObject({
      color: riderTokens.color.route,
      width,
      dashed: false,
      lineJoin: 'round',
      lineCap: 'round',
    });
    expect(nativeRouteLine(estimateState, riderTokens)?.layout['line-cap']).toBe('butt');
    expect(nativeRouteLine({ status: 'error' }, riderTokens)).toBeNull();
  });

  it('preserves dense curved road geometry verbatim in order for all adapters', () => {
    const state = routeStateFromResponse({
      polyline: denseRoadGeometry,
      is_estimate: false,
    });
    expect(state).toEqual({ status: 'ready', coordinates: denseRoadGeometry });
    if (state.status !== 'ready') return;
    expect(state.coordinates).toHaveLength(denseRoadGeometry.length);
    expect(state.coordinates).toEqual(denseRoadGeometry);

    const props = polylineProps(state, riderTokens);
    expect(props?.coordinates).toEqual(denseRoadGeometry);

    const expectedLngLat = denseRoadGeometry.map((point) => [point.lng, point.lat]);
    const feature = toGeoJsonLine(props!);
    expect(feature.geometry.coordinates).toEqual(expectedLngLat);
    expect(feature.geometry.coordinates).toHaveLength(denseRoadGeometry.length);
    expect(webRouteLine(state, riderTokens)?.feature.geometry.coordinates).toEqual(expectedLngLat);

    const native = nativeRouteLine(state, riderTokens);
    expect(native?.props.coordinates).toEqual(denseRoadGeometry);
    expect(native?.feature.geometry.coordinates).toEqual(expectedLngLat);
    expect(native?.feature.geometry.coordinates).toHaveLength(denseRoadGeometry.length);
  });

  it('rejects a dense response with one malformed bend instead of filtering a partial line', () => {
    const malformed = [
      ...denseRoadGeometry.slice(0, 6),
      { lat: Number.NaN, lng: -84.0806 },
      ...denseRoadGeometry.slice(7),
    ];
    expect(routeStateFromResponse({ polyline: malformed, is_estimate: false }))
      .toEqual({ status: 'error' });
    expect(routeStateFromResponse({ polyline: malformed, is_estimate: true }))
      .toEqual({ status: 'error' });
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
