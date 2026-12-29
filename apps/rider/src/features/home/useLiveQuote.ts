import { useCallback, useEffect, useState } from 'react';
import { hasKnownEta, type HandlerEstimate } from '@ride-hailing/api-client';
import type { RouteRenderState } from '@poc/mapkit';
import { apiFailureMessage, riderApi, type ApiPoint } from '../../services/api';
import { routeStateFromApi } from '../map/route';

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
  /** Trip-stage destination changes refresh only the route, not the quote. */
  readonly setRouteState: (state: RouteRenderState) => void;
  readonly setEtaSeconds: (seconds: number | undefined) => void;
}

const ERROR_ROUTE: RouteRenderState = { status: 'error' };

function finiteNumber(value: number | undefined): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/**
 * REST-driven quote: a failed leg means no polyline and an API-message retry.
 * Without both endpoints nothing is requested and no fictional trip is shown.
 */
export function useLiveQuote(
  from: ApiPoint | null,
  to: ApiPoint | null,
  stops: readonly ApiPoint[],
  enabled: boolean,
): LiveQuote {
  const [routeState, setRouteState] = useState<RouteRenderState>(ERROR_ROUTE);
  const [estimates, setEstimates] = useState<readonly HandlerEstimate[]>([]);
  const [etaSeconds, setEtaSeconds] = useState<number | undefined>(undefined);
  const [totalDistanceM, setTotalDistanceM] = useState<number | undefined>(undefined);
  const [totalDurationS, setTotalDurationS] = useState<number | undefined>(undefined);
  const [currency, setCurrency] = useState<string | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  const [loading, setLoading] = useState(false);
  const [version, setVersion] = useState(0);

  const refresh = useCallback(() => setVersion((current) => current + 1), []);
  const clearError = useCallback(() => setError(undefined), []);

  const fromLat = from?.lat;
  const fromLng = from?.lng;
  const toLat = to?.lat;
  const toLng = to?.lng;
  const stopsKey = stops.map((stop) => `${stop.lat},${stop.lng}`).join('|');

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
      setEstimates([]);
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
    // Route first: an outage message must be the route failure, not whichever
    // concurrent request happened to reject first.
    riderApi.route(fromPoint, toPoint)
      .then(async (route) => {
        const price = await riderApi.price(fromPoint, toPoint, itinerary);
        if (!alive) return;
        setRouteState(routeStateFromApi(route, false));
        setEtaSeconds(hasKnownEta(route.total_duration_s) ? route.total_duration_s : undefined);
        setTotalDistanceM(finiteNumber(route.total_distance_m));
        setTotalDurationS(finiteNumber(route.total_duration_s));
        const list = Array.isArray(price.estimates) ? price.estimates : [];
        setEstimates(list);
        setCurrency(list.find((estimate) => estimate.currency !== undefined)?.currency);
      })
      .catch((cause: unknown) => {
        if (!alive) return;
        setRouteState(ERROR_ROUTE);
        setEtaSeconds(undefined);
        setTotalDistanceM(undefined);
        setTotalDurationS(undefined);
        setEstimates([]);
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
  };
}
