import {
  hasKnownEta,
  type HandlerNavigationRouteResponse,
} from '@ride-hailing/api-client';
import type { RouteRenderState } from '@poc/mapkit';
import type { ApiPoint } from '../../services/api';
import { routeStateFromApi } from '../map/route';
import {
  parseRouteWaypoints,
  type RouteWaypoint,
} from './displayRouteMarkers';
import {
  pendingRoutePointsFromStops,
  type RideStopInput,
} from './stops';
import { isTerminalRideStatus, type RiderStage } from './state';

export const TRIP_ROUTE_ERROR_MESSAGE = 'failed to calculate route';

function finiteNumber(value: number | undefined): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/**
 * The server ride response carries the destination as a typed
 * `kind: 'destination'` row and passed intermediate stops as
 * `status: 'passed'`. Route waypoints are the pending intermediate stops only,
 * in sequence order (shared mapkit selector; never positional slicing).
 */
export function tripRouteStopsFromServer(
  stops: readonly RideStopInput[] | null | undefined,
): ApiPoint[] {
  return pendingRoutePointsFromStops(stops);
}

export interface TripRouteInput {
  readonly from: ApiPoint;
  readonly destination: ApiPoint;
  readonly serverStops: readonly RideStopInput[] | null | undefined;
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
  /** Parsed additive route `snapped_waypoints` in canonical request order. */
  readonly snappedWaypoints: readonly RouteWaypoint[];
  readonly etaSeconds: number | undefined;
  readonly totalDistanceM: number | undefined;
  readonly totalDurationS: number | undefined;
}

export interface TripRouteGuardTicket {
  readonly authEpoch: number;
  readonly rideId: string;
  readonly requestId: number;
  readonly stages: readonly RiderStage[];
}

export interface TripRouteGuardSnapshot {
  readonly authEpoch: number;
  readonly hasSession: boolean;
  readonly requestId: number;
  readonly rideId: string | undefined;
  readonly terminalRideId: string | undefined;
  readonly stage: RiderStage;
  readonly status: string | undefined;
}

/**
 * Route request identity guard. It deliberately does not use the lifecycle
 * dispatch epoch: unrelated WS dispatches (driver.location, ride updates,
 * stop-progress frames) must not discard an in-flight route retry, while a
 * newer route request (destination change, stop-progress refresh, retry),
 * ride change, auth change or terminal transition still invalidates it.
 */
export function isTripRouteRequestCurrent(
  ticket: TripRouteGuardTicket,
  snapshot: TripRouteGuardSnapshot,
): boolean {
  return snapshot.hasSession
    && snapshot.authEpoch === ticket.authEpoch
    && snapshot.requestId === ticket.requestId
    && snapshot.rideId === ticket.rideId
    && snapshot.terminalRideId !== ticket.rideId
    && ticket.stages.includes(snapshot.stage)
    && !isTerminalRideStatus(snapshot.status);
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
    snappedWaypoints: parseRouteWaypoints(response),
    etaSeconds: hasKnownEta(response.total_duration_s)
      ? response.total_duration_s
      : undefined,
    totalDistanceM: finiteNumber(response.total_distance_m),
    totalDurationS: finiteNumber(response.total_duration_s),
  };
}

export type TripRouteLoadOutcome =
  | { readonly kind: 'loaded'; readonly result: TripRouteResult }
  | { readonly kind: 'error'; readonly error: unknown }
  | { readonly kind: 'stale' };

/**
 * Shared route-load funnel: maps stale/current responses and failures into one
 * outcome so every caller applies route state + totals together or clears them
 * together, and late failures after staleness never surface as errors.
 */
export async function loadTripRoute(
  input: TripRouteInput,
  deps: TripRouteDeps,
): Promise<TripRouteLoadOutcome> {
  try {
    const result = await requestTripWaypointRoute(input, deps);
    if (result === undefined) return { kind: 'stale' };
    return { kind: 'loaded', result };
  } catch (error) {
    if (!deps.isCurrent()) return { kind: 'stale' };
    return { kind: 'error', error };
  }
}
