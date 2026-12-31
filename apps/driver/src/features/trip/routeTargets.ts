import { isValidLocation, routeWaypoints } from '@poc/mapkit';
import type { DriverStage, LatLng, RideSnapshot } from '../../core/model';

export interface RouteTarget {
  readonly from: LatLng;
  /** Ordered route waypoints after the origin; the last entry is the final destination. */
  readonly waypoints: readonly LatLng[];
}

type RouteTargetSource =
  Pick<RideSnapshot, 'pickup' | 'dropoff' | 'stops' | 'stopsUnavailable'>
  | null
  | undefined;

/**
 * Ordered route targets by driver stage. The origin is always the latest real
 * driver fix — never pickup or offer coordinates standing in for a missing fix.
 *
 * - enroute / arrived: driver current location → pickup only. Intermediate
 *   stops are never previewed before `in_progress`.
 * - in_progress: driver origin → pending intermediate stops in `sequence`
 *   order → destination. Passed stops are dropped by the shared
 *   `routeWaypoints` selector and the destination sentinel in `stops` is never
 *   appended twice.
 * - A failed post-accept stops load (`stopsUnavailable`) or missing destination
 *   leaves the in-progress target unset so the map fails honestly instead of
 *   drawing a direct pickup → dropoff line.
 *
 * Every returned origin/waypoint is a raw coordinate copy: normalized snapped
 * fields on `pickup`/`dropoff`/stops are deliberately ignored because the
 * server owns snapping for the route request and response.
 */
export function routeTargetsForStage(
  stage: DriverStage,
  driver: LatLng | null | undefined,
  ride: RouteTargetSource,
): RouteTarget | undefined {
  if (stage === 'none' || stage === 'completed') return undefined;
  if (!isValidLocation(driver)) return undefined;
  const from = { lat: driver.lat, lng: driver.lng };

  if (stage === 'enroute' || stage === 'arrived') {
    const pickup = ride?.pickup;
    if (!isValidLocation(pickup)) return undefined;
    return { from, waypoints: [{ lat: pickup.lat, lng: pickup.lng }] };
  }

  if (!ride || ride.stopsUnavailable) return undefined;
  const dropoff = ride.dropoff;
  if (!isValidLocation(dropoff)) return undefined;
  return {
    from,
    waypoints: routeWaypoints(ride.stops, dropoff),
  };
}
