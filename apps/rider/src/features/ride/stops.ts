import type { ModelRide, ModelRideStop } from '@ride-hailing/api-client';
import {
  isValidSnapPair,
  markerStops,
  pendingStops,
  type LatLng,
  type RideStopLike,
  type SnapPair,
} from '@poc/mapkit';
import { parseEntityVersion } from '../consistency/version';
import type { MapPoint } from '../map/types';

export type RideStopStatus = 'pending' | 'passed';

/**
 * Typed rider ride-stop row. It preserves the server-owned `kind`, `sequence`,
 * `status` and `passed_at` fields so the shared mapkit selectors can exclude
 * the destination sentinel and passed stops before converting to map points.
 *
 * `snappedLat`/`snappedLng` are the flat normalized snapped pair parsed from
 * the wire stop row's `snapped_lat`/`snapped_lng`. Malformed, one-sided,
 * non-finite, out-of-range and `(0, 0)` pairs are omitted (raw fallback).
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
  readonly snappedLat?: number;
  readonly snappedLng?: number;
}

/**
 * Stop rows accepted by the runtime-tolerant parser: generated wire
 * `ModelRideStop` rows, normalized `RideStopLike` rows, and legacy/partial
 * payload objects whose fields are validated at runtime.
 */
export type RideStopInput = ModelRideStop | RideStopLike | Record<string, unknown>;

export interface StopProgressUpdate {
  readonly rideId?: string;
  readonly stopId?: string;
  readonly sequence?: number;
  readonly status: 'passed';
  readonly passedAt?: string | null;
}

/** Normalized raw ride endpoint with optional flat snapped pair. */
export interface RiderRideEndpoint extends SnapPair {
  readonly lat: number;
  readonly lng: number;
  readonly address?: string;
}

/** Normalized pickup/dropoff endpoints parsed from a ride response. */
export interface RiderRideEndpoints {
  readonly pickup?: RiderRideEndpoint;
  readonly dropoff?: RiderRideEndpoint;
}

/** Flat normalized pickup/dropoff snap pairs parsed from a ride response. */
export interface RiderRideEndpointSnaps {
  readonly pickup?: SnapPair;
  readonly dropoff?: SnapPair;
}

/** Parsed WS `PlaceInfo` (`ride.updated` pickup/dropoff) with normalized snap pair. */
export interface RiderPlaceInfo extends SnapPair {
  readonly lat: number;
  readonly lng: number;
  readonly address?: string;
}

export interface RiderRidePlaces {
  readonly pickup?: RiderPlaceInfo;
  readonly dropoff?: RiderPlaceInfo;
}

