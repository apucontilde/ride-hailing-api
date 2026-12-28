import { useCallback, useEffect, useState } from 'react';
import type { HandlerNavigationRouteResponse } from '@ride-hailing/api-client';
import { routeStateFromResponse, type RouteRenderState } from '@poc/mapkit';
import { driverApi } from '../../api/client';
import { isRetryable, publicMessage } from '../../core/errors';
import { optionalNumber } from '../../core/model';
import type { LatLng } from '../../core/model';

export interface DriverRoute {
  readonly state: RouteRenderState;
  readonly error: string | undefined;
  /** ETA from the API, including the 300 "unknown" sentinel. */
  readonly etaSeconds: number | undefined;
  readonly retry: () => void;
  readonly retryable: boolean;
}

function coordinatesFrom(response: HandlerNavigationRouteResponse): readonly LatLng[] | undefined {
  if (!Array.isArray(response.polyline)) return undefined;
  const points: LatLng[] = [];
  for (const point of response.polyline) {
    if (optionalNumber(point.lat) === undefined || optionalNumber(point.lng) === undefined) continue;
    points.push({ lat: point.lat as number, lng: point.lng as number });
  }
  return points.length > 0 ? points : undefined;
}

/**
 * One honest route state shared by the online, offer and trip surfaces. An
 * error means no geometry at all; an estimate keeps only API-returned geometry.
 */
export function useDriverRoute(from: LatLng | undefined, to: LatLng | undefined): DriverRoute {
  const [state, setState] = useState<RouteRenderState>({ status: 'ready', coordinates: [] });
  const [error, setError] = useState<string | undefined>(undefined);
  const [etaSeconds, setEtaSeconds] = useState<number | undefined>(undefined);
  const [retryable, setRetryable] = useState(false);
  const [version, setVersion] = useState(0);

  const retry = useCallback(() => setVersion((current) => current + 1), []);

  const fromLat = from?.lat;
  const fromLng = from?.lng;
  const toLat = to?.lat;
  const toLng = to?.lng;

  useEffect(() => {
    if (fromLat === undefined || fromLng === undefined || toLat === undefined || toLng === undefined) {
      setState({ status: 'ready', coordinates: [] });
      setError(undefined);
      setEtaSeconds(undefined);
      setRetryable(false);
      return undefined;
    }
    const start: LatLng = { lat: fromLat, lng: fromLng };
    const end: LatLng = { lat: toLat, lng: toLng };
    let alive = true;
    setError(undefined);

    void driverApi.getRoute(start, end)
      .then((response) => {
        if (!alive) return;
        const next = routeStateFromResponse(
          coordinatesFrom(response) ? { polyline: coordinatesFrom(response), is_estimate: response.is_estimate } : null,
        );
        setState(next);
        setRetryable(next.status === 'error');
      })
      .catch((cause: unknown) => {
        if (!alive) return;
        setState({ status: 'error' });
        setError(publicMessage(cause));
        setRetryable(isRetryable(cause));
      });

    // ETA is a separate read: a failed ETA must not erase an otherwise ready route.
    void driverApi.getEta(start, end)
      .then((response) => {
        if (alive) setEtaSeconds(optionalNumber(response.eta_seconds));
      })
      .catch(() => {
        if (alive) setEtaSeconds(undefined);
      });

    return () => {
      alive = false;
    };
  }, [fromLat, fromLng, toLat, toLng, version]);

  return { state, error, etaSeconds, retry, retryable };
}
