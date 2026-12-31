export type PlaceSearchMode = 'pickup' | 'dropoff' | 'destination' | 'stop';

export interface PlaceSearchCopy {
  readonly title: string;
  readonly placeholder: string;
}

/** Mode-specific heading and input copy so pickup search never asks "Where to?". */
export function placeSearchCopy(mode: PlaceSearchMode): PlaceSearchCopy {
  if (mode === 'pickup') {
    return { title: 'Where from?', placeholder: 'Search a pickup location' };
  }
  if (mode === 'stop') {
    return { title: 'Add a stop', placeholder: 'Search a stop' };
  }
  return { title: 'Where to?', placeholder: 'Search a destination' };
}

/** Fallback favorite name for the active picker mode (no Drop-off wording). */
export function placeSearchFavoriteFallbackName(mode: PlaceSearchMode): 'Pickup' | 'Destination' {
  return mode === 'pickup' ? 'Pickup' : 'Destination';
}

/** Rider-facing save action label for the active picker mode. */
export function placeSearchFavoriteSaveLabel(mode: PlaceSearchMode): string {
  return mode === 'pickup' ? 'Save current pickup' : 'Save current destination';
}
