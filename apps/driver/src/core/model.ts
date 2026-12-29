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
  readonly stops: readonly LatLng[];
}

export interface OfferDetails {
  readonly rideId: string;
  readonly pickup?: LatLng;
  readonly dropoff?: LatLng;
  readonly pickupAddress?: string;
  readonly dropoffAddress?: string;
  readonly estimateMajor?: number;
  readonly currency?: string;
  readonly etaSeconds?: number;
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

/**
 * `getDriverRidesCurrent` is generated as `unknown`; parse defensively. A failed
 * parse is "no ride", never a synthetic ride with invented coordinates.
 */
export function parseRideResponse(value: unknown): RideSnapshot | null {
  const root = asRecord(value);
  const ride = asRecord(root?.ride);
  const id = optionalString(ride?.id);
  if (!ride || !id) return null;

  const stopsValue = root?.stops;
  const stops = Array.isArray(stopsValue)
    ? stopsValue.map(latLng).filter((stop): stop is LatLng => stop !== undefined)
    : [];

  return {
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
    stops,
  };
}
