import { useCallback, useEffect, useRef, useState } from 'react';
import { isValidLocation, type RouteRenderState } from '@poc/mapkit';
import { driverApi } from '../../api/client';
import type { LatLng } from '../../core/model';
import { loadDriverRoute, type DriverRouteInput } from './routeLoader';

export interface DriverRoute {
  readonly state: RouteRenderState;
  readonly error: string | undefined;
  /** Stop-aware route duration from `total_duration_s` (300 remains unknown). */
  readonly etaSeconds: number | undefined;
  readonly retry: () => void;
  readonly retryable: boolean;
}

/** Ignore sub-10 m origin jitter while still refreshing after meaningful movement. */
const ROUTE_ORIGIN_REFRESH_METERS = 10;
const EARTH_RADIUS_METERS = 6_371_000;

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

function waypointKey(waypoints: readonly LatLng[] | undefined): string | undefined {
  if (!Array.isArray(waypoints) || waypoints.length === 0) return undefined;
  if (!waypoints.every((point) => isValidLocation(point))) return undefined;
  return waypoints.map((point) => `${point.lat},${point.lng}`).join(';');
}

/**
 * One honest route state shared by the online, offer and trip surfaces. Calls
 * the generated `POST /navigation/route` once with the ordered waypoints; the
 * response `total_duration_s` is the stop-aware route ETA (no separate legacy
 * ETA read). Error means no geometry at all; an estimate keeps only
 * API-returned geometry.
 *
 * Location updates are coalesced rather than canceling an in-flight request:
 * one route/ETA request runs at a time, with only the latest pending origin/
 * waypoints waiting behind it. Jitter is ignored unless waypoints changed or a
 * retry was requested.
 */
export function useDriverRoute(
  from: LatLng | undefined,
  waypoints: readonly LatLng[] | undefined,
): DriverRoute {
  const [state, setState] = useState<RouteRenderState>({ status: 'error' });
  const [error, setError] = useState<string | undefined>(undefined);
  const [etaSeconds, setEtaSeconds] = useState<number | undefined>(undefined);
  const [retryable, setRetryable] = useState(false);
  const [version, setVersion] = useState(0);

  const retry = useCallback(() => setVersion((current) => current + 1), []);

  const fromLat = from?.lat;
  const fromLng = from?.lng;
  const waypointsKey = waypointKey(waypoints);

  const mountedRef = useRef(true);
  const generationRef = useRef(0);
  const pendingRef = useRef<DriverRouteInput | undefined>(undefined);
  const inFlightRef = useRef(false);
  const lastRequestedRef = useRef<{ readonly from: LatLng; readonly key: string } | undefined>(undefined);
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
        const result = await loadDriverRoute(
          { route: (origin, ordered) => driverApi.getWaypointRoute(origin, ordered) },
          request,
          () => mountedRef.current && generation === generationRef.current,
        );
        if (!result || !mountedRef.current || generation !== generationRef.current) continue;
        // A newer request is already queued; let it settle instead of flashing
        // a transient error for the superseded request.
        if (result.failed && result.error !== undefined && pendingRef.current !== undefined) continue;
        setState(result.state);
        setError(result.error);
        setEtaSeconds(result.etaSeconds);
        setRetryable(result.retryable);
        lastFailedRef.current = result.failed;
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

    if (
      fromLat === undefined
      || fromLng === undefined
      || waypointsKey === undefined
    ) {
      invalidate();
      return;
    }
    const start: LatLng = { lat: fromLat, lng: fromLng };
    if (!isValidLocation(start)) {
      invalidate();
      return;
    }
    const ordered: readonly LatLng[] = (waypoints ?? []).map((point) => ({
      lat: point.lat,
      lng: point.lng,
    }));
    if (ordered.length === 0) {
      invalidate();
      return;
    }

    const retryChanged = lastVersionRef.current !== version;
    lastVersionRef.current = version;
    const previous = lastRequestedRef.current;
    const jitterOnly = previous !== undefined
      && previous.key === waypointsKey
      && !retryChanged
      && !lastFailedRef.current
      && distanceMeters(previous.from, start) < ROUTE_ORIGIN_REFRESH_METERS;
    if (jitterOnly) return;

    lastRequestedRef.current = { from: start, key: waypointsKey };
    pendingRef.current = { from: start, waypoints: ordered };
    void pump();
  }, [fromLat, fromLng, waypointsKey, version, pump]);

  return { state, error, etaSeconds, retry, retryable };
}
