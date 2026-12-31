import {
  hasKnownEta,
  type HandlerEstimate,
  type HandlerEstimatesPriceResponse,
  type HandlerNavigationRouteResponse,
} from '@ride-hailing/api-client';
import type { RouteRenderState } from '@poc/mapkit';
import type { ApiPoint } from '../../services/api';
import { routeStateFromApi } from '../map/route';
import {
  parseRouteWaypoints,
  type RouteWaypoint,
} from '../ride/displayRouteMarkers';

export const QUOTE_ROUTE_ERROR_MESSAGE = 'failed to calculate route';

export interface QuoteLoadInput {
  readonly from: ApiPoint;
  readonly to: ApiPoint;
  readonly stops: readonly ApiPoint[];
}

export interface QuoteLoadDeps {
  readonly route: (
    from: ApiPoint,
    to: ApiPoint,
    stops: readonly ApiPoint[],
  ) => Promise<HandlerNavigationRouteResponse>;
  readonly price: (
    from: ApiPoint,
    to: ApiPoint,
    stops: readonly ApiPoint[],
  ) => Promise<HandlerEstimatesPriceResponse>;
  readonly isCurrent: () => boolean;
}

export interface QuoteLoadResult {
  readonly routeState: RouteRenderState;
  readonly estimates: readonly HandlerEstimate[];
  readonly etaSeconds: number | undefined;
  readonly totalDistanceM: number | undefined;
  readonly totalDurationS: number | undefined;
  readonly currency: string | undefined;
  /** Parsed additive route `snapped_waypoints` in canonical request order. */
  readonly snappedWaypoints: readonly RouteWaypoint[];
}

function finiteNumber(value: number | undefined): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/**
 * One server waypoint route over pickup → ordered stops → dropoff, then one
 * price call for the same itinerary. A route failure or malformed 200 rejects
 * before any price request is issued; a stale effect resolves to undefined and
 * never dispatches price after replacement/unmount.
 */
export async function loadLiveQuote(
  input: QuoteLoadInput,
  deps: QuoteLoadDeps,
): Promise<QuoteLoadResult | undefined> {
  let route: HandlerNavigationRouteResponse;
  try {
    route = await deps.route(input.from, input.to, input.stops);
  } catch (error) {
    if (!deps.isCurrent()) return undefined;
    throw error;
  }
  if (!deps.isCurrent()) return undefined;
  const routeState = routeStateFromApi(route, false);
  if (routeState.status === 'error') {
    throw new Error(QUOTE_ROUTE_ERROR_MESSAGE);
  }

  let price: HandlerEstimatesPriceResponse;
  try {
    price = await deps.price(input.from, input.to, input.stops);
  } catch (error) {
    if (!deps.isCurrent()) return undefined;
    throw error;
  }
  if (!deps.isCurrent()) return undefined;

  const list = Array.isArray(price.estimates) ? price.estimates : [];
  return {
    routeState,
    estimates: list,
    etaSeconds: hasKnownEta(route.total_duration_s) ? route.total_duration_s : undefined,
    totalDistanceM: finiteNumber(route.total_distance_m),
    totalDurationS: finiteNumber(route.total_duration_s),
    currency: list.find((estimate) => estimate.currency !== undefined)?.currency,
    snappedWaypoints: parseRouteWaypoints(route),
  };
}
