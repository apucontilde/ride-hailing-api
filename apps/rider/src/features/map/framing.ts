import {
  isValidLocation,
  itineraryFramingPoints,
  mapFraming,
  mapFramingPoints,
  type LatLng,
  type LocatorPoint,
  type MapFraming,
  type RouteRenderState,
} from '@poc/mapkit';
import type { MapPoint } from './types';

export interface RiderMapFramingInput {
  readonly pickup?: MapPoint | null;
  readonly stops?: readonly (MapPoint | null | undefined)[] | null;
  readonly dropoff?: MapPoint | null;
  readonly rider?: MapPoint | null;
  readonly current?: MapPoint | null;
  readonly route: RouteRenderState;
}

export type RiderFramingPoint = LocatorPoint & { readonly label?: string };

export interface RiderItineraryKeyInput {
  readonly pickup?: RiderFramingPoint | null;
  readonly stops?: readonly (RiderFramingPoint | null | undefined)[] | null;
  readonly dropoff?: RiderFramingPoint | null;
}

function coordinateKey(point: LocatorPoint | null | undefined): string {
  return point ? `${point.lat ?? ''},${point.lng ?? ''}` : '';
}

/**
 * Camera auto-fit trigger key: endpoints and ordered stops only. Route geometry
 * and driver/location fixes must not re-fit the camera, while a destination or
 * pending-stop change resets the manual locator focus and frames the trip.
 */
export function riderItineraryKey(input: RiderItineraryKeyInput): string {
  const stopsKey = (input.stops ?? []).map(coordinateKey).join(';');
  return `${coordinateKey(input.pickup)}|${stopsKey}|${coordinateKey(input.dropoff)}`;
}

export function hasRiderFramingItinerary(input: RiderItineraryKeyInput): boolean {
  if (isValidLocation(input.pickup) || isValidLocation(input.dropoff)) return true;
  return (input.stops ?? []).some((stop) => isValidLocation(stop));
}

/**
 * Shared camera framing points: pending stops + destination + API route
 * geometry when an itinerary exists, otherwise the person marker/current fix.
 */
export function riderFramingPoints(input: RiderMapFramingInput): LatLng[] {
  const route = input.route.status === 'error' ? [] : input.route.coordinates;
  const itinerary = itineraryFramingPoints({
    pickup: input.pickup,
    stops: input.stops,
    dropoff: input.dropoff,
    route,
  });
  if (itinerary.length > 0) return itinerary;
  return mapFramingPoints({ rider: input.rider, current: input.current });
}

export function riderMapFraming(input: RiderMapFramingInput): MapFraming | null {
  return mapFraming(riderFramingPoints(input));
}
