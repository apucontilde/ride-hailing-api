import {
  hasKnownEta,
  type HandlerNavigationRouteResponse,
  type ModelRideStop,
} from '@ride-hailing/api-client';
import type { RouteRenderState } from '@poc/mapkit';
import type { ApiPoint } from '../../services/api';
import { routeStateFromApi } from '../map/route';

export const TRIP_ROUTE_ERROR_MESSAGE = 'failed to calculate route';

/**
 * The server ride response carries the destination as a typed
 * `kind: 'destination'` row. Route waypoints are the intermediate stops only,
 * selected by kind (never by array position) in visit order.
 */
export function tripRouteStopsFromServer(
  stops: readonly ModelRideStop[] | null | undefined,
): ApiPoint[] {
  if (!Array.isArray(stops)) return [];
  return stops.flatMap((stop): ApiPoint[] => {
    if (stop?.kind === 'destination') return [];
    if (typeof stop?.lat !== 'number' || typeof stop?.lng !== 'number') return [];
    if (!Number.isFinite(stop.lat) || !Number.isFinite(stop.lng)) return [];
    const label = typeof stop.address === 'string' ? stop.address.trim() : '';
    return [{ lat: stop.lat, lng: stop.lng, ...(label.length > 0 ? { label } : {}) }];
  });
}

export interface TripRouteInput {
  readonly from: ApiPoint;
  readonly destination: ApiPoint;
  readonly serverStops: readonly ModelRideStop[] | null | undefined;
}

export interface TripRouteDeps {
  readonly route: (
    from: ApiPoint,
    destination: ApiPoint,
    stops: readonly ApiPoint[],
  ) => Promise<HandlerNavigationRouteResponse>;
  readonly isCurrent: () => boolean;
}

export interface TripRouteResult {
  readonly response: HandlerNavigationRouteResponse;
  readonly routeState: RouteRenderState;
  readonly etaSeconds: number | undefined;
}

/**
 * Single trip waypoint-route request shared by destination change, conflict
 * reconciliation and retry. Errors and malformed 200s throw; stale responses
 * resolve to undefined so callers can discard them before updating route state.
 */
export async function requestTripWaypointRoute(
  input: TripRouteInput,
  deps: TripRouteDeps,
): Promise<TripRouteResult | undefined> {
  const stops = tripRouteStopsFromServer(input.serverStops);
  let response: HandlerNavigationRouteResponse;
  try {
    response = await deps.route(input.from, input.destination, stops);
  } catch (error) {
    if (!deps.isCurrent()) return undefined;
    throw error;
  }
  if (!deps.isCurrent()) return undefined;
  const routeState = routeStateFromApi(response, false);
  if (routeState.status === 'error') {
    throw new Error(TRIP_ROUTE_ERROR_MESSAGE);
  }
  return {
    response,
    routeState,
    etaSeconds: hasKnownEta(response.total_duration_s)
      ? response.total_duration_s
      : undefined,
  };
}
