import { isValidLocation } from '@poc/mapkit';
import type { DriverStage, LatLng, OfferDetails, RideSnapshot } from '../../core/model';

export interface RouteEndpointTarget {
  readonly from: LatLng;
  readonly to: LatLng;
}

type RouteTargetSource =
  | Pick<RideSnapshot, 'pickup' | 'dropoff'>
  | Pick<OfferDetails, 'pickup' | 'dropoff'>
  | null
  | undefined;

/**
 * Route endpoints by driver stage. The origin is always the latest real driver
 * fix — never pickup or offer coordinates standing in for a missing fix — and
 * the destination is the active stage's destination: pickup while enroute or
 * arrived, dropoff while a trip is in progress (and for the pre-trip offer
 * preview). Returning undefined leaves the route target unset so callers can
 * show the honest unavailable state instead of inventing geometry.
 */
export function routeEndpointsForStage(
  stage: DriverStage,
  driver: LatLng | null | undefined,
  ride: RouteTargetSource,
  offer?: RouteTargetSource,
): RouteEndpointTarget | undefined {
  if (!isValidLocation(driver)) return undefined;
  const target = stage === 'enroute' || stage === 'arrived'
    ? ride?.pickup ?? offer?.pickup
    : ride?.dropoff ?? offer?.dropoff;
  if (!isValidLocation(target)) return undefined;
  return {
    from: { lat: driver.lat, lng: driver.lng },
    to: { lat: target.lat, lng: target.lng },
  };
}
