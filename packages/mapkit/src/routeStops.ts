import type { LatLng } from './contract.js';
import { isValidLocation, type LocatorPoint } from './locator.js';

/**
 * Structural ride-stop shape shared by rider and driver. Mapkit deliberately
 * does not import the generated API client; generated `ModelRideStop` rows (or
 * app-normalized copies) satisfy this shape.
 */
export interface RideStopLike {
  readonly id?: string;
  readonly sequence: number;
  readonly kind: string;
  readonly lat: number;
  readonly lng: number;
  readonly address?: string;
  readonly status?: 'pending' | 'passed';
  readonly passed_at?: string | null;
}

function isValidStop(stop: RideStopLike | null | undefined): stop is RideStopLike {
  if (!stop || typeof stop !== 'object') return false;
  if (typeof stop.sequence !== 'number' || !Number.isFinite(stop.sequence)) return false;
  return isValidLocation(stop);
}

/**
 * Valid-coordinate intermediate stops in ascending sequence order. The
 * destination sentinel is excluded by `kind`, never by array position.
 */
export function intermediateStops(
  stops: readonly RideStopLike[] | null | undefined,
): RideStopLike[] {
  if (!Array.isArray(stops)) return [];
  const ordered: Array<{ readonly stop: RideStopLike; readonly index: number }> = [];
  stops.forEach((stop, index) => {
    if (!isValidStop(stop)) return;
    if (stop.kind === 'destination') return;
    ordered.push({ stop, index });
  });
  ordered.sort((a, b) => a.stop.sequence - b.stop.sequence || a.index - b.index);
  return ordered.map((entry) => entry.stop);
}

/**
 * Intermediate stops that are still pending. A missing status is treated as
 * pending for legacy payloads; the current API contract always sends `status`.
 */
export function pendingStops(
  stops: readonly RideStopLike[] | null | undefined,
): RideStopLike[] {
  return intermediateStops(stops).filter((stop) => stop.status !== 'passed');
}

/**
 * Ordered route waypoints after the origin: pending intermediate stops in
 * sequence order, then the explicit destination. Passed stops are removed and
 * the destination sentinel inside `stops` is never appended twice.
 */
export function routeWaypoints(
  stops: readonly RideStopLike[] | null | undefined,
  destination: LocatorPoint | null | undefined,
): LatLng[] {
  const waypoints: LatLng[] = pendingStops(stops).map((stop) => ({
    lat: stop.lat,
    lng: stop.lng,
  }));
  if (isValidLocation(destination)) {
    waypoints.push({ lat: destination.lat, lng: destination.lng });
  }
  return waypoints;
}

/** Pending intermediate stops only; the destination renders once as dropoff. */
export function markerStops(
  stops: readonly RideStopLike[] | null | undefined,
): RideStopLike[] {
  return pendingStops(stops);
}
