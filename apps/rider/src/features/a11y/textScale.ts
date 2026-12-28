import { useWindowDimensions } from 'react-native';

/** Shared primitives accept a 1–2 text scale; larger OS scales clamp to 200%. */
export const MAX_TEXT_SCALE = 2;

/**
 * Normalize the platform font scale into the range shared primitives accept.
 * Default 1 keeps existing rendering byte-identical when text scaling is off.
 */
export function normalizeTextScale(fontScale: number | undefined): number {
  if (typeof fontScale !== 'number' || !Number.isFinite(fontScale) || fontScale <= 1) {
    return 1;
  }
  return Math.min(fontScale, MAX_TEXT_SCALE);
}

/** Current app text scale derived from window metrics (1 at default scale). */
export function useTextScale(): number {
  const dimensions = useWindowDimensions();
  return normalizeTextScale(dimensions?.fontScale);
}

/**
 * Real-data rows (label + trailing action) must stack instead of squeezing at
 * large text sizes.
 */
export function stacksAtTextScale(textScale: number): boolean {
  return normalizeTextScale(textScale) > 1;
}
