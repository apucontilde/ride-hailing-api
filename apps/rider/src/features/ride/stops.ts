import type { ModelRideStop } from '@ride-hailing/api-client';
import {
  markerStops,
  pendingStops,
  type RideStopLike,
} from '@poc/mapkit';
import type { MapPoint } from '../map/types';

export type RideStopStatus = 'pending' | 'passed';

/**
 * Typed rider ride-stop row. It preserves the server-owned `kind`, `sequence`,
 * `status` and `passed_at` fields so the shared mapkit selectors can exclude
 * the destination sentinel and passed stops before converting to map points.
 */
export interface RiderRideStop extends RideStopLike {
  readonly id?: string;
  readonly sequence: number;
  readonly kind: string;
  readonly lat: number;
  readonly lng: number;
  readonly address?: string;
  readonly status?: RideStopStatus;
  readonly passed_at?: string | null;
}

export type RideStopInput = ModelRideStop | RideStopLike;

export interface StopProgressUpdate {
  readonly rideId?: string;
  readonly stopId?: string;
  readonly sequence?: number;
  readonly status: 'passed';
  readonly passedAt?: string | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function validCoordinate(lat: unknown, lng: unknown): lat is number {
  if (typeof lat !== 'number' || typeof lng !== 'number') return false;
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return false;
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return false;
  return !(lat === 0 && lng === 0);
}

/**
 * Normalize server `ModelRideStop[]` into typed rider stops. Valid rows keep
 * their `kind`/`sequence`/`status`/`passed_at`/`address`/`id`; malformed
 * coordinate rows are dropped. Legacy rows without `sequence`/`kind` default
 * to array position and `kind: 'stop'`; a missing status stays pending for the
 * shared selector.
 */
export function parseRiderStops(
  stops: readonly RideStopInput[] | null | undefined,
): RiderRideStop[] {
  if (!Array.isArray(stops)) return [];
  const parsed: RiderRideStop[] = [];
  stops.forEach((raw, index) => {
    if (!raw || typeof raw !== 'object') return;
    if (!validCoordinate(raw.lat, raw.lng)) return;
    const rawSequence = raw.sequence;
    const sequence = typeof rawSequence === 'number' && Number.isFinite(rawSequence)
      ? rawSequence
      : index + 1;
    const kind = optionalString(raw.kind) ?? 'stop';
    const status = raw.status === 'passed' || raw.status === 'pending'
      ? raw.status
      : undefined;
    const passedAtRaw = raw.passed_at;
    const passedAt = typeof passedAtRaw === 'string' && passedAtRaw.length > 0
      ? passedAtRaw
      : passedAtRaw === null
        ? null
        : undefined;
    const id = optionalString(raw.id);
    const address = typeof raw.address === 'string' ? raw.address : undefined;
    parsed.push({
      ...(id === undefined ? {} : { id }),
      sequence,
      kind,
      lat: raw.lat,
      lng: raw.lng,
      ...(address === undefined ? {} : { address }),
      ...(status === undefined ? {} : { status }),
      ...(passedAt === undefined ? {} : { passed_at: passedAt }),
    });
  });
  return parsed;
}

function stopIdentityMatches(
  current: RiderRideStop,
  incoming: RiderRideStop,
): boolean {
  if (current.id !== undefined && incoming.id !== undefined) {
    return current.id === incoming.id;
  }
  return current.sequence === incoming.sequence && current.kind === incoming.kind;
}

/**
 * Merge authoritative server stops onto the currently displayed stops. Passed
 * progress is monotonic: a stale pending refetch cannot reopen a passed stop,
 * while an incoming passed row is always accepted.
 */
export function mergeRiderStops(
  current: readonly RiderRideStop[] | null | undefined,
  incoming: readonly RideStopInput[] | null | undefined,
): RiderRideStop[] {
  const currentStops = Array.isArray(current) ? current : [];
  return parseRiderStops(incoming).map((stop) => {
    if (stop.status === 'passed' || stop.kind === 'destination') return stop;
    const previous = currentStops.find((candidate) =>
      candidate.kind !== 'destination' && stopIdentityMatches(candidate, stop));
    if (!previous || previous.status !== 'passed') return stop;
    return {
      ...stop,
      status: 'passed',
      passed_at: previous.passed_at ?? stop.passed_at ?? null,
    };
  });
}

function progressMatches(stop: RiderRideStop, update: StopProgressUpdate): boolean {
  if (stop.kind === 'destination') return false;
  if (update.stopId !== undefined && stop.id !== undefined) {
    return stop.id === update.stopId;
  }
  return update.sequence !== undefined && stop.sequence === update.sequence;
}

/**
 * Apply one monotonic server pass update to typed stops. The destination
 * sentinel is never passable and an already-passed stop keeps its first
 * `passed_at` (late/out-of-order frames never resurrect or rewrite progress).
 * Returns the same array reference when nothing changed.
 */
export function applyStopProgressToStops(
  stops: readonly RiderRideStop[],
  update: StopProgressUpdate,
): readonly RiderRideStop[] {
  if (update.status !== 'passed') return stops;
  let changed = false;
  const next = stops.map((stop) => {
    if (!progressMatches(stop, update)) return stop;
    if (stop.status === 'passed') return stop;
    changed = true;
    return {
      ...stop,
      status: 'passed' as const,
      passed_at: update.passedAt ?? stop.passed_at ?? null,
    };
  });
  return changed ? next : stops;
}

/** Parse a flat or `{type, data}` envelope `ride.stop_progress` frame. */
export function parseStopProgressMessage(value: unknown): StopProgressUpdate | undefined {
  const record = isRecord(value) ? value : undefined;
  if (!record) return undefined;
  const data = isRecord(record.data) ? record.data : undefined;
  const source = data ? { ...record, ...data } : record;
  if (source.status !== 'passed') return undefined;
  const sequenceRaw = source.sequence;
  const sequence = typeof sequenceRaw === 'number' && Number.isFinite(sequenceRaw)
    ? sequenceRaw
    : undefined;
  const stopId = optionalString(source.stop_id) ?? optionalString(source.id);
  if (sequence === undefined && stopId === undefined) return undefined;
  const passedAt = optionalString(source.passed_at) ?? null;
  const rideId = optionalString(source.ride_id);
  return {
    ...(rideId === undefined ? {} : { rideId }),
    ...(stopId === undefined ? {} : { stopId }),
    ...(sequence === undefined ? {} : { sequence }),
    status: 'passed',
    passedAt,
  };
}

/**
 * Derive map markers from typed stops: pending intermediate stops only, in
 * sequence order, never the destination sentinel (the dropoff marker renders
 * the destination once).
 */
export function markerPointsFromStops(
  stops: readonly RiderRideStop[] | null | undefined,
): MapPoint[] {
  return markerStops(stops).map((stop) => {
    const label = typeof stop.address === 'string' && stop.address.trim().length > 0
      ? stop.address.trim()
      : undefined;
    return {
      lat: stop.lat,
      lng: stop.lng,
      ...(label === undefined ? {} : { label }),
    };
  });
}

/** Pending intermediate stops in sequence order for server waypoint routes. */
export function pendingRoutePointsFromStops(
  stops: readonly RideStopInput[] | null | undefined,
): Array<{ readonly lat: number; readonly lng: number; readonly label?: string }> {
  return pendingStops(parseRiderStops(stops)).map((stop) => {
    const label = typeof stop.address === 'string' ? stop.address.trim() : '';
    return {
      lat: stop.lat,
      lng: stop.lng,
      ...(label.length > 0 ? { label } : {}),
    };
  });
}
