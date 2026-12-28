import { useCallback, useEffect, useState } from 'react';
import { hasKnownEta, type Estimate } from '@ride-hailing/api-client';
import type { RouteRenderState } from '@poc/mapkit';
import { apiFailureMessage, riderApi, type ApiPoint } from '../../services/api';
import { routeStateFromApi } from '../map/route';

export interface LiveQuote {
  readonly routeState: RouteRenderState;
  readonly estimates: readonly Estimate[];
  readonly etaSeconds: number | undefined;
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

/** REST-driven quote: a failed leg means no polyline and an API-message retry. */
export function useLiveQuote(from: ApiPoint, to: ApiPoint, enabled: boolean): LiveQuote {
  const [routeState, setRouteState] = useState<RouteRenderState>(ERROR_ROUTE);
  const [estimates, setEstimates] = useState<readonly Estimate[]>([]);
  const [etaSeconds, setEtaSeconds] = useState<number | undefined>(undefined);
  const [currency, setCurrency] = useState<string | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  const [loading, setLoading] = useState(false);
  const [version, setVersion] = useState(0);

  const refresh = useCallback(() => setVersion((current) => current + 1), []);
  const clearError = useCallback(() => setError(undefined), []);

  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    setLoading(true);
    setError(undefined);
    setRouteState(ERROR_ROUTE);
    setEtaSeconds(undefined);
    // Route first: an outage message must be the route failure, not whichever
    // concurrent request happened to reject first.
    riderApi.route(from, to)
      .then(async (route) => {
        const price = await riderApi.price(from, to);
        if (!alive) return;
        setRouteState(routeStateFromApi(route, false));
        setEtaSeconds(hasKnownEta(route.total_duration_s) ? route.total_duration_s : undefined);
        const list = Array.isArray(price.estimates) ? price.estimates : [];
        setEstimates(list);
        setCurrency(list.find((estimate) => estimate.currency !== undefined)?.currency);
      })
      .catch((cause: unknown) => {
        if (!alive) return;
        setRouteState(ERROR_ROUTE);
        setEstimates([]);
        setError(apiFailureMessage(cause));
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [enabled, from.lat, from.lng, to.lat, to.lng, version]);

  return {
    routeState,
    estimates,
    etaSeconds,
    currency,
    error,
    loading,
    refresh,
    clearError,
    setRouteState,
    setEtaSeconds,
  };
}
