import { describe, expect, it } from 'vitest';
import { placeSearchCopy } from '../src/features/search/copy';

describe('place search copy', () => {
  it('asks where from when choosing a pickup', () => {
    expect(placeSearchCopy('pickup')).toEqual({
      title: 'Where from?',
      placeholder: 'Search a pickup location',
    });
  });

  it('asks where to when choosing a dropoff or changing destination', () => {
    for (const mode of ['dropoff', 'destination'] as const) {
      expect(placeSearchCopy(mode)).toEqual({
        title: 'Where to?',
        placeholder: 'Search a destination',
      });
    }
  });
});
