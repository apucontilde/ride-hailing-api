import { useCallback, useEffect, useRef, useState } from 'react';
import type { HandlerNavigationRouteResponse } from '@ride-hailing/api-client';
import { routeStateFromResponse, type RouteRenderState } from '@poc/mapkit';
import { driverApi } from '../../api/client';
import { isRetryable, publicMessage } from '../../core/errors';
import { optionalNumber } from '../../core/model';
import type { LatLng } from '../../core/model';
import { isValidLocation } from './locator';

export interface DriverRoute {
  readonly state: RouteRenderState;
  readonly error: string | undefined;
  /** ETA from the API, including the 300 "unknown" sentinel. */
  readonly etaSeconds: number | undefined;
  readonly retry: () => void;
  readonly retryable: boolean;
}

/** Ignore sub-10 m origin jitter while still refreshing after meaningful movement. */
const ROUTE_ORIGIN_REFRESH_METERS = 10;
const EARTH_RADIUS_METERS = 6_371_000;

function coordinatesFrom(response: HandlerNavigationRouteResponse): readonly LatLng[] | undefined {
  if (!Array.isArray(response.polyline)) return undefined;
  const points: LatLng[] = [];
  for (const point of response.polyline) {
    if (optionalNumber(point.lat) === undefined || optionalNumber(point.lng) === undefined) continue;
    points.push({ lat: point.lat as number, lng: point.lng as number });
  }
  return points.length > 0 ? points : undefined;
}

function samePoint(a: LatLng, b: LatLng): boolean {
  return a.lat === b.lat && a.lng === b.lng;
}

function distanceMeters(a: LatLng, b: LatLng): number {
  const toRadians = (degrees: number): number => (degrees * Math.PI) / 180;
  const lat1 = toRadians(a.lat);
  const lat2 = toRadians(b.lat);
  const deltaLat = toRadians(b.lat - a.lat);
  const deltaLng = toRadians(b.lng - a.lng);
  const sinLat = Math.sin(deltaLat / 2);
  const sinLng = Math.sin(deltaLng / 2);
  const h = sinLat * sinLat + Math.cos(lat1) * Math.cos(lat2) * sinLng * sinLng;
  return 2 * EARTH_RADIUS_METERS * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * One honest route state shared by the online, offer and trip surfaces. An
 * error means no geometry at all; an estimate keeps only API-returned geometry.
 *
 * Location updates are coalesced rather than canceling an in-flight request:
 * one route/ETA pair runs at a time, with only the latest pending origin/target
 * waiting behind it. That keeps the live line visible during normal movement
 * instead of dropping every response when fixes arrive faster than the API.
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

  const mountedRef = useRef(true);
  const generationRef = useRef(0);
  const pendingRef = useRef<{ from: LatLng; to: LatLng } | undefined>(undefined);
  const inFlightRef = useRef(false);
  const lastRequestedRef = useRef<{ from: LatLng; to: LatLng } | undefined>(undefined);
  const lastFailedRef = useRef(false);
  const lastVersionRef = useRef(version);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const pump = useCallback(async (): Promise<void> => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    try {
      while (mountedRef.current && pendingRef.current !== undefined) {
        const request = pendingRef.current;
        pendingRef.current = undefined;
        const generation = generationRef.current;
        const route = driverApi.getRoute(request.from, request.to)
          .then((response) => {
            if (!mountedRef.current || generation !== generationRef.current) return;
            const points = coordinatesFrom(response);
            const next = routeStateFromResponse(
              points ? { polyline: points, is_estimate: response.is_estimate } : null,
            );
            setState(next);
            setError(undefined);
            setRetryable(next.status === 'error');
            lastFailedRef.current = next.status === 'error';
          })
          .catch((cause: unknown) => {
            if (!mountedRef.current || generation !== generationRef.current) return;
            // A newer request is already queued; let it settle instead of flashing an error.
            if (pendingRef.current !== undefined) return;
            setState({ status: 'error' });
            setError(publicMessage(cause));
            setRetryable(isRetryable(cause));
            lastFailedRef.current = true;
          });
        // ETA is a separate read: a failed ETA must not erase an otherwise ready route.
        const eta = driverApi.getEta(request.from, request.to)
          .then((response) => {
            if (!mountedRef.current || generation !== generationRef.current) return;
            setEtaSeconds(optionalNumber(response.eta_seconds));
          })
          .catch(() => {
            if (!mountedRef.current || generation !== generationRef.current) return;
            setEtaSeconds(undefined);
          });
        await Promise.all([route, eta]);
      }
    } finally {
      inFlightRef.current = false;
    }
  }, []);

  useEffect(() => {
    const invalidate = (): void => {
      generationRef.current += 1;
      pendingRef.current = undefined;
      lastRequestedRef.current = undefined;
      lastFailedRef.current = false;
      lastVersionRef.current = version;
      setState({ status: 'error' });
      setError(undefined);
      setEtaSeconds(undefined);
      setRetryable(false);
    };

    if (fromLat === undefined || fromLng === undefined || toLat === undefined || toLng === undefined) {
      invalidate();
      return;
    }
    const start: LatLng = { lat: fromLat, lng: fromLng };
    const end: LatLng = { lat: toLat, lng: toLng };
    if (!isValidLocation(start) || !isValidLocation(end)) {
      invalidate();
      return;
    }

    const retryChanged = lastVersionRef.current !== version;
    lastVersionRef.current = version;
    const previous = lastRequestedRef.current;
    const jitterOnly = previous !== undefined
      && samePoint(previous.to, end)
      && !retryChanged
      && !lastFailedRef.current
      && distanceMeters(previous.from, start) < ROUTE_ORIGIN_REFRESH_METERS;
    if (jitterOnly) return;

    lastRequestedRef.current = { from: start, to: end };
    pendingRef.current = { from: start, to: end };
    void pump();
  }, [fromLat, fromLng, toLat, toLng, version, pump]);

  return { state, error, etaSeconds, retry, retryable };
}
