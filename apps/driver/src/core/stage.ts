import { toApiFailure } from '@poc/core';
import {
  isStaleRideVersion,
  parseVersion,
  optionalString,
  rideUpdateSource,
  type DriverStage,
  type RideSnapshot,
} from './model';

/** Only a `ride.updated` status advances the driver loop. */
export function stageForStatus(status: unknown): DriverStage {
  switch (optionalString(status)) {
    case 'accepted': return 'enroute';
    case 'driver_arrived': return 'arrived';
    case 'in_progress': return 'in_progress';
    case 'completed': return 'completed';
    default: return 'none';
  }
}

const DRIVER_STAGE_RANK: Readonly<Record<DriverStage, number>> = {
  none: 0,
  enroute: 1,
  arrived: 2,
  in_progress: 3,
  completed: 4,
};

/** Monotonic stage rank for rejecting older snapshots after a newer WS/HTTP state. */
export function driverStageRank(stage: DriverStage): number {
  return DRIVER_STAGE_RANK[stage] ?? 0;
}

/**
 * A reconnect GET /rides/current response must not roll a newer WS/HTTP ride
 * snapshot backwards. Same-ride restores are accepted only when the incoming
 * stage/version is not older than the confirmed local state; terminal local
 * states reject active snapshots.
 */
export function shouldApplyDriverRestoreSnapshot(
  current: RideSnapshot | null,
  currentStage: DriverStage,
  incoming: RideSnapshot,
): boolean {
  if (!current || current.id !== incoming.id) return true;
  const currentVersion = parseVersion(current.version);
  const incomingVersion = parseVersion(incoming.version);
  if (
    currentVersion !== undefined
    && incomingVersion !== undefined
    && incomingVersion < currentVersion
  ) {
    return false;
  }
  const currentRank = driverStageRank(currentStage);
  const incomingRank = driverStageRank(stageForStatus(incoming.status));
  if (incomingRank < currentRank) return false;
  if (currentStage === 'none' && incomingRank > 0) return false;
  if (
    (current.status === 'cancelled' || current.status === 'no_driver_available')
    && incomingRank > 0
  ) {
    return false;
  }
  return true;
}

export interface RideUpdatedLike {
  readonly type: 'ride.updated';
  readonly ride_id?: string;
  readonly status?: string;
  [key: string]: unknown;
}

/**
 * Applies a ride.updated frame. Frames for a different ride are ignored, and a
 * status the API does not define ('near_pickup' et al.) never mutates the stage.
 * When the current ride snapshot is supplied, a valid older frame version is
 * stale and cannot regress the stage.
 */
export function stageAfterRideUpdated(
  current: DriverStage,
  message: RideUpdatedLike,
  activeRideId?: string,
  currentRide?: RideSnapshot | null,
): DriverStage {
  const source = rideUpdateSource(message);
  const frameRideId = optionalString(source?.ride_id);
  if (activeRideId && frameRideId && frameRideId !== activeRideId) return current;
  if (currentRide !== undefined && isStaleRideVersion(currentRide, source?.version)) {
    return current;
  }
  const status = optionalString(source?.status);
  const next = stageForStatus(status);
  if (next === 'none') {
    // An unrecognised status is not a transition; explicit terminal statuses are.
    return status === 'cancelled' || status === 'no_driver_available' ? 'none' : current;
  }
  return next;
}

/**
 * `near_pickup` is advisory telemetry. It is deliberately a no-op: the server
 * geofence owns `driver_arrived` and sends it via `ride.updated`; GPS never
 * synthesizes arrival.
 */
export function stageAfterLocation(
  current: DriverStage,
  nearPickup: boolean | undefined,
  distanceToPickupM: number | undefined,
): DriverStage {
  void nearPickup;
  void distanceToPickupM;
  return current;
}

/**
 * The explicit manual arrival action is only available while the global
 * arrival-geofence capability is off and the ride is still enroute.
 */
export function canMarkArrivedManually(
  stage: DriverStage,
  arrivalGeofenceEnabled: boolean,
): boolean {
  return !arrivalGeofenceEnabled && stage === 'enroute';
}

/**
 * Ride status transition races surface as 400 (invalid transition) or 409
 * (state changed) from the existing state machine. These are contextual ride
 * conflicts, never stale-version driver profile conflicts.
 */
export function isRideStatusConflict(error: unknown): boolean {
  const failure = toApiFailure(error);
  return failure.status === 400 || failure.status === 409;
}
