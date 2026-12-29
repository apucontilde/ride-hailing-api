import { describe, expect, it } from 'vitest';
import {
  LOCATION_STABILIZE_TIMEOUT_MS,
  LocationStabilizer,
  distanceMeters,
  isPublishableFix,
} from '@poc/core';

const BASE = { lat: 40.713, lng: -74.006 };
const NEAR = { lat: 40.71305, lng: -74.006 };
const FAR = { lat: 40.714, lng: -74.007 };

describe('location stabilization', () => {
  it('rejects non-finite, out-of-range, negative-accuracy, and non-finite-timestamp fixes', () => {
    expect(isPublishableFix({ ...BASE, accuracy: 10, timestamp: 1_000 })).toBe(true);
    expect(isPublishableFix({ ...BASE, accuracy: -1 })).toBe(false);
    expect(isPublishableFix({ ...BASE, accuracy: Number.NaN })).toBe(false);
    expect(isPublishableFix({ ...BASE, timestamp: Number.POSITIVE_INFINITY })).toBe(false);
    expect(isPublishableFix({ lat: Number.NaN, lng: 1 })).toBe(false);
    expect(isPublishableFix({ lat: 91, lng: 1 })).toBe(false);
  });

  it('publishes once after two nearby good-accuracy fixes', () => {
    const stabilizer = new LocationStabilizer();
    expect(stabilizer.add({ ...BASE, accuracy: 12 }, 1_000)).toBeUndefined();
    expect(stabilizer.isStable()).toBe(false);

    const stable = stabilizer.add({ ...NEAR, accuracy: 8 }, 2_000);
    expect(stable).toEqual({ ...NEAR, accuracy: 8 });
    expect(stabilizer.isStable()).toBe(true);
    expect(stabilizer.add({ ...FAR, accuracy: 5 }, 3_000)).toBeUndefined();
  });

  it('does not use a low-accuracy fix or a far jump as the stable pair', () => {
    const stabilizer = new LocationStabilizer();
    expect(stabilizer.add({ ...BASE, accuracy: 80 }, 1_000)).toBeUndefined();
    expect(stabilizer.add({ ...BASE, accuracy: 10 }, 2_000)).toBeUndefined();
    expect(stabilizer.add({ ...FAR, accuracy: 10 }, 3_000)).toBeUndefined();
    expect(stabilizer.isStable()).toBe(false);
  });

  it('flushes the best available fix after the timeout when no stable pair arrives', () => {
    const stabilizer = new LocationStabilizer();
    stabilizer.add({ ...BASE, accuracy: 120 }, 1_000);
    stabilizer.add({ ...NEAR, accuracy: 45 }, 2_000);
    expect(stabilizer.flush(1_000 + LOCATION_STABILIZE_TIMEOUT_MS - 1)).toBeUndefined();
    expect(stabilizer.flush(1_000 + LOCATION_STABILIZE_TIMEOUT_MS)).toEqual({ ...NEAR, accuracy: 45 });
    expect(stabilizer.isStable()).toBe(true);
    expect(stabilizer.flush(20_000)).toBeUndefined();
  });

  it('resets and measures distance in meters', () => {
    const stabilizer = new LocationStabilizer();
    stabilizer.add({ ...BASE, accuracy: 10 }, 1_000);
    stabilizer.add({ ...NEAR, accuracy: 10 }, 2_000);
    expect(stabilizer.isStable()).toBe(true);
    stabilizer.reset();
    expect(stabilizer.isStable()).toBe(false);
    expect(stabilizer.add({ ...BASE, accuracy: 10 }, 3_000)).toBeUndefined();

    expect(distanceMeters(BASE, BASE)).toBe(0);
    expect(distanceMeters(BASE, NEAR)).toBeGreaterThan(0);
    expect(distanceMeters(BASE, NEAR)).toBeLessThan(20);
    expect(distanceMeters(BASE, FAR)).toBeGreaterThan(100);
  });
});
