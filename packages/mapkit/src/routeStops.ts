import type { LatLng } from './contract.js';
import { isValidLocation, type LocatorPoint } from './locator.js';
import { snappedOrRaw, type SnapPair } from './snapped.js';

/**
 * Structural ride-stop shape shared by rider and driver. Mapkit deliberately
 * does not import the generated API client; generated `ModelRideStop` rows (or
 * app-normalized copies) satisfy this shape. `snappedLat`/`snappedLng` are the
 * flat normalized snapped pair (malformed pairs are treated as absent).
 */
export interface RideStopLike extends SnapPair {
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
 * destination sentinel is excluded by `kind`, never by array position. Raw
 * selector: returned rows keep their raw `lat`/`lng` even when snapped fields
 * are present (use {@link displayIntermediateStops} for display coords).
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
 * Raw selector: returned rows keep raw coordinates and all stop metadata.
 */
export function pendingStops(
  stops: readonly RideStopLike[] | null | undefined,
): RideStopLike[] {
  return intermediateStops(stops).filter((stop) => stop.status !== 'passed');
}

/**
 * Ordered raw route waypoints after the origin: pending intermediate stops in
 * sequence order, then the explicit destination. Passed stops are removed and
 * the destination sentinel inside `stops` is never appended twice.
 *
 * Server request targets must stay raw; this selector never substitutes
 * snapped coordinates.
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

/**
 * Pending intermediate stops only; the destination renders once as dropoff.
 * Raw selector: marker rows preserve filtering/order/metadata with raw coords.
 */
export function markerStops(
  stops: readonly RideStopLike[] | null | undefined,
): RideStopLike[] {
  return pendingStops(stops);
}

/**
 * Display copy of one stop: snapped coordinates when the stop carries a valid
 * flat snapped pair, otherwise raw. Every other field — `id`, `address`,
 * `kind`, `sequence`, `status`, `passed_at`, and the snap pair itself — is
 * preserved. Malformed/absent snapped pairs fall back to the raw row unchanged.
 */
export function displayStop<T extends RideStopLike>(stop: T): T {
  return snappedOrRaw(stop, stop);
}

/** Display-resolved valid intermediate stops in sequence order (raw metadata preserved). */
export function displayIntermediateStops(
  stops: readonly RideStopLike[] | null | undefined,
): RideStopLike[] {
  return intermediateStops(stops).map((stop) => displayStop(stop));
}

/** Display-resolved pending intermediate stops in sequence order (raw metadata preserved). */
export function displayPendingStops(
  stops: readonly RideStopLike[] | null | undefined,
): RideStopLike[] {
  return pendingStops(stops).map((stop) => displayStop(stop));
}

/**
 * Display/marker stop resolver: pending intermediate stops only, in sequence
 * order, with snapped coordinates when valid else raw. Destination sentinel,
 * passed stops, and invalid rows are excluded by the raw selectors; labels,
 * addresses, kind, status, sequence, and `passed_at` remain raw metadata.
 */
export function displayMarkerStops(
  stops: readonly RideStopLike[] | null | undefined,
): RideStopLike[] {
  return markerStops(stops).map((stop) => displayStop(stop));
}
