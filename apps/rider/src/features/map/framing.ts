import {
  displayItineraryFramingPoints,
  isRawEstimateRoute,
  isValidLocation,
  mapFraming,
  mapFramingPoints,
  snappedOrRaw,
  type LatLng,
  type LocatorPoint,
  type MapFraming,
  type RouteRenderState,
  type SnapPair,
} from '@poc/mapkit';
import type { MapPoint } from './types';

/** Map/framing point that may carry a flat normalized snapped pair. */
export type RiderFramingPoint = MapPoint & SnapPair;

export interface RiderMapFramingInput {
  readonly pickup?: RiderFramingPoint | null;
  readonly stops?: readonly (RiderFramingPoint | null | undefined)[] | null;
  readonly dropoff?: RiderFramingPoint | null;
  readonly rider?: MapPoint | null;
  readonly current?: MapPoint | null;
  readonly route: RouteRenderState;
}

export interface RiderItineraryKeyInput {
  readonly pickup?: RiderFramingPoint | null;
  readonly stops?: readonly (RiderFramingPoint | null | undefined)[] | null;
  readonly dropoff?: RiderFramingPoint | null;
  readonly route?: Pick<RouteRenderState, 'status'> | null;
}

function routeForcesRaw(
  route: Pick<RouteRenderState, 'status'> | null | undefined,
): boolean {
  // Matches shared `displayPointForRoute`: only a raw-pin estimate forces raw.
  // Error/null routes keep valid persisted snapped coordinates.
  return isRawEstimateRoute(route);
}

function displayFramingPoint<T extends RiderFramingPoint>(
  point: T | null | undefined,
  forceRaw: boolean,
): T | undefined {
  if (!point) return undefined;
  return forceRaw ? point : snappedOrRaw(point, point);
}

function coordinateKey(point: LocatorPoint | null | undefined): string {
  return point ? `${point.lat ?? ''},${point.lng ?? ''}` : '';
}

/**
 * Camera auto-fit trigger key: resolved display endpoints and ordered stops
 * only (snapped coordinates when valid, raw when absent or when the route is a
 * raw-pin estimate; error/null routes keep valid snaps). Route geometry and
 * driver/location fixes must not re-fit the camera, while a destination or
 * pending-stop change resets the manual locator focus and frames the trip.
 * First snapped-coordinate hydration changes the key once; later route interior
 * updates never do.
 */
export function riderItineraryKey(input: RiderItineraryKeyInput): string {
  const forceRaw = routeForcesRaw(input.route);
  const pickup = displayFramingPoint(input.pickup, forceRaw);
  const stops = (input.stops ?? []).map((stop) => displayFramingPoint(stop, forceRaw));
  const dropoff = displayFramingPoint(input.dropoff, forceRaw);
  const stopsKey = stops.map(coordinateKey).join(';');
  return `${coordinateKey(pickup)}|${stopsKey}|${coordinateKey(dropoff)}`;
}

export function hasRiderFramingItinerary(input: RiderItineraryKeyInput): boolean {
  const forceRaw = routeForcesRaw(input.route);
  if (isValidLocation(displayFramingPoint(input.pickup, forceRaw))) return true;
  if (isValidLocation(displayFramingPoint(input.dropoff, forceRaw))) return true;
  return (input.stops ?? []).some((stop) =>
    isValidLocation(displayFramingPoint(stop, forceRaw)));
}

/**
 * Shared camera framing points: pending stops + destination + API route
 * geometry when an itinerary exists, otherwise the person marker/current fix.
 * Points resolve to valid snapped display coordinates while the raw off-road
 * coordinates are excluded; only an estimate route forces raw coords for the
 * whole itinerary, while error/null routes keep valid persisted snaps (matching
 * marker resolution) and omit route geometry. Every stop (including stops
 * outside endpoint bounds) and route geometry behavior are preserved.
 */
export function riderFramingPoints(input: RiderMapFramingInput): LatLng[] {
  const route = input.route.status === 'error' ? [] : input.route.coordinates;
  const itinerary = displayItineraryFramingPoints({
    pickup: input.pickup,
    stops: input.stops,
    dropoff: input.dropoff,
    route,
    forceRaw: routeForcesRaw(input.route),
  });
  if (itinerary.length > 0) return itinerary;
  return mapFramingPoints({ rider: input.rider, current: input.current });
}

export function riderMapFraming(input: RiderMapFramingInput): MapFraming | null {
  return mapFraming(riderFramingPoints(input));
}
