import type { HandlerNavigationRouteResponse } from '@ride-hailing/api-client';
import { COORDS } from './constants.js';

/** Road-following geometry: endpoints are pinned to the requested coordinates. */
export const roadRoute: HandlerNavigationRouteResponse = {
  polyline: [
    { lat: COORDS.pickup.lat, lng: COORDS.pickup.lng },
    { lat: -23.5525, lng: -46.636 },
    { lat: -23.5548, lng: -46.6425 },
    { lat: COORDS.stop.lat, lng: COORDS.stop.lng },
    { lat: -23.5582, lng: -46.6505 },
    { lat: COORDS.dropoff.lat, lng: COORDS.dropoff.lng },
  ],
  total_distance_m: 2094,
  total_duration_s: 190,
  total_ascent_m: 85,
  total_descent_m: 40,
  elevation_aware: true,
  is_estimate: false,
};

/**
 * is_estimate is a SUCCESS flag, not an error: the API supplies the straight
 * polyline and the UI must show an explicit banner, grey + dashed styling.
 */
export const straightLineRoute: HandlerNavigationRouteResponse = {
  polyline: [
    { lat: COORDS.pickup.lat, lng: COORDS.pickup.lng },
    { lat: COORDS.dropoff.lat, lng: COORDS.dropoff.lng },
  ],
  total_distance_m: 1650,
  total_duration_s: 150,
  total_ascent_m: 0,
  total_descent_m: 0,
  elevation_aware: false,
  is_estimate: true,
};
