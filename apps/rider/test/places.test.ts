import { describe, expect, it } from 'vitest';
import { normalizePlaces } from '../src/features/ride/places';

describe('place normalization', () => {
  it('accepts the seeded e2eserver shape', () => {
    expect(normalizePlaces([{
      id: 'place-1',
      name: 'E2E Destination Plaza',
      category: 'landmark',
      address: '1 E2E Way',
      lat: 40.758,
      lng: -73.9855,
    }])).toEqual([{
      id: 'place-1',
      name: 'E2E Destination Plaza',
      address: '1 E2E Way',
      lat: 40.758,
      lng: -73.9855,
    }]);
  });

  it('supports latitude aliases and a derived id', () => {
    expect(normalizePlaces([{ name: 'Transit', latitude: 1, longitude: 2 }])).toEqual([{
      id: 'transit',
      name: 'Transit',
      address: undefined,
      lat: 1,
      lng: 2,
    }]);
  });

  it('drops malformed entries rather than inventing coordinates', () => {
    expect(normalizePlaces(undefined)).toEqual([]);
    expect(normalizePlaces([{ name: 'Nowhere' }, null, 7])).toEqual([]);
  });
});
