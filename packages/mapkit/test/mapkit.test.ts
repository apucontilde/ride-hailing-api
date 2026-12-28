import { tokens as riderTokens } from '@poc/tokens';
import { describe, expect, it } from 'vitest';
import { MAP_ATTRIBUTION, MAP_STYLE_URL, mapStyleContract, markerColors } from '../src/contract.js';
import { polylineProps, routeStateFromResponse } from '../src/route.js';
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
    expect(markerColors(riderTokens).driver).toBe(riderTokens.color.route);
    expect(markerColors(riderTokens).pickup).toBe(riderTokens.color.action);
    expect(markerColors(riderTokens).dropoff).toBe(riderTokens.color.fg);
    expect(markerColors(riderTokens).destination).toBe(riderTokens.color.fg);
    expect(markerColors(riderTokens).dropoff).not.toBe(markerColors(riderTokens).pickup);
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
});
