import { describe, expect, it } from 'vitest';
import {
  placeSearchCopy,
  placeSearchFavoriteFallbackName,
  placeSearchFavoriteSaveLabel,
} from '../src/features/search/copy';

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

  it('uses Destination favorite copy and never Drop-off wording', () => {
    expect(placeSearchFavoriteSaveLabel('pickup')).toBe('Save current pickup');
    for (const mode of ['dropoff', 'destination', 'stop'] as const) {
      expect(placeSearchFavoriteSaveLabel(mode)).toBe('Save current destination');
      expect(placeSearchFavoriteFallbackName(mode)).toBe('Destination');
    }
    expect(placeSearchFavoriteFallbackName('pickup')).toBe('Pickup');
    for (const mode of ['pickup', 'dropoff', 'destination', 'stop'] as const) {
      expect(placeSearchFavoriteSaveLabel(mode)).not.toMatch(/drop-?off/i);
      expect(placeSearchFavoriteFallbackName(mode)).not.toMatch(/drop-?off/i);
    }
  });
});
