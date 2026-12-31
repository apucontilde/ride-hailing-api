import { useCallback, useEffect, useState } from 'react';
import type { HandlerEstimate } from '@ride-hailing/api-client';
import type { RouteRenderState } from '@poc/mapkit';
import { apiFailureMessage, riderApi, type ApiPoint } from '../../services/api';
import {
  routeWaypointsAlignItinerary,
  type RouteWaypoint,
} from '../ride/displayRouteMarkers';
import { loadLiveQuote } from './quoteLoader';

export interface RouteResultState {
  readonly routeState: RouteRenderState;
  readonly etaSeconds: number | undefined;
  readonly totalDistanceM: number | undefined;
  readonly totalDurationS: number | undefined;
  /** Additive route `snapped_waypoints`; omitted/undefined clears stale waypoints. */
  readonly snappedWaypoints?: readonly RouteWaypoint[];
}

/** Atomic route fields applied/cleared together (route state + totals + snapped waypoints). */
export interface QuoteRouteSnapshot {
  readonly routeState: RouteRenderState;
  readonly etaSeconds: number | undefined;
  readonly totalDistanceM: number | undefined;
  readonly totalDurationS: number | undefined;
  readonly snappedWaypoints: readonly RouteWaypoint[];
}

export interface LiveQuote {
  readonly routeState: RouteRenderState;
  readonly estimates: readonly HandlerEstimate[];
  readonly etaSeconds: number | undefined;
  readonly totalDistanceM: number | undefined;
  readonly totalDurationS: number | undefined;
  readonly currency: string | undefined;
  /** Parsed route `snapped_waypoints`; empty when cleared/stale/error. */
  readonly snappedWaypoints: readonly RouteWaypoint[];
  readonly error: string | undefined;
  readonly loading: boolean;
  readonly refresh: () => void;
  readonly clearError: () => void;
  /** Trip-stage route changes refresh line + summary totals atomically, not the quote. */
  readonly setRouteState: (state: RouteRenderState) => void;
  readonly setEtaSeconds: (seconds: number | undefined) => void;
  readonly setRouteResult: (result: RouteResultState) => void;
  readonly resetRouteResult: () => void;
}

const ERROR_ROUTE: RouteRenderState = { status: 'error' };
const NO_ESTIMATES: readonly HandlerEstimate[] = [];
const NO_WAYPOINTS: readonly RouteWaypoint[] = [];

export const EMPTY_QUOTE_ROUTE_SNAPSHOT: QuoteRouteSnapshot = {
  routeState: ERROR_ROUTE,
  etaSeconds: undefined,
  totalDistanceM: undefined,
  totalDurationS: undefined,
  snappedWaypoints: NO_WAYPOINTS,
};

/**
 * Normalize a route result into one atomic snapshot. A result without
 * `snappedWaypoints` (or with undefined) clears any previously retained
 * waypoints so a route-state replacement can never carry stale snaps.
 */
export function quoteRouteSnapshotFromResult(result: RouteResultState): QuoteRouteSnapshot {
  return {
    routeState: result.routeState,
    etaSeconds: result.etaSeconds,
    totalDistanceM: result.totalDistanceM,
    totalDurationS: result.totalDurationS,
    snappedWaypoints: result.snappedWaypoints ?? NO_WAYPOINTS,
  };
}

/**
 * Update the route state inside a snapshot. Setting an error route clears any
 * retained snapped waypoints so an error state never carries stale snaps.
 */
export function quoteRouteSnapshotWithState(
  current: QuoteRouteSnapshot,
  state: RouteRenderState,
): QuoteRouteSnapshot {
  return state.status === 'error'
    ? { ...current, routeState: state, snappedWaypoints: NO_WAYPOINTS }
    : { ...current, routeState: state };
}

/**
 * Synchronously hide retained snapped waypoints that do not echo the current
 * Home draft inputs. When a same-shaped draft changes raw coordinates, the
 * stale quote snapshot must not apply for the render before the quote effect
 * clears/reloads it. Disabled quotes (active trip) keep their snapshot.
 */
export function quoteSnappedWaypointsForInputs(
  waypoints: readonly RouteWaypoint[],
  from: ApiPoint | null,
  to: ApiPoint | null,
  stops: readonly ApiPoint[],
  matchInputs: boolean,
): readonly RouteWaypoint[] {
  if (!matchInputs) return waypoints;
  return routeWaypointsAlignItinerary(waypoints, from, stops, to)
    ? waypoints
    : NO_WAYPOINTS;
}

/**
 * REST-driven quote: a failed route means no polyline and an API-message retry.
 * Without both endpoints nothing is requested and no fictional trip is shown.
 * Route state, totals, and route `snapped_waypoints` are applied/cleared as one
 * atomic snapshot so stale or failed responses never leak old waypoints.
 */
