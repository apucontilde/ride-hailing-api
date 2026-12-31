import {
  displayPointForRoute,
  markerStops,
  type RouteRenderState,
} from '@poc/mapkit';
import type { RideSnapshot, RideStopSnapshot, SnappedPoint } from '../../core/model';

/** Marker-ready driver itinerary points with raw metadata preserved. */
export interface DriverRouteMarkers {
  readonly pickup?: SnappedPoint;
  readonly dropoff?: SnappedPoint;
  /** Pending intermediate stops only, in sequence order (destination sentinel excluded). */
  readonly stops: readonly RideStopSnapshot[];
}

/**
 * Pure display/marker resolution for the driver route map:
 * - a raw-pin `estimate` route forces raw coordinates for the whole itinerary
 *   so pickup/dropoff/stop markers agree with the raw estimate line;
 * - ready/error/null routes use the valid persisted snapped pair when present
 *   and fall back to raw otherwise (shared `@poc/mapkit` display helpers).
 *
 * The top-level dropoff is authoritative (the destination sentinel in `stops`
 * is never a marker), passed stops are excluded, and every raw label/address/
 * kind/status/sequence/passed_at stays intact on the returned stop rows.
 */
export function displayRouteMarkers(
  ride: Pick<RideSnapshot, 'pickup' | 'dropoff' | 'stops'> | null | undefined,
  route: Pick<RouteRenderState, 'status'> | null | undefined,
): DriverRouteMarkers {
  const pickup = ride?.pickup
    ? displayPointForRoute(ride.pickup, ride.pickup, route)
    : undefined;
  const dropoff = ride?.dropoff
    ? displayPointForRoute(ride.dropoff, ride.dropoff, route)
    : undefined;
  const stops = markerStops(ride?.stops).map((stop) =>
    displayPointForRoute(stop as RideStopSnapshot, stop, route),
  );
  return {
    ...(pickup === undefined ? {} : { pickup }),
    ...(dropoff === undefined ? {} : { dropoff }),
    stops,
  };
}
