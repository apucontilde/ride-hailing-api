/** App-local view models. All wire values stay typed at the generated client boundary. */
import { isValidSnapPair, type SnapPair } from '@poc/mapkit';

export interface LatLng {
  readonly lat: number;
  readonly lng: number;
}

/**
 * A raw point that may carry the normalized flat server snapped pair. Snapped
 * fields are present only when the server pair is complete and valid; raw
 * coordinates and labels remain authoritative for display metadata and route
 * request inputs.
 */
export interface SnappedPoint extends LatLng, SnapPair {}

export interface PositionFix extends LatLng {
  readonly accuracy?: number;
  readonly heading?: number;
  readonly speed?: number;
  readonly timestamp?: number;
}

/** The five driver-facing stages. Arrival is server-owned, never a local guess. */
export type DriverStage = 'none' | 'enroute' | 'arrived' | 'in_progress' | 'completed';

export type RideStopStatus = 'pending' | 'passed';

/**
 * Typed ride-stop row shared structurally with `@poc/mapkit`'s `RideStopLike`.
 * `kind` distinguishes intermediate stops from the destination sentinel; the
 * destination is rendered once via the top-level dropoff. `status`/`passed_at`
 * are authoritative server progress fields (never inferred from client GPS).
 */
export interface RideStopSnapshot extends SnapPair {
  readonly id?: string;
  readonly sequence: number;
  readonly kind: string;
  readonly lat: number;
  readonly lng: number;
  readonly address?: string;
  readonly status: RideStopStatus;
  readonly passed_at?: string | null;
}

export interface RideSnapshot {
  readonly id: string;
  readonly status: string;
  /** Raw pickup with optional normalized flat snapped pair (never the sentinel copy). */
  readonly pickup?: SnappedPoint;
  /** Raw top-level dropoff with optional normalized flat snapped pair; authoritative over the sentinel. */
  readonly dropoff?: SnappedPoint;
  readonly pickupAddress?: string;
  readonly dropoffAddress?: string;
  readonly currency?: string;
  /** Ride JSON amounts are MAJOR currency units, not cents. */
  readonly fareMajor?: number;
  readonly etaSeconds?: number;
  /** Additive optimistic-concurrency version returned by authoritative ride reads/writes. */
  readonly version?: number;
  readonly stops: readonly RideStopSnapshot[];
  /**
   * True when the authoritative ride read did not carry a usable `stops`
   * array. In-progress routing/markers fail honestly rather than silently
   * falling back to a direct pickup → dropoff route.
   */
  readonly stopsUnavailable?: boolean;
  /** Public stops-load error text when `stopsUnavailable` is true. */
  readonly stopsError?: string;
}

/**
 * Privacy-safe `ride.offer` WS snapshot view model. Exact addresses and
 * coordinates are intentionally absent: pre-accept location is restricted to
 * coarse area labels, distances and ETAs. Every field except `rideId` is
 * optional and absent values are hidden by the offer card.
 */
export interface OfferDetails {
  readonly rideId: string;
  readonly pickupAreaLabel?: string;
  readonly dropoffAreaLabel?: string;
  readonly pickupDistanceM?: number;
  readonly pickupEtaSeconds?: number;
  readonly tripDistanceM?: number;
  readonly tripEtaSeconds?: number;
  readonly stopsCount?: number;
  readonly payoutAmountMinor?: number;
  readonly currency?: string;
  readonly minorUnitExponent?: number;
  readonly expiresAtMs?: number;
  readonly totalSeconds?: number;
}

export function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

export function optionalNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

export function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

