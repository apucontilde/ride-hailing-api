import { hasKnownEta, type ModelRideStop, type RideUpdatedMessage } from '@ride-hailing/api-client';
import type { MapPoint } from '../map/types';

export type RiderStage =
  | 'login'
  | 'home'
  | 'search'
  | 'matching'
  | 'trip'
  | 'receipt'
  | 'profile'
  | 'history'
  | 'safety'
  | 'feedback';

export type RiderMenuSection = 'profile' | 'history' | 'safety' | 'feedback';

export function isRiderMenuSection(stage: RiderStage): stage is RiderMenuSection {
  return stage === 'profile' || stage === 'history' || stage === 'safety' || stage === 'feedback';
}

export type RideStatus =
  | 'pending'
  | 'accepted'
  | 'driver_arrived'
  | 'in_progress'
  | 'completed'
  | 'cancelled'
  | 'no_driver_available';

const UNKNOWN_ETA_LABEL = 'ETA unavailable';

/** Pure transition table: WS/REST status -> the screen the rider should see. */
export function stageForStatus(status: string | undefined, current: RiderStage): RiderStage {
  switch (status) {
    case 'accepted':
    case 'driver_arrived':
    case 'in_progress':
      // WS is authoritative: even if the create response has not painted the
      // matching screen yet, an acceptance must open the active trip. A late
      // out-of-order event never reopens a completed receipt or the login form.
      return current === 'login' || current === 'receipt' ? current : 'trip';
    case 'completed':
      return 'receipt';
    case 'cancelled':
    case 'no_driver_available':
      return current === 'trip' || current === 'matching' ? 'home' : current;
    default:
      return current;
  }
}

export interface RiderStatusCopy {
  readonly primary: string;
  readonly eyebrow: string;
  readonly supporting?: string;
}

export interface RiderStatusCopyOptions {
  readonly error?: string;
  readonly etaSeconds?: number;
  readonly destinationLabel?: string;
}

export function latestRiderDestination(
  latest: MapPoint | undefined,
  fallback: MapPoint | undefined,
): MapPoint | undefined {
  return latest ?? fallback;
}

export function riderRouteRetryReset(): {
  readonly routeState: { readonly status: 'error' };
  readonly etaSeconds: undefined;
  readonly rideEta: undefined;
} {
  return {
    routeState: { status: 'error' },
    etaSeconds: undefined,
    rideEta: undefined,
  };
}

/** The server state machine allows rider cancellation only in these states. */
export function canCancelRide(status: string | undefined): boolean {
  return status === 'pending' || status === 'accepted' || status === 'driver_arrived';
}

export interface RiderCancelReset {
  readonly ride: null;
  readonly rideStops: readonly MapPoint[];
  readonly rideStatus: undefined;
  readonly rideEta: undefined;
  readonly driver: undefined;
  readonly tripRouteError: undefined;
  readonly requestError: undefined;
  readonly pendingDestination: undefined;
}

/** Ride-local state cleared only after the server confirms a cancellation. */
export function riderCancelReset(): RiderCancelReset {
  return {
    ride: null,
    rideStops: [],
    rideStatus: undefined,
    rideEta: undefined,
    driver: undefined,
    tripRouteError: undefined,
    requestError: undefined,
    pendingDestination: undefined,
  };
}

