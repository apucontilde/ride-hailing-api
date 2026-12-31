/**
 * Shared snapped-coordinate contract. The API is the single snapping authority:
 * callers normalize server snapped fields into a flat `SnapPair` and resolve
 * display coordinates here instead of computing client-side road geometry.
 *
 * Mapkit consumes normalized numbers only and never imports the generated API
 * client.
 */
import type { LatLng } from './contract.js';
import type { RouteRenderState } from './route.js';

/** Flat normalized snapped pair; malformed or one-sided pairs count as absent. */
export interface SnapPair {
  readonly snappedLat?: number;
  readonly snappedLng?: number;
}

/** A snap pair proven complete/valid by {@link isValidSnapPair}. */
export interface ValidSnapPair {
  readonly snappedLat: number;
  readonly snappedLng: number;
}

/**
 * A snapped pair is usable only when both coordinates are finite, in range,
 * and not the `(0, 0)` placeholder. Missing, one-sided, non-finite,
 * out-of-range, and placeholder pairs are treated as absent so callers fall
 * back to raw coordinates — never dropping the raw ride/stop or rejecting a
 * request because a snap is malformed.
 */
export function isValidSnapPair(
  snapped: SnapPair | null | undefined,
): snapped is ValidSnapPair {
  if (typeof snapped !== 'object' || snapped === null) return false;
  const { snappedLat, snappedLng } = snapped as {
    readonly snappedLat?: unknown;
    readonly snappedLng?: unknown;
  };
  if (typeof snappedLat !== 'number' || typeof snappedLng !== 'number') return false;
  if (!Number.isFinite(snappedLat) || !Number.isFinite(snappedLng)) return false;
  if (Math.abs(snappedLat) > 90 || Math.abs(snappedLng) > 180) return false;
  return !(snappedLat === 0 && snappedLng === 0);
}

/** Valid snapped coordinates as a plain point, or undefined when absent/invalid. */
export function snappedPoint(snapped: SnapPair | null | undefined): LatLng | undefined {
  if (!isValidSnapPair(snapped)) return undefined;
  return { lat: snapped.snappedLat, lng: snapped.snappedLng };
}

/**
 * Returns `original` unchanged when the snapped pair is absent/invalid;
 * otherwise returns every original field (`label`, `address`, `id`, heading,
 * provider ids, stop metadata, ...) with snapped lat/lng substituted.
 */
export function snappedOrRaw<T extends LatLng>(
  original: T,
  snapped?: SnapPair | null,
): T {
  if (!isValidSnapPair(snapped)) return original;
  return { ...original, lat: snapped.snappedLat, lng: snapped.snappedLng };
}

/** True when the route is a raw-pin estimate; markers/framing must use raw coords. */
export function isRawEstimateRoute(
  route: Pick<RouteRenderState, 'status'> | null | undefined,
): boolean {
  return route?.status === 'estimate';
}

/**
 * Display resolution for route maps. A raw-pin `estimate` route uses raw
 * coordinates for the whole itinerary so markers agree with the raw estimate
 * line. Ready/error/null routes use valid snapped coordinates when present and
 * fall back to raw otherwise (an absent/failed route never invalidates
 * authoritative persisted ride/stop snaps).
 */
export function displayPointForRoute<T extends LatLng>(
  original: T,
  snapped: SnapPair | null | undefined,
  route: Pick<RouteRenderState, 'status'> | null | undefined,
): T {
  if (isRawEstimateRoute(route)) return original;
  return snappedOrRaw(original, snapped);
}
