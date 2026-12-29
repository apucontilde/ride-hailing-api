import type { HandlerNavigationRouteResponse } from '@ride-hailing/api-client';
import { routeStateFromResponse, type RouteRenderState } from '@poc/mapkit';
import { isRetryable, publicMessage } from '../../core/errors';
import { optionalNumber, type LatLng } from '../../core/model';

export interface DriverRouteInput {
  readonly from: LatLng;
  readonly waypoints: readonly LatLng[];
}

export interface DriverRouteLoadDeps {
  readonly route: (
    from: LatLng,
    waypoints: readonly LatLng[],
  ) => Promise<HandlerNavigationRouteResponse>;
}

export interface DriverRouteLoadResult {
  readonly state: RouteRenderState;
  readonly error: string | undefined;
  readonly etaSeconds: number | undefined;
  readonly retryable: boolean;
  readonly failed: boolean;
}

/**
 * One route response for the ordered waypoint request. Strict validation keeps
 * malformed/one-point 200 payloads and errors line-free (no partial geometry);
 * `total_duration_s` is the single route-duration ETA source. A stale result
 * resolves to undefined and is never applied.
 */
export async function loadDriverRoute(
  deps: DriverRouteLoadDeps,
  input: DriverRouteInput,
  isCurrent: () => boolean,
): Promise<DriverRouteLoadResult | undefined> {
  let response: HandlerNavigationRouteResponse;
  try {
    response = await deps.route(input.from, input.waypoints);
  } catch (cause) {
    if (!isCurrent()) return undefined;
    return {
      state: { status: 'error' },
      error: publicMessage(cause),
      etaSeconds: undefined,
      retryable: isRetryable(cause),
      failed: true,
    };
  }
  if (!isCurrent()) return undefined;

  // Do not filter malformed points: strict validation rejects the whole
  // response so a partial line can never render.
  const points = Array.isArray(response.polyline)
    ? response.polyline.map((point) => ({ lat: point.lat as number, lng: point.lng as number }))
    : null;
  const state = routeStateFromResponse(
    points ? { polyline: points, is_estimate: response.is_estimate } : null,
  );
  if (state.status === 'error') {
    return {
      state,
      error: undefined,
      etaSeconds: undefined,
      retryable: true,
      failed: true,
    };
  }
  return {
    state,
    error: undefined,
    etaSeconds: optionalNumber(response.total_duration_s),
    retryable: false,
    failed: false,
  };
}
