import {
  displayPointForRoute,
  displayStop,
  isRawEstimateRoute,
  markerStops,
  type LatLng,
  type RouteRenderState,
  type SnapPair,
} from '@poc/mapkit';
import type { MapPoint } from '../map/types';
import {
  parseRiderRideEndpointSnaps,
  parseRiderRideEndpoints,
  parseRiderStops,
  parseSnapPair,
  type RiderRideEndpoint,
  type RiderRideStop,
  type RideStopInput,
} from './stops';

/**
 * One parsed additive route `snapped_waypoints` entry; `lat`/`lng` stay raw.
 * The emitted API only sends raw/snapped coordinates; optional `kind`/`sequence`
 * are tolerated extras (never required) for tolerant parsing/alignment.
 */
export interface RouteWaypoint extends LatLng, SnapPair {
  readonly kind?: string;
  readonly sequence?: number;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function parseRawPoint(lat: unknown, lng: unknown): LatLng | undefined {
  if (typeof lat !== 'number' || typeof lng !== 'number') return undefined;
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return undefined;
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return undefined;
  if (lat === 0 && lng === 0) return undefined;
  return { lat, lng };
}

/**
 * Parse route `snapped_waypoints` entries from an unknown route response or
 * waypoint array. Accepts either an array or a route response object carrying
 * `snapped_waypoints`. Entries keep their array order (canonical pickup,
 * ordered stops..., dropoff); the emitted API carries only raw/snapped
 * coordinates, while optional extra `kind`/`sequence` metadata is preserved if
 * present. Raw coordinates are normalized to `lat`/`lng`, and malformed/
 * one-sided/non-finite/out-of-range/`(0, 0)` snaps are omitted so the waypoint
 * falls back to raw. Entries with invalid raw coordinates are skipped (callers
 * fall back to raw when the ordered list cannot align).
 */
export function parseRouteWaypoints(value: unknown): RouteWaypoint[] {
  const root = asRecord(value);
  const rawList: readonly unknown[] = Array.isArray(value)
    ? value
    : Array.isArray(root?.snapped_waypoints)
      ? root.snapped_waypoints
      : [];
  const parsed: RouteWaypoint[] = [];
  for (const entry of rawList) {
    const record = asRecord(entry);
    if (!record) continue;
    const rawLat = typeof record.raw_lat === 'number' ? record.raw_lat : record.lat;
    const rawLng = typeof record.raw_lng === 'number' ? record.raw_lng : record.lng;
    const raw = parseRawPoint(rawLat, rawLng);
    if (!raw) continue;
    const snapped = parseSnapPair(record.snapped_lat, record.snapped_lng)
      ?? parseSnapPair(record.snappedLat, record.snappedLng);
    const kind = typeof record.kind === 'string' && record.kind.length > 0
      ? record.kind
      : undefined;
    const sequenceRaw = record.sequence;
    const sequence = typeof sequenceRaw === 'number' && Number.isFinite(sequenceRaw)
      ? sequenceRaw
      : undefined;
    parsed.push({
      lat: raw.lat,
      lng: raw.lng,
      ...(kind === undefined ? {} : { kind }),
      ...(sequence === undefined ? {} : { sequence }),
      ...(snapped ?? {}),
    });
  }
  return parsed;
}

/**
 * True when parsed route waypoints align in count/order with the current raw
 * itinerary AND echo its raw coordinates exactly (with optional `kind` matching
 * pickup/stop/dropoff order). Only echoed raw values count; there is no
 * proximity/geometry matching, so a stale snapshot from a same-shaped previous
 * draft cannot snap new endpoints.
 */
export function routeWaypointsAlignItinerary(
  waypoints: readonly RouteWaypoint[],
  pickup: MapPoint | null | undefined,
  stops: readonly MapPoint[] | null | undefined,
  dropoff: MapPoint | null | undefined,
): boolean {
  const expected: Array<{ readonly raw: LatLng; readonly kind: string }> = [];
  if (pickup) expected.push({ raw: pickup, kind: 'pickup' });
  for (const stop of Array.isArray(stops) ? stops : []) {
    if (stop) expected.push({ raw: stop, kind: 'stop' });
  }
  if (dropoff) expected.push({ raw: dropoff, kind: 'dropoff' });
  if (expected.length === 0 || waypoints.length !== expected.length) return false;
  return waypoints.every((waypoint, index) => {
    const target = expected[index];
    return target !== undefined
      && (waypoint.kind === undefined || waypoint.kind === target.kind)
      && waypoint.lat === target.raw.lat
      && waypoint.lng === target.raw.lng;
  });
}

export interface RouteDisplayMarkersInput {
  readonly pickup?: MapPoint | null;
  readonly dropoff?: MapPoint | null;
  readonly stops?: readonly MapPoint[] | null;
  readonly route?: Pick<RouteRenderState, 'status'> | null;
  /**
   * Parsed `RouteWaypoint[]`, the raw route response, or its
   * `snapped_waypoints` array; parsed structurally by {@link parseRouteWaypoints}.
   */
  readonly waypoints?: unknown;
}

export interface RouteDisplayMarkers {
  readonly pickup?: MapPoint;
  readonly stops: readonly MapPoint[];
  readonly dropoff?: MapPoint;
}

/**
 * Resolve Home/quote display markers from raw composer points plus the route's
 * ordered `snapped_waypoints` (pickup, stops..., dropoff in request order).
 * Raw labels/addresses/ids are preserved by applying only the snapped pair to
 * the raw point. A ready route uses valid snapped coordinates else raw; an
 * `estimate` route forces raw coordinates for the whole itinerary so markers
 * agree with the raw estimate line. Absent/misaligned/malformed waypoints —
 * including a stale same-shaped snapshot whose raw coordinates do not echo the
 * current raw itinerary — fall back to the raw itinerary without dropping any
 * marker.
 */
export function resolveRouteDisplayMarkers(
  input: RouteDisplayMarkersInput,
): RouteDisplayMarkers {
  const pickup = input.pickup ?? undefined;
  const dropoff = input.dropoff ?? undefined;
  const stops = Array.isArray(input.stops) ? input.stops : [];
  const route = input.route ?? null;
  const waypoints = parseRouteWaypoints(input.waypoints);
  const aligned = routeWaypointsAlignItinerary(waypoints, pickup, stops, dropoff);
  if (!aligned) {
    return {
      ...(pickup === undefined ? {} : { pickup }),
      stops: [...stops],
      ...(dropoff === undefined ? {} : { dropoff }),
    };
  }
  let cursor = 0;
  const nextWaypoint = (): RouteWaypoint | undefined => waypoints[cursor++];
  const resolvedPickup = pickup === undefined
    ? undefined
    : displayPointForRoute(pickup, nextWaypoint(), route);
  const resolvedStops = stops.map((stop) =>
    displayPointForRoute(stop, nextWaypoint(), route));
  const resolvedDropoff = dropoff === undefined
    ? undefined
    : displayPointForRoute(dropoff, nextWaypoint(), route);
  return {
    ...(resolvedPickup === undefined ? {} : { pickup: resolvedPickup }),
    stops: resolvedStops,
    ...(resolvedDropoff === undefined ? {} : { dropoff: resolvedDropoff }),
  };
}

export interface TripDisplayMarkersInput {
  readonly pickup?: MapPoint | null;
  readonly dropoff?: MapPoint | null;
  readonly ride?: unknown;
  readonly stops?: readonly RideStopInput[] | null;
  readonly route?: Pick<RouteRenderState, 'status'> | null;
}

export interface TripDisplayMarkers {
  readonly pickup?: MapPoint;
  readonly dropoff?: MapPoint;
  /** Pending intermediate stop markers in sequence order (destination never included). */
  readonly stops: readonly MapPoint[];
  /** Display-resolved pending stop rows preserving address/kind/status/sequence/passed_at/snap metadata. */
  readonly stopRows: readonly RiderRideStop[];
}

function rawEndpointPoint(
  raw: MapPoint | null | undefined,
  endpoint: RiderRideEndpoint | undefined,
): MapPoint | undefined {
  if (raw !== null && raw !== undefined) return raw;
  if (!endpoint) return undefined;
  return {
    lat: endpoint.lat,
    lng: endpoint.lng,
    ...(endpoint.address === undefined ? {} : { label: endpoint.address }),
  };
}

/**
 * Resolve trip/matching display markers from authoritative ride/stop snapped
 * fields with raw draft/ride fallback:
 * - pickup uses valid `ride.pickup_snapped_lat/lng` else raw ride/draft pickup;
 * - dropoff uses valid `ride.dropoff_snapped_lat/lng` else raw destination/draft
 *   dropoff (the top-level dropoff, never the destination sentinel row);
 * - pending intermediate stops only, in sequence order, each with its valid
 *   stop snap else raw, preserving address/kind/status/sequence/passed_at;
 * - the destination marker renders once as `dropoff`, never as a stop row.
 *
 * An `estimate` route forces raw coordinates for the whole itinerary; ready
 * (and error/null) routes use valid persisted snaps else raw. Raw labels/
 * addresses stay intact.
 */
export function resolveTripDisplayMarkers(
  input: TripDisplayMarkersInput,
): TripDisplayMarkers {
  const route = input.route ?? null;
  const rideSnaps = parseRiderRideEndpointSnaps(input.ride);
  const rideEndpoints = parseRiderRideEndpoints(input.ride);
  const rawPickup = rawEndpointPoint(input.pickup, rideEndpoints.pickup);
  const rawDropoff = rawEndpointPoint(input.dropoff, rideEndpoints.dropoff);
  const pickup = rawPickup === undefined
    ? undefined
    : displayPointForRoute(rawPickup, rideSnaps.pickup, route);
  const dropoff = rawDropoff === undefined
    ? undefined
    : displayPointForRoute(rawDropoff, rideSnaps.dropoff, route);
  const pending = markerStops(parseRiderStops(input.stops));
  const stopRows = isRawEstimateRoute(route)
    ? pending
    : pending.map((stop) => displayStop(stop));
  const stops = stopRows.map((stop): MapPoint => {
    const label = typeof stop.address === 'string' && stop.address.trim().length > 0
      ? stop.address.trim()
      : undefined;
    return {
      lat: stop.lat,
      lng: stop.lng,
      ...(label === undefined ? {} : { label }),
    };
  });
  return {
    ...(pickup === undefined ? {} : { pickup }),
    ...(dropoff === undefined ? {} : { dropoff }),
    stops,
    stopRows,
  };
}
