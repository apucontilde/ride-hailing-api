import { hasKnownEta, type ModelRideStop, type RideUpdatedMessage } from '@ride-hailing/api-client';
import type { MapPoint } from '../map/types';

export type RiderStage = 'login' | 'home' | 'search' | 'matching' | 'trip' | 'receipt';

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

export function statusLabel(status: string | undefined): string {
  switch (status) {
    case 'pending':
      return 'Requested · waiting for acceptance';
    case 'accepted':
      return 'Driver accepted · arriving';
    case 'driver_arrived':
      return 'Driver arrived';
    case 'in_progress':
      return 'Trip in progress';
    case 'completed':
      return 'Trip complete';
    case 'cancelled':
      return 'Ride cancelled';
    case 'no_driver_available':
      return 'No driver available';
    default:
      return 'Finding a driver';
  }
}

export function isUnknownEta(seconds: number | undefined): boolean {
  return !hasKnownEta(seconds);
}

/** 300 is the API sentinel for "unknown"; it is never rendered as 5 minutes. */
export function etaLabel(seconds: number | undefined): string {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0 || !hasKnownEta(seconds)) {
    return UNKNOWN_ETA_LABEL;
  }
  const minutes = Math.ceil(seconds / 60);
  return minutes === 0 ? 'Arriving now' : `${minutes} min`;
}

/** The accepted ride.updated carries the assigned driver's last fix. */
export function driverPointFromRideMessage(message: RideUpdatedMessage): MapPoint | undefined {
  const location = (message.driver as { location?: { lat?: unknown; lng?: unknown } } | undefined)?.location;
  const lat = location?.lat;
  const lng = location?.lng;
  if (
    typeof lat !== 'number' || typeof lng !== 'number'
    || !Number.isFinite(lat) || !Number.isFinite(lng)
  ) return undefined;
  return { lat, lng, label: 'Driver' };
}

/** Additive WS fields are tolerated; only a real number counts as an ETA. */
export function etaFromRideMessage(message: RideUpdatedMessage): number | undefined {
  const direct = message.eta_seconds;
  const nested = (message.ride as { eta_seconds?: unknown } | undefined)?.eta_seconds;
  const value = typeof direct === 'number' ? direct : nested;
  return typeof value === 'number' ? value : undefined;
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
