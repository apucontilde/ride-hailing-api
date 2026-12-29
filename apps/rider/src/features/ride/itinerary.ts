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
 * Reorder one row: move it down one slot, or up when it is already the last row.
 * The array itself is always the visit order.
 */
export function reorderStop<T extends ItineraryPoint>(
  stops: readonly T[],
  index: number,
): readonly T[] {
  if (stops.length < 2 || index < 0 || index >= stops.length) return stops;
  const target = index < stops.length - 1 ? index + 1 : index - 1;
  const next = [...stops];
  const [item] = next.splice(index, 1);
  if (item === undefined) return stops;
  next.splice(target, 0, item);
  return next;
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