export function useLiveQuote(
  from: ApiPoint | null,
  to: ApiPoint | null,
  stops: readonly ApiPoint[],
  enabled: boolean,
): LiveQuote {
  const [routeResult, setRouteResultState] = useState<QuoteRouteSnapshot>(
    EMPTY_QUOTE_ROUTE_SNAPSHOT,
  );
  const [estimates, setEstimates] = useState<readonly HandlerEstimate[]>(NO_ESTIMATES);
  const [currency, setCurrency] = useState<string | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  const [loading, setLoading] = useState(false);
  const [version, setVersion] = useState(0);

  const refresh = useCallback(() => setVersion((current) => current + 1), []);
  const clearError = useCallback(() => setError(undefined), []);
  const setRouteResult = useCallback((result: RouteResultState) => {
    setRouteResultState(quoteRouteSnapshotFromResult(result));
  }, []);
  const resetRouteResult = useCallback(() => {
    setRouteResultState(EMPTY_QUOTE_ROUTE_SNAPSHOT);
  }, []);
  const setRouteState = useCallback((state: RouteRenderState) => {
    setRouteResultState((current) => quoteRouteSnapshotWithState(current, state));
  }, []);
  const setEtaSeconds = useCallback((seconds: number | undefined) => {
    setRouteResultState((current) => ({ ...current, etaSeconds: seconds }));
  }, []);

  const fromLat = from?.lat;
  const fromLng = from?.lng;
  const toLat = to?.lat;
  const toLng = to?.lng;
  const stopsKey = stops.map((stop) => `${stop.lat},${stop.lng}`).join('|');
  const hasEndpoints = fromLat !== undefined
    && fromLng !== undefined
    && toLat !== undefined
    && toLng !== undefined;

  useEffect(() => {
    // Leaving Home (matching/trip) disables new quote requests, but the
    // accepted trip must keep the last route state/estimates instead of
    // blanking the map while the ride is active.
    if (!enabled) return;
    if (
      fromLat === undefined
      || fromLng === undefined
      || toLat === undefined
      || toLng === undefined
    ) {
      setLoading(false);
      setError(undefined);
      setRouteResultState(EMPTY_QUOTE_ROUTE_SNAPSHOT);
      setEstimates(NO_ESTIMATES);
      setCurrency(undefined);
      return;
    }
    let alive = true;
    const fromPoint: ApiPoint = { lat: fromLat, lng: fromLng };
    const toPoint: ApiPoint = { lat: toLat, lng: toLng };
    const itinerary = stops.map((stop) => ({ lat: stop.lat, lng: stop.lng, label: stop.label }));
    setLoading(true);
    setError(undefined);
    setRouteResultState(EMPTY_QUOTE_ROUTE_SNAPSHOT);
    setEstimates(NO_ESTIMATES);
    setCurrency(undefined);
    // Route first: an outage message must be the route failure, not whichever
    // concurrent request happened to reject first. One server waypoint route
    // covers every ordered stop; price is only requested after route success
    // and never after the effect has gone stale.
    loadLiveQuote(
      { from: fromPoint, to: toPoint, stops: itinerary },
      {
        route: (stopsFrom, stopsTo, stopsList) =>
          riderApi.waypointRoute(stopsFrom, stopsTo, stopsList),
        price: (priceFrom, priceTo, stopsList) =>
          riderApi.price(priceFrom, priceTo, stopsList),
        isCurrent: () => alive,
      },
    )
      .then((result) => {
        if (!alive || !result) return;
        setRouteResultState(quoteRouteSnapshotFromResult(result));
        setEstimates(result.estimates);
        setCurrency(result.currency);
      })
      .catch((cause: unknown) => {
        if (!alive) return;
        setRouteResultState(EMPTY_QUOTE_ROUTE_SNAPSHOT);
        setEstimates(NO_ESTIMATES);
        setCurrency(undefined);
        setError(apiFailureMessage(cause));
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [enabled, fromLat, fromLng, toLat, toLng, stopsKey, version]);

  if (enabled && !hasEndpoints) {
    // Clearing the request draft (completed receipt Done / sign-out) must not
    // paint a stale quote for even one render while the effect resets state.
    return {
      routeState: ERROR_ROUTE,
      estimates: NO_ESTIMATES,
      etaSeconds: undefined,
      totalDistanceM: undefined,
      totalDurationS: undefined,
      currency: undefined,
      snappedWaypoints: NO_WAYPOINTS,
      error: undefined,
      loading: false,
      refresh,
      clearError,
      setRouteState,
      setEtaSeconds,
      setRouteResult,
      resetRouteResult,
    };
  }

  return {
    routeState: routeResult.routeState,
    estimates,
    etaSeconds: routeResult.etaSeconds,
    totalDistanceM: routeResult.totalDistanceM,
    totalDurationS: routeResult.totalDurationS,
    currency,
    snappedWaypoints: quoteSnappedWaypointsForInputs(
      routeResult.snappedWaypoints,
      from,
      to,
      stops,
      enabled,
    ),
    error,
    loading,
    refresh,
    clearError,
    setRouteState,
    setEtaSeconds,
    setRouteResult,
    resetRouteResult,
  };
}