export interface RiderRidePlaceMergeResult {
  readonly ride: ModelRide | null;
  readonly stops: readonly RiderRideStop[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function recordOf(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null
    ? (value as Record<string, unknown>)
    : undefined;
}

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function coordinatePair(lat: unknown, lng: unknown): LatLng | undefined {
  if (typeof lat !== 'number' || typeof lng !== 'number') return undefined;
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return undefined;
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return undefined;
  if (lat === 0 && lng === 0) return undefined;
  return { lat, lng };
}

/**
 * Normalize a server snapped pair (raw wire numbers or already-normalized
 * numbers) into the flat `SnapPair` contract. Missing, one-sided, non-finite,
 * out-of-range and `(0, 0)` placeholder pairs are treated as absent so they
 * never reject a ride, drop a stop row or fail a stops load.
 */
export function parseSnapPair(snappedLat: unknown, snappedLng: unknown): SnapPair | undefined {
  if (typeof snappedLat !== 'number' || typeof snappedLng !== 'number') return undefined;
  const candidate = { snappedLat, snappedLng };
  return isValidSnapPair(candidate) ? candidate : undefined;
}

function snapPairFromRecord(record: Record<string, unknown>): SnapPair | undefined {
  return parseSnapPair(record.snapped_lat, record.snapped_lng)
    ?? parseSnapPair(record.snappedLat, record.snappedLng);
}

function withoutSnapPair<T extends SnapPair>(value: T): Omit<T, 'snappedLat' | 'snappedLng'> {
  const copy = { ...value } as T & { snappedLat?: number; snappedLng?: number };
  delete copy.snappedLat;
  delete copy.snappedLng;
  return copy;
}

/**
 * Normalize server stop rows into typed rider stops. Valid rows keep their
 * `kind`/`sequence`/`status`/`passed_at`/`address`/`id` and gain the flat
 * normalized snapped pair from `snapped_lat`/`snapped_lng` when valid; a
 * malformed snapped pair is simply absent (never drops the raw stop row).
 * Malformed raw coordinate rows are dropped. Legacy rows without
 * `sequence`/`kind` default to array position and `kind: 'stop'`; a missing
 * status stays pending for the shared selector.
 */
export function parseRiderStops(
  stops: readonly RideStopInput[] | null | undefined,
): RiderRideStop[] {
  if (!Array.isArray(stops)) return [];
  const parsed: RiderRideStop[] = [];
  stops.forEach((raw, index) => {
    if (!raw || typeof raw !== 'object') return;
    const rawRecord = recordOf(raw);
    const coordinate = coordinatePair(raw.lat, raw.lng);
    if (!rawRecord || !coordinate) return;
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
    const snapped = snapPairFromRecord(rawRecord);
    parsed.push({
      ...(id === undefined ? {} : { id }),
      sequence,
      kind,
      lat: coordinate.lat,
      lng: coordinate.lng,
      ...(address === undefined ? {} : { address }),
      ...(status === undefined ? {} : { status }),
      ...(passedAt === undefined ? {} : { passed_at: passedAt }),
      ...(snapped ?? {}),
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
 * while an incoming passed row is always accepted. Incoming snapped fields and
 * stop metadata are preserved; the destination sentinel row stays intact.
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
 * Every other field, including snapped coordinates, is preserved by spread.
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

function rideSource(value: unknown): Record<string, unknown> | undefined {
  const root = recordOf(value);
  if (!root) return undefined;
  return recordOf(root.ride) ?? root;
}

/**
 * Parse the ride endpoint snapped pairs (`pickup_snapped_lat/lng`,
 * `dropoff_snapped_lat/lng`) from an unknown ride/WS payload. Malformed/absent
 * pairs are omitted.
 */
export function parseRiderRideEndpointSnaps(value: unknown): RiderRideEndpointSnaps {
  const ride = rideSource(value);
  if (!ride) return {};
  const pickup = parseSnapPair(ride.pickup_snapped_lat, ride.pickup_snapped_lng)
    ?? parseSnapPair(ride.pickupSnappedLat, ride.pickupSnappedLng);
  const dropoff = parseSnapPair(ride.dropoff_snapped_lat, ride.dropoff_snapped_lng)
    ?? parseSnapPair(ride.dropoffSnappedLat, ride.dropoffSnappedLng);
  return {
    ...(pickup === undefined ? {} : { pickup }),
    ...(dropoff === undefined ? {} : { dropoff }),
  };
}

/**
 * Parse normalized raw+snapped pickup/dropoff endpoints from a ride response.
 * Invalid raw coordinates omit that endpoint; malformed snaps simply leave the
 * endpoint raw-only. The top-level dropoff remains authoritative over the
 * destination sentinel row.
 */
export function parseRiderRideEndpoints(value: unknown): RiderRideEndpoints {
  const ride = rideSource(value);
  if (!ride) return {};
  const snaps = parseRiderRideEndpointSnaps(ride);
  const pickupCoord = coordinatePair(ride.pickup_lat, ride.pickup_lng);
  const dropoffCoord = coordinatePair(ride.dropoff_lat, ride.dropoff_lng);
  const pickupAddress = typeof ride.pickup_address === 'string' ? ride.pickup_address : undefined;
  const dropoffAddress = typeof ride.dropoff_address === 'string' ? ride.dropoff_address : undefined;
  return {
    ...(pickupCoord === undefined
      ? {}
      : {
          pickup: {
            ...pickupCoord,
            ...(pickupAddress === undefined ? {} : { address: pickupAddress }),
            ...(snaps.pickup ?? {}),
          },
        }),
    ...(dropoffCoord === undefined
      ? {}
      : {
          dropoff: {
            ...dropoffCoord,
            ...(dropoffAddress === undefined ? {} : { address: dropoffAddress }),
            ...(snaps.dropoff ?? {}),
          },
        }),
  };
}

function rideMessageSource(value: unknown): Record<string, unknown> | undefined {
  const root = recordOf(value);
  if (!root) return undefined;
  const data = isRecord(root.data) ? root.data : undefined;
  return data ? { ...root, ...data } : root;
}

/**
 * Parse one WS `PlaceInfo` object from an unknown frame payload. A malformed
 * raw coordinate makes the place unusable; a malformed snapped pair only
 * removes the snapped fields so the raw place still applies.
 */
export function parseRiderPlaceInfo(value: unknown): RiderPlaceInfo | undefined {
  const record = recordOf(value);
  if (!record) return undefined;
  const coordinate = coordinatePair(record.lat, record.lng);
  if (!coordinate) return undefined;
  const snapped = parseSnapPair(record.snapped_lat, record.snapped_lng)
    ?? parseSnapPair(record.snappedLat, record.snappedLng);
  const address = typeof record.address === 'string' ? record.address : undefined;
  return {
    ...coordinate,
    ...(snapped ?? {}),
    ...(address === undefined ? {} : { address }),
  };
}

/**
 * Parse `pickup`/`dropoff` PlaceInfo fields from a flat or `{type, data}`
 * enveloped `ride.updated` frame. Frames without any usable place return
 * undefined.
 */
export function parseRiderRideUpdatedPlaces(value: unknown): RiderRidePlaces | undefined {
  const source = rideMessageSource(value);
  if (!source) return undefined;
  const pickup = parseRiderPlaceInfo(source.pickup);
  const dropoff = parseRiderPlaceInfo(source.dropoff);
  if (!pickup && !dropoff) return undefined;
  return {
    ...(pickup === undefined ? {} : { pickup }),
    ...(dropoff === undefined ? {} : { dropoff }),
  };
}

type LegacyRideEndpointSnapFields = {
  pickupSnappedLat?: unknown;
  pickupSnappedLng?: unknown;
  dropoffSnappedLat?: unknown;
  dropoffSnappedLng?: unknown;
};

function withoutRideEndpointSnap(
  ride: ModelRide,
  prefix: 'pickup' | 'dropoff',
): ModelRide {
  const copy: ModelRide & LegacyRideEndpointSnapFields = { ...ride };
  if (prefix === 'pickup') {
    delete copy.pickup_snapped_lat;
    delete copy.pickup_snapped_lng;
    delete copy.pickupSnappedLat;
    delete copy.pickupSnappedLng;
    return copy;
  }
  delete copy.dropoff_snapped_lat;
  delete copy.dropoff_snapped_lng;
  delete copy.dropoffSnappedLat;
  delete copy.dropoffSnappedLng;
  return copy;
}

function applyPlaceToRideEndpoint(
  ride: ModelRide,
  prefix: 'pickup' | 'dropoff',
  place: RiderPlaceInfo,
): ModelRide {
  const coordinate = coordinatePair(place.lat, place.lng);
  if (!coordinate) return ride;
  const snapped = parseSnapPair(place.snappedLat, place.snappedLng);
  const base = withoutRideEndpointSnap(ride, prefix);
  if (prefix === 'pickup') {
    return {
      ...base,
      pickup_lat: coordinate.lat,
      pickup_lng: coordinate.lng,
      ...(place.address === undefined ? {} : { pickup_address: place.address }),
      ...(snapped === undefined
        ? {}
        : {
            pickup_snapped_lat: snapped.snappedLat,
            pickup_snapped_lng: snapped.snappedLng,
          }),
    };
  }
  return {
    ...base,
    dropoff_lat: coordinate.lat,
    dropoff_lng: coordinate.lng,
    ...(place.address === undefined ? {} : { dropoff_address: place.address }),
    ...(snapped === undefined
      ? {}
      : {
          dropoff_snapped_lat: snapped.snappedLat,
          dropoff_snapped_lng: snapped.snappedLng,
        }),
  };
}

/**
 * Replace raw+snapped pickup/dropoff on the ride from parsed WS PlaceInfo
 * updates. Everything else on the ride (status, version, payment fields,
 * addresses when the place omits one, stops, ...) is preserved. A supplied
 * place replaces that endpoint wholesale: an absent/invalid snap clears the
 * old wire snap fields so raw fallback wins (a stale destination snap never
 * survives a destination change).
 */
export function applyRiderPlaceInfoToRide(
  ride: ModelRide,
  places: RiderRidePlaces,
): ModelRide {
  let next = ride;
  if (places.pickup !== undefined) {
    next = applyPlaceToRideEndpoint(next, 'pickup', places.pickup);
  }
  if (places.dropoff !== undefined) {
    next = applyPlaceToRideEndpoint(next, 'dropoff', places.dropoff);
  }
  return next;
}

/**
 * Keep the destination sentinel row mirroring the top-level dropoff after a
 * WS PlaceInfo dropoff update (including destination changes). The sentinel
 * row itself, its `id`/`sequence`/`kind`/`status`/`passed_at` metadata and all
 * non-destination stops are preserved; a missing/invalid new snap clears the
 * sentinel's old snap fields with the ride snap. Returns the same array
 * reference when no sentinel changed.
 */
export function applyRiderPlaceInfoToStops(
  stops: readonly RiderRideStop[],
  places: RiderRidePlaces,
): readonly RiderRideStop[] {
  const dropoff = places.dropoff;
  if (!dropoff) return stops;
  const coordinate = coordinatePair(dropoff.lat, dropoff.lng);
  if (!coordinate) return stops;
  const snapped = parseSnapPair(dropoff.snappedLat, dropoff.snappedLng);
  let changed = false;
  const next = stops.map((stop) => {
    if (stop.kind !== 'destination') return stop;
    const address = dropoff.address !== undefined ? dropoff.address : stop.address;
    if (
      stop.lat === coordinate.lat
      && stop.lng === coordinate.lng
      && stop.address === address
      && stop.snappedLat === snapped?.snappedLat
      && stop.snappedLng === snapped?.snappedLng
    ) {
      return stop;
    }
    changed = true;
    const base = withoutSnapPair(stop);
    return {
      ...base,
      lat: coordinate.lat,
      lng: coordinate.lng,
      ...(address === undefined ? {} : { address }),
      ...(snapped ?? {}),
    };
  });
  return changed ? next : stops;
}

function rideMessageVersion(source: Record<string, unknown> | undefined): number | undefined {
  const direct = parseEntityVersion(source?.version);
  if (direct !== undefined) return direct;
  return parseEntityVersion(recordOf(source?.ride)?.version);
}

/**
 * Merge a WS `ride.updated` frame's additive PlaceInfo pickup/dropoff fields
 * into the matching active ride and its stops. Wrong-ride frames, frames while
 * no ride exists, frames without usable places, and older-version frames
 * return the current references unchanged (missing/equal versions still apply;
 * a valid newer version advances the ride version). Callers still own
 * generation/terminal guards.
 */
export function applyRiderRidePlaceInfo(
  current: { readonly ride: ModelRide | null; readonly stops: readonly RiderRideStop[] },
  message: unknown,
): RiderRidePlaceMergeResult {
  if (current.ride === null) return { ride: current.ride, stops: current.stops };
  const source = rideMessageSource(message);
  const frameRideId = optionalString(source?.ride_id);
  const currentRideId = optionalString(current.ride.id);
  if (frameRideId !== undefined && currentRideId !== undefined && frameRideId !== currentRideId) {
    return { ride: current.ride, stops: current.stops };
  }
  const frameVersion = rideMessageVersion(source);
  const currentVersion = parseEntityVersion(current.ride.version);
  if (
    frameVersion !== undefined
    && currentVersion !== undefined
    && frameVersion < currentVersion
  ) {
    return { ride: current.ride, stops: current.stops };
  }
  const places = parseRiderRideUpdatedPlaces(message);
  if (!places) return { ride: current.ride, stops: current.stops };
  const placed = applyRiderPlaceInfoToRide(current.ride, places);
  const ride = frameVersion !== undefined && placed.version !== frameVersion
    ? { ...placed, version: frameVersion }
    : placed;
  const stops = places.dropoff !== undefined
    ? applyRiderPlaceInfoToStops(current.stops, places)
    : current.stops;
  if (ride === current.ride && stops === current.stops) {
    return { ride: current.ride, stops: current.stops };
  }
  return { ride, stops };
}

/**
 * Convenience ride-only merge for a WS `ride.updated` frame's PlaceInfo fields.
 * Returns the same reference when the frame has no usable place, targets a
 * different ride, is older than the current ride version, or no ride is
 * active.
 */
export function applyRideUpdatedPlaceInfo(
  current: ModelRide | null,
  message: unknown,
): ModelRide | null {
  if (current === null) return null;
  return applyRiderRidePlaceInfo({ ride: current, stops: [] }, message).ride;
}

/**
 * Derive raw map markers from typed stops (legacy raw selector): pending
 * intermediate stops only, in sequence order, never the destination sentinel.
 * Display resolution (snapped vs raw with route estimate fallback) lives in
 * `displayRouteMarkers.ts`; this helper intentionally stays raw for existing
 * callers that do not have route state.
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

/** Pending intermediate stops in sequence order for server waypoint routes (raw-only). */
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
