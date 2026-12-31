import {
  displayPointForRoute,
  itineraryFramingPoints,
  type RideStopLike,
  type RouteRenderState,
  type SnapPair,
} from '@poc/mapkit';
import type { LatLng } from '../../core/model';

/**
 * A map point that may carry the normalized flat server snapped pair.
 * Pickup/dropoff/stop markers resolve to the valid snapped coordinates on a
 * non-estimate route; the driver/vehicle marker always stays at the raw GPS
 * fix and must never pass a snapped pair.
 */
export interface MapViewPoint extends LatLng, SnapPair {
  readonly heading?: number;
}

export interface MapViewProps {
  readonly route: RouteRenderState;
  readonly pickup?: MapViewPoint;
  readonly dropoff?: MapViewPoint;
  /** Pending intermediate stops only (`markerStops`); destination renders once as dropoff. */
  readonly stops?: readonly RideStopLike[];
  readonly driver?: MapViewPoint;
  /** Shows the floating locator control with this stable testID when provided. */
  readonly locatorTestID?: string;
}

export interface MapViewDisplayPoints {
  readonly pickup?: MapViewPoint;
  readonly dropoff?: MapViewPoint;
  readonly stops: readonly RideStopLike[];
}

/**
 * Resolve marker coordinates once for both map adapters: ready/error routes use
 * valid persisted snapped fields else raw, while a raw-pin estimate route
 * forces raw coordinates for the whole itinerary so markers agree with the raw
 * estimate line. Raw labels/addresses/stops metadata and the driver GPS fix
 * are never modified.
 */
export function resolveMapDisplayPoints(
  route: Pick<RouteRenderState, 'status'>,
  pickup: MapViewPoint | undefined,
  dropoff: MapViewPoint | undefined,
  stops: readonly RideStopLike[] | undefined,
): MapViewDisplayPoints {
  const resolvedPickup = pickup ? displayPointForRoute(pickup, pickup, route) : undefined;
  const resolvedDropoff = dropoff ? displayPointForRoute(dropoff, dropoff, route) : undefined;
  const resolvedStops = (stops ?? []).map((stop) => displayPointForRoute(stop, stop, route));
  return {
    ...(resolvedPickup === undefined ? {} : { pickup: resolvedPickup }),
    ...(resolvedDropoff === undefined ? {} : { dropoff: resolvedDropoff }),
    stops: resolvedStops,
  };
}

/** Itinerary framing points from already-resolved display markers + route. */
export function resolveMapFramingPoints(
  route: Pick<RouteRenderState, 'status'> & { readonly coordinates?: readonly LatLng[] },
  display: MapViewDisplayPoints,
): LatLng[] {
  return itineraryFramingPoints({
    pickup: display.pickup,
    stops: display.stops,
    dropoff: display.dropoff,
    route: route.status === 'error' ? [] : route.coordinates,
  });
}

export const ROUTE_SOURCE_ID = 'poc-driver-route-source';
