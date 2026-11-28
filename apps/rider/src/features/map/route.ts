import type { HandlerNavigationRouteResponse } from '@ride-hailing/api-client';
import {
  routeStateFromResponse,
  type LatLng,
  type RouteRenderState,
} from '@poc/mapkit';

function pointsFrom(response: HandlerNavigationRouteResponse | null | undefined): LatLng[] {
  const polyline = response?.polyline;
  if (!Array.isArray(polyline)) return [];
  return polyline.flatMap((point): LatLng[] => {
    if (typeof point?.lat !== 'number' || typeof point?.lng !== 'number') return [];
    if (!Number.isFinite(point.lat) || !Number.isFinite(point.lng)) return [];
    return [{ lat: point.lat, lng: point.lng }];
  });
}

/**
 * Error => {status:'error'} and therefore no line at all. An estimate keeps the
 * API geometry and is dashed; nothing here ever synthesizes a straight line.
 */
export function routeStateFromApi(
  response: HandlerNavigationRouteResponse | null | undefined,
  failed: boolean,
): RouteRenderState {
  if (failed || !response) return routeStateFromResponse(null, { failed: true });
  return routeStateFromResponse(
    { polyline: pointsFrom(response), is_estimate: response.is_estimate },
    { failed: false },
  );
}
