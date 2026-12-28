export interface SosCoordinate {
  readonly lat: number;
  readonly lng: number;
}

export interface SosLocationSource {
  readonly lat?: unknown;
  readonly lng?: unknown;
}

export interface SosRideSource {
  readonly pickup_lat?: unknown;
  readonly pickup_lng?: unknown;
}

export interface SosCoordinateSources {
  readonly ride?: SosRideSource | null;
  readonly lastKnown?: SosLocationSource | null;
  readonly quotePickup?: SosLocationSource | null;
}

/** Accepts only real, finite coordinates; never invents a fallback point. */
export function validSosCoordinate(lat: unknown, lng: unknown): SosCoordinate | undefined {
  if (typeof lat !== 'number' || typeof lng !== 'number') return undefined;
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return undefined;
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return undefined;
  return { lat, lng };
}

/** Priority: active ride pickup, last known position, then current quote pickup. */
export function resolveSosCoordinate(sources: SosCoordinateSources): SosCoordinate | undefined {
  const ridePoint = sources.ride
    ? validSosCoordinate(sources.ride.pickup_lat, sources.ride.pickup_lng)
    : undefined;
  if (ridePoint) return ridePoint;

  const lastKnown = sources.lastKnown
    ? validSosCoordinate(sources.lastKnown.lat, sources.lastKnown.lng)
    : undefined;
  if (lastKnown) return lastKnown;

  return sources.quotePickup
    ? validSosCoordinate(sources.quotePickup.lat, sources.quotePickup.lng)
    : undefined;
}

export function sosResultMessage(response: { readonly message?: string } | undefined): string {
  const message = response?.message;
  return typeof message === 'string' && message.length > 0 ? message : 'SOS alert received';
}
