import { describe, expect, it } from 'vitest';
import {
  resolveSosCoordinate,
  sosResultMessage,
  validSosCoordinate,
} from '../src/features/safety/safety';

describe('SOS coordinate resolution', () => {
  it('prefers the active ride pickup, then last known, then quote pickup', () => {
    expect(resolveSosCoordinate({
      ride: { pickup_lat: 9.93, pickup_lng: -84.08 },
      lastKnown: { lat: 10, lng: -84.1 },
      quotePickup: { lat: 11, lng: -84.2 },
    })).toEqual({ lat: 9.93, lng: -84.08 });

    expect(resolveSosCoordinate({
      ride: { pickup_lat: Number.NaN, pickup_lng: -84.08 },
      lastKnown: { lat: 10, lng: -84.1 },
      quotePickup: { lat: 11, lng: -84.2 },
    })).toEqual({ lat: 10, lng: -84.1 });

    expect(resolveSosCoordinate({
      quotePickup: { lat: 11, lng: -84.2 },
    })).toEqual({ lat: 11, lng: -84.2 });
  });

  it('never fabricates a coordinate when no real fix exists', () => {
    expect(resolveSosCoordinate({})).toBeUndefined();
    expect(resolveSosCoordinate({
      ride: { pickup_lat: undefined, pickup_lng: undefined },
      lastKnown: { lat: null, lng: null },
      quotePickup: { lat: '9.93', lng: '-84.08' },
    })).toBeUndefined();
  });

  it('rejects non-finite and out-of-range coordinates', () => {
    expect(validSosCoordinate(Number.POSITIVE_INFINITY, 1)).toBeUndefined();
    expect(validSosCoordinate(91, 1)).toBeUndefined();
    expect(validSosCoordinate(1, 181)).toBeUndefined();
    expect(validSosCoordinate(0, 0)).toEqual({ lat: 0, lng: 0 });
  });

  it('returns the API result message verbatim', () => {
    expect(sosResultMessage({ message: 'SOS alert received' })).toBe('SOS alert received');
    expect(sosResultMessage({ message: '' })).toBe('SOS alert received');
    expect(sosResultMessage(undefined)).toBe('SOS alert received');
  });
});
