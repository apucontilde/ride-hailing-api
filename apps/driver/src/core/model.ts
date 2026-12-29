/** App-local view models. All wire values stay typed at the generated client boundary. */

export interface LatLng {
  readonly lat: number;
  readonly lng: number;
}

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
export interface RideStopSnapshot {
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
  readonly pickup?: LatLng;
  readonly dropoff?: LatLng;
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
 * Apply an additive WS `version` to the matching active ride only. Version-less
 * frames and frames for another ride leave the current snapshot untouched.
 */
export function applyRideVersion(
  current: RideSnapshot | null,
  rideId: string | undefined,
  version: unknown,
): RideSnapshot | null {
  const parsed = parseVersion(version);
  if (!current || !rideId || parsed === undefined || current.id !== rideId) return current;
  return current.version === parsed ? current : { ...current, version: parsed };
}

function latLng(value: unknown): LatLng | undefined {
  const record = asRecord(value);
  const lat = optionalNumber(record?.lat);
  const lng = optionalNumber(record?.lng);
  return lat === undefined || lng === undefined ? undefined : { lat, lng };
}

function coordPair(record: Record<string, unknown>, prefix: 'pickup' | 'dropoff'): LatLng | undefined {
  const lat = optionalNumber(record[`${prefix}_lat`]);
  const lng = optionalNumber(record[`${prefix}_lng`]);
  return lat === undefined || lng === undefined ? undefined : { lat, lng };
}

export interface ParsedRideStops {
  readonly stops: RideStopSnapshot[];
  readonly ok: boolean;
}

function validCoordinate(lat: number | undefined, lng: number | undefined): boolean {
  if (lat === undefined || lng === undefined) return false;
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return false;
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return false;
  return true;
}

/**
 * Parse the server `stops` sibling array (`ModelRideStop[]`) into typed rows,
 * preserving `kind`, `sequence`, `status`, `passed_at` and `address`. The
 * destination sentinel is retained for selectors (which exclude it by `kind`).
 * A missing/non-array payload or any row with an invalid coordinate marks the
 * load as failed (`ok: false`) so callers never silently drop a stop.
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
    if (!validCoordinate(lat, lng)) {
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
    stops.push({
      ...(id === undefined ? {} : { id }),
      sequence,
      kind,
      lat: lat as number,
      lng: lng as number,
      ...(address === undefined ? {} : { address }),
      status,
      passed_at: passedAt,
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
