import { describe, expect, it } from 'vitest';
import {
  displayPointForRoute,
  isRawEstimateRoute,
  isValidSnapPair,
  snappedOrRaw,
  snappedPoint,
  type SnapPair,
} from '../src/snapped.js';
import {
  displayPointForRoute as displayPointFromBarrel,
  isRawEstimateRoute as rawEstimateFromBarrel,
  isValidSnapPair as validFromBarrel,
  snappedOrRaw as snappedOrRawFromBarrel,
  snappedPoint as snappedPointFromBarrel,
} from '../src/index.js';

const ORIGINAL = {
  lat: 9.93,
  lng: -84.08,
  label: 'Pickup Plaza',
  address: '123 Calle 1',
  id: 'stop-1',
  heading: 42,
  providerId: 'prov-1',
  kind: 'stop',
  sequence: 2,
  status: 'pending' as const,
  passed_at: null,
};

describe('shared snapped-coordinate contract', () => {
  it('exports every snapped helper from the package barrel', () => {
    expect(validFromBarrel).toBe(isValidSnapPair);
    expect(snappedPointFromBarrel).toBe(snappedPoint);
    expect(snappedOrRawFromBarrel).toBe(snappedOrRaw);
    expect(displayPointFromBarrel).toBe(displayPointForRoute);
    expect(rawEstimateFromBarrel).toBe(isRawEstimateRoute);
  });

  it('accepts only complete, finite, in-range, non-placeholder snap pairs', () => {
    expect(isValidSnapPair({ snappedLat: 9.931, snappedLng: -84.079 })).toBe(true);
    expect(isValidSnapPair({ snappedLat: 90, snappedLng: 180 })).toBe(true);
    expect(isValidSnapPair({ snappedLat: -90, snappedLng: -180 })).toBe(true);
    const invalid: Array<SnapPair | null | undefined> = [
      undefined,
      null,
      {},
      { snappedLat: 9.931 },
      { snappedLng: -84.079 },
      { snappedLat: 0, snappedLng: 0 },
      { snappedLat: -0, snappedLng: 0 },
      { snappedLat: Number.NaN, snappedLng: -84.079 },
      { snappedLat: 9.931, snappedLng: Number.NaN },
      { snappedLat: Number.POSITIVE_INFINITY, snappedLng: -84.079 },
      { snappedLat: 9.931, snappedLng: Number.NEGATIVE_INFINITY },
      { snappedLat: 90.001, snappedLng: -84.079 },
      { snappedLat: -90.001, snappedLng: -84.079 },
      { snappedLat: 9.931, snappedLng: 180.001 },
      { snappedLat: 9.931, snappedLng: -180.001 },
      { snappedLat: '9.931', snappedLng: -84.079 } as unknown as SnapPair,
      { snappedLat: 9.931, snappedLng: '-84.079' } as unknown as SnapPair,
    ];
    for (const pair of invalid) {
      expect(isValidSnapPair(pair)).toBe(false);
      expect(snappedPoint(pair)).toBeUndefined();
    }
    expect(snappedPoint({ snappedLat: 9.931, snappedLng: -84.079 }))
      .toEqual({ lat: 9.931, lng: -84.079 });
  });

  it('returns every original field with snapped coordinates or the original unchanged', () => {
    const resolved = snappedOrRaw(ORIGINAL, { snappedLat: 9.935, snappedLng: -84.075 });
    expect(resolved).toEqual({ ...ORIGINAL, lat: 9.935, lng: -84.075 });
    expect(resolved).not.toBe(ORIGINAL);
    expect(resolved).toMatchObject({
      label: 'Pickup Plaza',
      address: '123 Calle 1',
      id: 'stop-1',
      heading: 42,
      providerId: 'prov-1',
      kind: 'stop',
      sequence: 2,
      status: 'pending',
      passed_at: null,
    });

    const raw = snappedOrRaw(ORIGINAL, undefined);
    expect(raw).toBe(ORIGINAL);
    expect(snappedOrRaw(ORIGINAL, null)).toBe(ORIGINAL);
    expect(snappedOrRaw(ORIGINAL, { snappedLat: 9.935 })).toBe(ORIGINAL);
    expect(snappedOrRaw(ORIGINAL, { snappedLat: 0, snappedLng: 0 })).toBe(ORIGINAL);
    expect(snappedOrRaw(ORIGINAL, { snappedLat: Number.NaN, snappedLng: -84.075 }))
      .toBe(ORIGINAL);
    expect(snappedOrRaw(ORIGINAL, { snappedLat: 91, snappedLng: -84.075 })).toBe(ORIGINAL);
  });

  it('forces raw coordinates for raw-pin estimate routes and keeps authoritative snaps otherwise', () => {
    const snapped = { snappedLat: 9.935, snappedLng: -84.075 };
    expect(isRawEstimateRoute({ status: 'estimate' })).toBe(true);
    expect(isRawEstimateRoute({ status: 'ready' })).toBe(false);
    expect(isRawEstimateRoute({ status: 'error' })).toBe(false);
    expect(isRawEstimateRoute(null)).toBe(false);

    const estimate = displayPointForRoute(ORIGINAL, snapped, { status: 'estimate' });
    expect(estimate).toBe(ORIGINAL);

    expect(displayPointForRoute(ORIGINAL, snapped, { status: 'ready' }))
      .toEqual({ ...ORIGINAL, lat: 9.935, lng: -84.075 });
    // A failed/absent route line does not invalidate persisted snapped endpoints.
    expect(displayPointForRoute(ORIGINAL, snapped, { status: 'error' }))
      .toEqual({ ...ORIGINAL, lat: 9.935, lng: -84.075 });
    expect(displayPointForRoute(ORIGINAL, snapped, null))
      .toEqual({ ...ORIGINAL, lat: 9.935, lng: -84.075 });
    expect(displayPointForRoute(ORIGINAL, { snappedLat: 0, snappedLng: 0 }, { status: 'ready' }))
      .toBe(ORIGINAL);
    expect(displayPointForRoute(ORIGINAL, snapped, null)).toMatchObject({ label: ORIGINAL.label });
  });
});
