import { useCallback, useEffect, useState } from 'react';
import type { HandlerEstimate } from '@ride-hailing/api-client';
import type { RouteRenderState } from '@poc/mapkit';
import { apiFailureMessage, riderApi, type ApiPoint } from '../../services/api';
import { loadLiveQuote } from './quoteLoader';

export interface RouteResultState {
  readonly routeState: RouteRenderState;
  readonly etaSeconds: number | undefined;
  readonly totalDistanceM: number | undefined;
  readonly totalDurationS: number | undefined;
}

export interface LiveQuote {
  readonly routeState: RouteRenderState;
  readonly estimates: readonly HandlerEstimate[];
  readonly etaSeconds: number | undefined;
  readonly totalDistanceM: number | undefined;
  readonly totalDurationS: number | undefined;
  readonly currency: string | undefined;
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

/**
 * REST-driven quote: a failed route means no polyline and an API-message retry.
 * Without both endpoints nothing is requested and no fictional trip is shown.
 */
export function useLiveQuote(
  from: ApiPoint | null,
  to: ApiPoint | null,
  stops: readonly ApiPoint[],
  enabled: boolean,
): LiveQuote {
  const [routeState, setRouteState] = useState<RouteRenderState>(ERROR_ROUTE);
  const [estimates, setEstimates] = useState<readonly HandlerEstimate[]>(NO_ESTIMATES);
  const [etaSeconds, setEtaSeconds] = useState<number | undefined>(undefined);
  const [totalDistanceM, setTotalDistanceM] = useState<number | undefined>(undefined);
  const [totalDurationS, setTotalDurationS] = useState<number | undefined>(undefined);
  const [currency, setCurrency] = useState<string | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  const [loading, setLoading] = useState(false);
  const [version, setVersion] = useState(0);

  const refresh = useCallback(() => setVersion((current) => current + 1), []);
  const clearError = useCallback(() => setError(undefined), []);
  const setRouteResult = useCallback((result: RouteResultState) => {
    setRouteState(result.routeState);
    setEtaSeconds(result.etaSeconds);
    setTotalDistanceM(result.totalDistanceM);
    setTotalDurationS(result.totalDurationS);
  }, []);
  const resetRouteResult = useCallback(() => {
    setRouteState(ERROR_ROUTE);
    setEtaSeconds(undefined);
    setTotalDistanceM(undefined);
    setTotalDurationS(undefined);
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
      setRouteState(ERROR_ROUTE);
      setEtaSeconds(undefined);
      setTotalDistanceM(undefined);
      setTotalDurationS(undefined);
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
    setRouteState(ERROR_ROUTE);
    setEtaSeconds(undefined);
    setTotalDistanceM(undefined);
    setTotalDurationS(undefined);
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
        setRouteState(result.routeState);
        setEtaSeconds(result.etaSeconds);
        setTotalDistanceM(result.totalDistanceM);
        setTotalDurationS(result.totalDurationS);
        setEstimates(result.estimates);
        setCurrency(result.currency);
      })
      .catch((cause: unknown) => {
        if (!alive) return;
        setRouteState(ERROR_ROUTE);
        setEtaSeconds(undefined);
        setTotalDistanceM(undefined);
        setTotalDurationS(undefined);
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
    routeState,
    estimates,
    etaSeconds,
    totalDistanceM,
    totalDurationS,
    currency,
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