/** Parse an additive API `version`; malformed, negative, or fractional values are ignored. */
export function parseVersion(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

/**
 * True when `version` is a valid authoritative version strictly older than the
 * current snapshot's version. Missing/malformed frame versions never count as
 * stale so legacy version-less frames keep their existing behavior.
 */
export function isStaleRideVersion(
  current: RideSnapshot | null,
  version: unknown,
): boolean {
  const parsed = parseVersion(version);
  const currentVersion = parseVersion(current?.version);
  return current !== null
    && parsed !== undefined
    && currentVersion !== undefined
    && parsed < currentVersion;
}

/**
 * Apply an additive WS `version` to the matching active ride only. Version-less
 * frames, frames for another ride, and older versions leave the current
 * snapshot untouched (a newer local version is never downgraded).
 */
export function applyRideVersion(
  current: RideSnapshot | null,
  rideId: string | undefined,
  version: unknown,
): RideSnapshot | null {
  const parsed = parseVersion(version);
  if (!current || !rideId || parsed === undefined || current.id !== rideId) return current;
  if (isStaleRideVersion(current, parsed)) return current;
  return current.version === parsed ? current : { ...current, version: parsed };
}

function validCoordinate(lat: number | undefined, lng: number | undefined): boolean {
  if (lat === undefined || lng === undefined) return false;
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return false;
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return false;
  return true;
}

/**
 * Normalize a server snapped pair (raw wire or already-normalized numbers)
 * into the flat `SnappedPoint` contract. Missing, one-sided, non-finite,
 * out-of-range, and `(0, 0)` placeholder pairs are treated as absent so they
 * never reject a ride, drop a stop row, or set `stopsUnavailable`.
 */
export function parseSnapPair(snappedLat: unknown, snappedLng: unknown): SnapPair | undefined {
  if (typeof snappedLat !== 'number' || typeof snappedLng !== 'number') return undefined;
  const candidate = { snappedLat, snappedLng };
  return isValidSnapPair(candidate) ? candidate : undefined;
}

function wireStopSnapPair(record: Record<string, unknown>): SnapPair | undefined {
  const wire = parseSnapPair(record.snapped_lat, record.snapped_lng);
  if (wire) return wire;
  // `mergeAuthoritativeRide` re-parses already-normalized snapshots, so accept
  // the flat camelCase pair as a fallback when wire keys are absent.
  return parseSnapPair(record.snappedLat, record.snappedLng);
}

function coordPair(
  record: Record<string, unknown>,
  prefix: 'pickup' | 'dropoff',
): SnappedPoint | undefined {
  const lat = optionalNumber(record[`${prefix}_lat`]);
  const lng = optionalNumber(record[`${prefix}_lng`]);
  if (lat === undefined || lng === undefined || !validCoordinate(lat, lng)) return undefined;
  const snapped = parseSnapPair(
    record[`${prefix}_snapped_lat`],
    record[`${prefix}_snapped_lng`],
  );
  return { lat, lng, ...(snapped ?? {}) };
}

export interface ParsedRideStops {
  readonly stops: RideStopSnapshot[];
  readonly ok: boolean;
}

/**
 * Parse the server `stops` sibling array (`ModelRideStop[]`) into typed rows,
 * preserving `kind`, `sequence`, `status`, `passed_at` and `address`. The
 * destination sentinel is retained for selectors (which exclude it by `kind`).
 * A missing/non-array payload or any row with an invalid raw coordinate marks
 * the load as failed (`ok: false`) so callers never silently drop a stop.
 * Malformed/one-sided/invalid snapped fields simply fall back to raw: they
 * never fail the stops load or drop the row.
 */
export function parseRideStops(value: unknown): ParsedRideStops {
  if (!Array.isArray(value)) return { stops: [], ok: false };
  const stops: RideStopSnapshot[] = [];
  let ok = true;
  value.forEach((entry, index) => {
    const record = asRecord(entry);
    if (!record) {
      ok = false;
      return;
    }
    const lat = optionalNumber(record.lat);
    const lng = optionalNumber(record.lng);
    if (lat === undefined || lng === undefined || !validCoordinate(lat, lng)) {
      ok = false;
      return;
    }
    const rawSequence = optionalNumber(record.sequence);
    const sequence = rawSequence !== undefined && Number.isFinite(rawSequence)
      ? rawSequence
      : index + 1;
    const rawStatus = optionalString(record.status);
    if (rawStatus !== undefined && rawStatus !== 'pending' && rawStatus !== 'passed') {
      ok = false;
      return;
    }
    const status: RideStopStatus = rawStatus === 'passed' ? 'passed' : 'pending';
    const passedAtRaw = record.passed_at;
    const passedAt = typeof passedAtRaw === 'string' && passedAtRaw.length > 0
      ? passedAtRaw
      : null;
    const id = optionalString(record.id);
    const kind = optionalString(record.kind) ?? 'stop';
    const address = optionalString(record.address);
    const snapped = wireStopSnapPair(record);
    stops.push({
      ...(id === undefined ? {} : { id }),
      sequence,
      kind,
      lat,
      lng,
      ...(address === undefined ? {} : { address }),
      status,
      passed_at: passedAt,
      ...(snapped ?? {}),
    });
  });
  return { stops, ok };
}

/**
 * Parse one `ModelRideStop` row (stop-pass response). Returns undefined for
 * malformed/coordinate-less rows.
 */
export function parseRideStop(value: unknown): RideStopSnapshot | undefined {
  const parsed = parseRideStops([value]);
  return parsed.ok ? parsed.stops[0] : undefined;
}

/**
 * `getDriverRidesCurrent` is generated as `unknown`; parse defensively. A failed
 * parse is "no ride", never a synthetic ride with invented coordinates. Ride
 * responses that omit `stops` (e.g. status writes) keep the ride but flag
 * `stopsUnavailable` until the caller merges previously loaded stops.
 *
 * Snapped pairs are normalized onto `pickup`/`dropoff`/stop rows; malformed
 * pairs fall back to raw absent snaps without rejecting the ride or stops.
 * The top-level ride dropoff is authoritative over any destination sentinel
 * row's snapped values (the sentinel is never used to patch `dropoff`).
 */
export function parseRideResponse(value: unknown): RideSnapshot | null {
  const root = asRecord(value);
  const ride = asRecord(root?.ride);
  const id = optionalString(ride?.id);
  if (!ride || !id) return null;

  const parsedStops = parseRideStops(root?.stops);
  const base: RideSnapshot = {
    id,
    status: optionalString(ride.status) ?? 'unknown',
    pickup: coordPair(ride, 'pickup'),
    dropoff: coordPair(ride, 'dropoff'),
    pickupAddress: optionalString(ride.pickup_address),
    dropoffAddress: optionalString(ride.dropoff_address),
    currency: optionalString(ride.fare_currency),
    fareMajor: optionalNumber(ride.total_fare),
    etaSeconds: optionalNumber(ride.eta_seconds),
    version: parseVersion(ride.version),
    stops: parsedStops.stops,
  };
  return parsedStops.ok ? base : { ...base, stopsUnavailable: true };
}

/** Parsed WS `PlaceInfo` (`ride.updated` pickup/dropoff) preserving raw metadata. */
export interface RidePlaceSnapshot extends SnappedPoint {
  readonly address?: string;
}

export interface RidePlaceUpdate {
  readonly pickup?: RidePlaceSnapshot;
  readonly dropoff?: RidePlaceSnapshot;
}

export function rideUpdateSource(value: unknown): Record<string, unknown> | undefined {
  const root = asRecord(value);
  if (!root) return undefined;
  // Direct listeners see flattened data; accept the raw `{type, data}` envelope too.
  const data = asRecord(root.data);
  return data ? { ...root, ...data } : root;
}

/**
 * Parse one additive WS `PlaceInfo` object. A malformed raw coordinate makes
 * the place unusable; a malformed snapped pair only removes the snapped fields
 * so the raw place still applies.
 */
export function parsePlaceInfo(value: unknown): RidePlaceSnapshot | undefined {
  const record = asRecord(value);
  if (!record) return undefined;
  const lat = optionalNumber(record.lat);
  const lng = optionalNumber(record.lng);
  if (lat === undefined || lng === undefined || !validCoordinate(lat, lng)) return undefined;
  const snapped = parseSnapPair(record.snapped_lat, record.snapped_lng);
  const address = optionalString(record.address);
  return {
    lat,
    lng,
    ...(snapped ?? {}),
    ...(address === undefined ? {} : { address }),
  };
}

/** Parse the `pickup`/`dropoff` PlaceInfo fields from a `ride.updated` frame. */
export function parseRideUpdatedPlaces(value: unknown): RidePlaceUpdate | undefined {
  const source = rideUpdateSource(value);
  if (!source) return undefined;
  const pickup = parsePlaceInfo(source.pickup);
  const dropoff = parsePlaceInfo(source.dropoff);
  if (!pickup && !dropoff) return undefined;
  return {
    ...(pickup ? { pickup } : {}),
    ...(dropoff ? { dropoff } : {}),
  };
}

function normalizedPlacePoint(place: RidePlaceSnapshot): SnappedPoint | undefined {
  const lat = optionalNumber(place.lat);
  const lng = optionalNumber(place.lng);
  if (lat === undefined || lng === undefined || !validCoordinate(lat, lng)) return undefined;
  const snapped = parseSnapPair(place.snappedLat, place.snappedLng);
  return { lat, lng, ...(snapped ?? {}) };
}

/**
 * Replace raw+snapped pickup/dropoff from parsed WS PlaceInfo updates while
 * preserving everything else on the ride (`stops` rows, addresses when the
 * place omits one, currency, version, status, ...). A supplied place replaces
 * the endpoint wholesale (absent/invalid snap clears the old snap to raw
 * fallback). Destination top-level dropoff stays authoritative; intermediate
 * stops and the destination sentinel row are never mutated here.
 */
export function applyRidePlaces(
  ride: RideSnapshot,
  update: RidePlaceUpdate,
): RideSnapshot {
  let next = ride;
  if (update.pickup) {
    const point = normalizedPlacePoint(update.pickup);
    if (point) {
      const pickupAddress = optionalString(update.pickup.address);
      next = {
        ...next,
        pickup: point,
        ...(pickupAddress === undefined ? {} : { pickupAddress }),
      };
    }
  }
  if (update.dropoff) {
    const point = normalizedPlacePoint(update.dropoff);
    if (point) {
      const dropoffAddress = optionalString(update.dropoff.address);
      next = {
        ...next,
        dropoff: point,
        ...(dropoffAddress === undefined ? {} : { dropoffAddress }),
      };
    }
  }
  return next;
}

/**
 * Apply WS `ride.updated` PlaceInfo pickup/dropoff fields directly to the
 * matching active ride. Wrong-ride frames and frames without usable places
 * leave the snapshot untouched (callers still own generation/exit/version
 * guards before applying).
 */
export function applyRidePlaceInfo(
  current: RideSnapshot | null,
  message: unknown,
): RideSnapshot | null {
  if (!current) return current;
  const source = rideUpdateSource(message);
  const frameRideId = optionalString(source?.ride_id);
  if (frameRideId !== undefined && frameRideId !== current.id) return current;
  // An older-version frame must not overwrite newer PlaceInfo/snap state.
  if (isStaleRideVersion(current, source?.version)) return current;
  const update = parseRideUpdatedPlaces(message);
  if (!update) return current;
  return applyRidePlaces(current, update);
}
