/** Shared cap mirroring the API's RIDE_MAX_STOPS (default 8). */
export const RIDE_MAX_STOPS = 8;

export interface ItineraryPoint {
  readonly lat: number;
  readonly lng: number;
  readonly label?: string;
}

export interface ApiItineraryStop {
  readonly lat: number;
  readonly lng: number;
  readonly address?: string;
}

export type StopMoveDirection = 'up' | 'down';

export function canAddStop(stops: readonly unknown[]): boolean {
  return stops.length < RIDE_MAX_STOPS;
}

/** Add an intermediate stop; order is the visit order and the cap is fail-closed. */
export function addStop<T extends ItineraryPoint>(stops: readonly T[], stop: T): readonly T[] {
  if (!canAddStop(stops)) return stops;
  return [...stops, stop];
}

export function removeStop<T extends ItineraryPoint>(
  stops: readonly T[],
  index: number,
): readonly T[] {
  if (index < 0 || index >= stops.length) return stops;
  return stops.filter((_, stopIndex) => stopIndex !== index);
}

/**
 * Move one intermediate stop one slot up or down. Out-of-range indices and
 * boundary moves are no-ops returning the same array; otherwise a new array is
 * returned without mutating the input.
 */
export function moveStop<T extends ItineraryPoint>(
  stops: readonly T[],
  index: number,
  direction: StopMoveDirection,
): readonly T[] {
  if (index < 0 || index >= stops.length) return stops;
  const target = direction === 'up' ? index - 1 : index + 1;
  if (target < 0 || target >= stops.length) return stops;
  const next = [...stops];
  const item = next[index];
  const other = next[target];
  if (item === undefined || other === undefined) return stops;
  next[index] = other;
  next[target] = item;
  return next;
}

/**
 * Stable row keys that preserve stop identity across move operations. Base is
 * coordinates + trimmed label; duplicates get a deterministic occurrence suffix.
 */
export function itineraryStopKeys(stops: readonly ItineraryPoint[]): readonly string[] {
  const seen = new Map<string, number>();
  return stops.map((stop) => {
    const base = `${stop.lat},${stop.lng},${stop.label ?? ''}`;
    const occurrence = seen.get(base) ?? 0;
    seen.set(base, occurrence + 1);
    return occurrence === 0 ? base : `${base}#${occurrence}`;
  });
}

/** Quote, waypoint-route and create-ride share this exact stop payload shape. */
export function stopsForApi(stops: readonly ItineraryPoint[] = []): ApiItineraryStop[] {
  return stops.map((stop) => {
    const payload: { lat: number; lng: number; address?: string } = {
      lat: stop.lat,
      lng: stop.lng,
    };
    const label = stop.label?.trim();
    if (label !== undefined && label.length > 0) payload.address = label;
    return payload;
  });
}
