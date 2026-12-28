/**
 * The generated schema leaves `drivers` unknown. Normalize it defensively at
 * the app edge: a missing/malformed payload is unknown, never a zero count.
 */
export function normalizeNearbyDriverCount(raw: unknown): number | undefined {
  if (!Array.isArray(raw)) return undefined;
  return raw.filter((entry) => typeof entry === 'object' && entry !== null).length;
}
