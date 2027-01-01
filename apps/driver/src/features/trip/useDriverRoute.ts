import { useCallback, useEffect, useRef, useState } from 'react';
import { isValidLocation, type RouteRenderState } from '@poc/mapkit';
import { driverApi } from '../../api/client';
import type { LatLng } from '../../core/model';
import {
  loadDriverRoute,
  type DriverRouteInput,
  type DriverRouteLoadDeps,
  type DriverRouteLoadResult,
} from './routeLoader';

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

/**
 * Raw request key for ordered waypoints: only `lat`/`lng` participate, so
 * snapped-only ride hydration never alters the route effect dependencies.
 */
export function routeWaypointKey(waypoints: readonly LatLng[] | undefined): string | undefined {
  if (!Array.isArray(waypoints) || waypoints.length === 0) return undefined;
  if (!waypoints.every((point) => isValidLocation(point))) return undefined;
  return waypoints.map((point) => `${point.lat},${point.lng}`).join(';');
}

export interface DriverRouteRequestPlan {
  /** Raw driver origin copy (never snapped). */
  readonly from: LatLng;
  /** Raw ordered waypoints copy (never snapped). */
  readonly waypoints: readonly LatLng[];
  readonly key: string;
}

/**
 * Build the raw-only route request plan. Extra fields on point objects (for
 * example normalized `snappedLat`/`snappedLng` from ride hydration) are
 * dropped, and `key` changes only when raw coordinates change.
 */
export function planDriverRouteRequest(
  from: LatLng | undefined,
  waypoints: readonly LatLng[] | undefined,
): DriverRouteRequestPlan | undefined {
  if (!isValidLocation(from)) return undefined;
  const key = routeWaypointKey(waypoints);
  if (key === undefined || !Array.isArray(waypoints)) return undefined;
  return {
    from: { lat: from.lat, lng: from.lng },
    waypoints: waypoints.map((point) => ({ lat: point.lat, lng: point.lng })),
    key,
  };
}

/**
 * Request/result coordinator behind `useDriverRoute` (pure, React-free so the
 * stage-switch and coalescing rules are unit-testable):
 *
 * - One request runs at a time; only the latest pending origin/waypoints waits
 *   behind it (an in-flight request is never canceled).
 * - The waypoint key is the stage/itinerary identity (driver→pickup vs
 *   driver→stops→destination). Changing it bumps the generation and clears the
 *   displayed result immediately, so a superseded enroute response can never
 *   leak across the confirmed `in_progress` switch (and a full-itinerary
 *   response can never appear pre-start).
 * - Same-key origin updates keep the live geometry visible while the coalesced
 *   refresh runs; sub-10 m jitter is ignored unless waypoints changed or a
 *   retry was requested.
 */
export interface DriverRouteCoordinatorCallbacks {
  readonly onResult: (key: string, result: DriverRouteLoadResult) => void;
  readonly onClear: () => void;
}

export interface DriverRouteCoordinator {
  start: () => void;
  dispose: () => void;
  update: (input: DriverRouteInput | undefined, version: number) => void;
}