export function riderStatusCopy(
  status: string | undefined,
  options: RiderStatusCopyOptions = {},
): RiderStatusCopy {
  if (options.error) {
    return { primary: options.error, eyebrow: 'RIDE ERROR' };
  }
  switch (status) {
    case 'pending':
      return { primary: 'Finding a driver', eyebrow: 'RIDE REQUESTED' };
    case 'accepted':
      return {
        primary: 'Driver on the way',
        eyebrow: 'DRIVER ASSIGNED',
        supporting: isUnknownEta(options.etaSeconds) ? undefined : `ETA ${etaLabel(options.etaSeconds)}`,
      };
    case 'driver_arrived':
      return { primary: 'Driver arrived', eyebrow: 'PICKUP', supporting: 'Waiting at pickup' };
    case 'in_progress':
      return {
        primary: 'On the way',
        eyebrow: 'LIVE TRIP',
        supporting: options.destinationLabel ? `Destination · ${options.destinationLabel}` : 'Destination',
      };
    case 'completed':
      return { primary: 'Ride complete', eyebrow: 'RECEIPT' };
    case 'cancelled':
      return { primary: 'Ride cancelled', eyebrow: 'RIDE STATUS' };
    case 'no_driver_available':
      return { primary: 'No driver available', eyebrow: 'RIDE STATUS' };
    default:
      return { primary: 'Finding a driver', eyebrow: 'RIDE REQUESTED' };
  }
}

export function statusLabel(status: string | undefined): string {
  return riderStatusCopy(status).primary;
}

export function isUnknownEta(seconds: number | undefined): boolean {
  return !hasKnownEta(seconds);
}

/** Home shows the quote's route duration; active rides show only an API driver ETA. */
export function riderEtaForStage(
  stage: RiderStage,
  quoteEtaSeconds: number | undefined,
  driverEtaSeconds: number | undefined,
): number | undefined {
  return stage === 'home' ? quoteEtaSeconds : driverEtaSeconds;
}

/** 300 is the API sentinel for "unknown"; it is never rendered as a countdown. */
export function etaLabel(seconds: number | undefined): string {
  if (!hasKnownEta(seconds)) {
    return UNKNOWN_ETA_LABEL;
  }
  const minutes = Math.ceil((seconds as number) / 60);
  return `${minutes} min`;
}

/** The accepted ride.updated carries the assigned driver's last fix. */
export function driverPointFromRideMessage(message: RideUpdatedMessage): MapPoint | undefined {
  const location = (message.driver as { location?: { lat?: unknown; lng?: unknown; heading?: unknown } } | undefined)?.location;
  const lat = location?.lat;
  const lng = location?.lng;
  const heading = location?.heading;
  if (
    typeof lat !== 'number' || typeof lng !== 'number'
    || !Number.isFinite(lat) || !Number.isFinite(lng)
  ) return undefined;
  return {
    lat,
    lng,
    heading: typeof heading === 'number' && Number.isFinite(heading) ? heading : undefined,
    label: 'Driver',
  };
}

/** Additive WS fields are tolerated; preserve 300 as the unknown sentinel, but discard invalid values. */
export function etaFromRideMessage(message: RideUpdatedMessage): number | undefined {
  const direct = message.eta_seconds;
  const nested = (message.ride as { eta_seconds?: unknown } | undefined)?.eta_seconds;
  const value = typeof direct === 'number' ? direct : nested;
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  if (value === 300) return 300;
  return hasKnownEta(value) ? value : undefined;
}

export function isRiderLocationLive(stage: RiderStage): boolean {
  return stage === 'matching' || stage === 'trip';
}

/** Stops are the ordered server array; the top-level dropoff is not a stop. */
export function pointsFromStops(stops: readonly ModelRideStop[] | undefined): MapPoint[] {
  if (!Array.isArray(stops)) return [];
  return stops.flatMap((stop): MapPoint[] => {
    if (typeof stop.lat !== 'number' || typeof stop.lng !== 'number') return [];
    if (!Number.isFinite(stop.lat) || !Number.isFinite(stop.lng)) return [];
    return [{ lat: stop.lat, lng: stop.lng, label: stop.address }];
  });
}

/** Restore screen stage from a persisted ride after login or a socket reconnect. */
export function stageFromRide(status: string | undefined): RiderStage {
  switch (status) {
    case 'pending':
      return 'matching';
    case 'accepted':
    case 'driver_arrived':
    case 'in_progress':
      return 'trip';
    case 'completed':
      return 'receipt';
    default:
      return 'home';
  }
}
