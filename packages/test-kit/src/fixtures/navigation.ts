import type {
  HandlerNavigationRouteResponse,
  HandlerSnappedWaypoint,
} from '@ride-hailing/api-client';
import { COORDS, SNAPPED_COORDS } from './constants.js';

/**
 * `snapped_waypoints` entry on route responses matching the generated emitted
 * API shape: array order is canonical (pickup, ordered stops..., dropoff) and
 * entries carry only raw/snapped coordinates. Estimate entries omit snapped
 * fields (never fabricated); tolerant clients also handle explicit null snaps.
 */
export type SnappedWaypointFixture = HandlerSnappedWaypoint;

interface WaypointInput {
  raw: { lat: number; lng: number };
  snapped?: { lat: number; lng: number } | null;
}

/** Deterministic ordered raw+snapped waypoint list; missing snaps are omitted. */
export function buildSnappedWaypoints(waypoints: readonly WaypointInput[]): SnappedWaypointFixture[] {
  return waypoints.map((waypoint) => ({
    raw_lat: waypoint.raw.lat,
    raw_lng: waypoint.raw.lng,
    ...(waypoint.snapped
      ? { snapped_lat: waypoint.snapped.lat, snapped_lng: waypoint.snapped.lng }
      : {}),
  }));
}

/** Ordered pickup -> intermediate stop -> dropoff waypoints for `roadRoute`. */
export const roadRouteWaypoints: SnappedWaypointFixture[] = buildSnappedWaypoints([
  { raw: COORDS.pickup, snapped: SNAPPED_COORDS.pickup },
  { raw: COORDS.stop, snapped: SNAPPED_COORDS.stop },
  { raw: COORDS.dropoff, snapped: SNAPPED_COORDS.dropoff },
]);

/**
 * Ready road-following geometry: the polyline starts and ends at the server's
 * snapped road projections (never the raw request pins). Raw request pins live
 * only in `snapped_waypoints[].raw_lat/raw_lng` for labels/request parity.
 */
export const roadRoute: HandlerNavigationRouteResponse = {
  polyline: [
    { lat: SNAPPED_COORDS.pickup.lat, lng: SNAPPED_COORDS.pickup.lng },
    { lat: -23.5525, lng: -46.636 },
    { lat: -23.5548, lng: -46.6425 },
    { lat: SNAPPED_COORDS.stop.lat, lng: SNAPPED_COORDS.stop.lng },
    { lat: -23.5582, lng: -46.6505 },
    { lat: SNAPPED_COORDS.dropoff.lat, lng: SNAPPED_COORDS.dropoff.lng },
  ],
  snapped_waypoints: roadRouteWaypoints,
  total_distance_m: 2094,
  total_duration_s: 190,
  total_ascent_m: 85,
  total_descent_m: 40,
  elevation_aware: true,
  is_estimate: false,
};

/**
 * Raw-pin pickup/dropoff waypoints for an estimate: snapped fields are absent
 * (the API omits nil snaps rather than fabricating or nulling them).
 */
export const estimateRouteWaypoints: SnappedWaypointFixture[] = buildSnappedWaypoints([
  { raw: COORDS.pickup },
  { raw: COORDS.dropoff },
]);

/** Same ordered waypoints with explicit null snaps for null-tolerance tests. */
export const nullSnappedRouteWaypoints: SnappedWaypointFixture[] = estimateRouteWaypoints.map((waypoint) => ({
  ...waypoint,
  snapped_lat: null,
  snapped_lng: null,
}));

const straightLineBase: Omit<HandlerNavigationRouteResponse, 'snapped_waypoints'> = {
  polyline: [
    { lat: COORDS.pickup.lat, lng: COORDS.pickup.lng },
    { lat: COORDS.dropoff.lat, lng: COORDS.dropoff.lng },
  ],
  total_distance_m: 1650,
  total_duration_s: 150,
  total_ascent_m: 0,
  total_descent_m: 0,
  elevation_aware: false,
  is_estimate: true,
};

/**
 * Raw-pin straight-line estimate: endpoints stay on the requested raw pins,
 * duration is straight-line / 11, and `snapped_waypoints` carries raw-only
 * entries (no snapped fields). The UI must fall back to raw markers and show
 * the explicit estimate banner.
 */
export const straightLineRoute: HandlerNavigationRouteResponse = {
  ...straightLineBase,
  snapped_waypoints: estimateRouteWaypoints,
};

/** Estimate variant with no `snapped_waypoints` key at all (legacy/partial). */
export const straightLineRouteWithoutWaypoints: Omit<
  HandlerNavigationRouteResponse,
  'snapped_waypoints'
> = {
  ...straightLineBase,
};

/**
 * Same raw-pin estimate with null snap fields present, covering clients that
 * tolerate null `snapped_waypoints` entries without treating them as snapped.
 */
export const straightLineRouteWithNullSnaps: HandlerNavigationRouteResponse = {
  ...straightLineBase,
  snapped_waypoints: nullSnappedRouteWaypoints,
};
