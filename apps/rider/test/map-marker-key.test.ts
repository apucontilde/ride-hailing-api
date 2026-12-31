import { describe, expect, it } from 'vitest';
import { mapPointsCoordinateKey } from '../src/features/map/markerKeys';

describe('web map marker coordinate key', () => {
  it('stays stable across new arrays holding the same marker coordinates', () => {
    const first = [{ lat: 40.7128, lng: -74.006 }];
    const second = [{ lat: 40.7128, lng: -74.006 }];
    expect(mapPointsCoordinateKey(first)).toBe(mapPointsCoordinateKey(second));
    expect(mapPointsCoordinateKey(first)).toBe('40.7128,-74.006');

    const stopsA = [
      { lat: 40.73, lng: -73.99 },
      { lat: 40.74, lng: -73.98 },
    ];
    const stopsB = [
      { lat: 40.73, lng: -73.99 },
      { lat: 40.74, lng: -73.98 },
    ];
    expect(mapPointsCoordinateKey(stopsA)).toBe(mapPointsCoordinateKey(stopsB));
  });

  it('changes when a marker moves, is added, removed, reordered or cleared', () => {
    const base = [
      { lat: 40.73, lng: -73.99 },
      { lat: 40.74, lng: -73.98 },
    ];
    const baseKey = mapPointsCoordinateKey(base);
    expect(mapPointsCoordinateKey([
      { lat: 40.73, lng: -73.99 },
      { lat: 40.741, lng: -73.98 },
    ])).not.toBe(baseKey);
    expect(mapPointsCoordinateKey([base[0]])).not.toBe(baseKey);
    expect(mapPointsCoordinateKey([base[0], base[1], base[0]])).not.toBe(baseKey);
    expect(mapPointsCoordinateKey([base[1], base[0]])).not.toBe(baseKey);
    expect(mapPointsCoordinateKey([])).not.toBe(baseKey);
    expect(mapPointsCoordinateKey(undefined)).toBe('');
  });
});
