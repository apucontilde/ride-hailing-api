import type { HandlerNavigationRouteResponse } from '@ride-hailing/api-client';
import {
  routeStateFromResponse,
  type RouteRenderState,
  type RouteResponseLike,
} from '@poc/mapkit';

/**
 * Error => {status:'error'} and therefore no line at all. An estimate keeps the
 * API geometry and is dashed; nothing here ever synthesizes a straight line.
 * Malformed or short 200 payloads are rejected as a whole by the shared strict
 * validator instead of being filtered into a partial line.
 */
export function routeStateFromApi(
  response: HandlerNavigationRouteResponse | null | undefined,
  failed: boolean,
): RouteRenderState {
  if (failed || !response) return routeStateFromResponse(null, { failed: true });
  return routeStateFromResponse(
    {
      // Runtime validated by routeStateFromResponse; the generated point type
      // marks coordinates optional but the validator rejects missing values.
      polyline: response.polyline as RouteResponseLike['polyline'],
      is_estimate: response.is_estimate,
    },
    { failed: false },
  );
}
