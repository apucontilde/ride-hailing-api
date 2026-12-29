import { optionalString, type DriverStage } from './model';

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

export interface RideUpdatedLike {
  readonly type: 'ride.updated';
  readonly ride_id?: string;
  readonly status?: string;
  [key: string]: unknown;
}

/**
 * Applies a ride.updated frame. Frames for a different ride are ignored, and a
 * status the API does not define ('near_pickup' et al.) never mutates the stage.
 */
export function stageAfterRideUpdated(
  current: DriverStage,
  message: RideUpdatedLike,
  activeRideId?: string,
): DriverStage {
  const frameRideId = optionalString(message.ride_id);
  if (activeRideId && frameRideId && frameRideId !== activeRideId) return current;
  const next = stageForStatus(message.status);
  if (next === 'none') {
    // An unrecognised status is not a transition; explicit terminal statuses are.
    const status = optionalString(message.status);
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