export function createDriverRouteCoordinator(
  route: DriverRouteLoadDeps['route'],
  callbacks: DriverRouteCoordinatorCallbacks,
): DriverRouteCoordinator {
  let active = true;
  let generation = 0;
  let inFlight = false;
  let pending: (DriverRouteInput & { readonly key: string }) | undefined;
  let lastRequested: { readonly from: LatLng; readonly key: string } | undefined;
  let lastFailed = false;
  let lastVersion = 0;
  let lastKey: string | undefined;

  const invalidate = (): void => {
    generation += 1;
    pending = undefined;
    lastRequested = undefined;
    lastFailed = false;
    lastKey = undefined;
    callbacks.onClear();
  };

  const pump = async (): Promise<void> => {
    if (inFlight) return;
    inFlight = true;
    try {
      while (active && pending !== undefined) {
        const request = pending;
        pending = undefined;
        const requestGeneration = generation;
        const result = await loadDriverRoute(
          { route },
          { from: request.from, waypoints: request.waypoints },
          () => active && requestGeneration === generation,
        );
        if (!result || !active || requestGeneration !== generation) continue;
        // A newer same-key request is already queued; let it settle instead of
        // flashing a transient error for the superseded request.
        if (result.failed && result.error !== undefined && pending !== undefined) continue;
        lastFailed = result.failed;
        callbacks.onResult(request.key, result);
      }
    } finally {
      inFlight = false;
    }
  };

  return {
    start: () => {
      active = true;
    },
    dispose: () => {
      active = false;
      generation += 1;
      pending = undefined;
    },
    update: (input, version) => {
      if (!active) return;
      if (!input) {
        invalidate();
        return;
      }
      const plan = planDriverRouteRequest(input.from, input.waypoints);
      if (!plan) {
        invalidate();
        return;
      }
      const retryChanged = lastVersion !== version;
      lastVersion = version;
      if (lastKey !== plan.key) {
        generation += 1;
        pending = undefined;
        lastRequested = undefined;
        lastFailed = false;
        lastKey = plan.key;
        callbacks.onClear();
      }
      const start = plan.from;
      const previous = lastRequested;
      const jitterOnly = previous !== undefined
        && previous.key === plan.key
        && !retryChanged
        && !lastFailed
        && distanceMeters(previous.from, start) < ROUTE_ORIGIN_REFRESH_METERS;
      if (jitterOnly) return;

      lastRequested = { from: start, key: plan.key };
      pending = { from: start, waypoints: plan.waypoints, key: plan.key };
      void pump();
    },
  };
}

/**
 * One honest route state shared by the online, offer and trip surfaces. Calls
 * the generated `POST /navigation/route` once with the ordered waypoints; the
 * response `total_duration_s` is the stop-aware route ETA (no separate legacy
 * ETA read). Error means no geometry at all; an estimate keeps only
 * API-returned geometry.
 *
 * Request inputs are raw coordinates only. The effect dependencies are the raw
 * origin lat/lng and raw waypoint key, so snapped-only ride hydration or
 * destination-snap updates that leave raw coordinates unchanged issue no route
 * request.
 */
export function useDriverRoute(
  from: LatLng | undefined,
  waypoints: readonly LatLng[] | undefined,
): DriverRoute {
  const [result, setResult] = useState<
    { readonly key: string; readonly value: DriverRouteLoadResult } | undefined
  >(undefined);
  const [version, setVersion] = useState(0);

  const retry = useCallback(() => setVersion((current) => current + 1), []);

  const coordinatorRef = useRef<DriverRouteCoordinator | undefined>(undefined);
  if (coordinatorRef.current === undefined) {
    coordinatorRef.current = createDriverRouteCoordinator(
      (origin, ordered) => driverApi.getWaypointRoute(origin, ordered),
      {
        onResult: (key, value) => setResult({ key, value }),
        onClear: () => setResult(undefined),
      },
    );
  }

  useEffect(() => {
    const coordinator = coordinatorRef.current;
    coordinator?.start();
    return () => coordinator?.dispose();
  }, []);

  const fromLat = from?.lat;
  const fromLng = from?.lng;
  const waypointsKey = routeWaypointKey(waypoints);

  useEffect(() => {
    coordinatorRef.current?.update(
      fromLat === undefined || fromLng === undefined || waypointsKey === undefined
        ? undefined
        : { from: { lat: fromLat, lng: fromLng }, waypoints: waypoints ?? [] },
      version,
    );
  }, [fromLat, fromLng, waypointsKey, version]);

  const current = fromLat !== undefined
    && fromLng !== undefined
    && waypointsKey !== undefined
    && result !== undefined
    && result.key === waypointsKey
    ? result.value
    : undefined;

  return {
    state: current?.state ?? { status: 'error' },
    error: current?.error,
    etaSeconds: current?.etaSeconds,
    retry,
    retryable: current?.retryable ?? false,
  };
}
