import { optionalString, rideUpdateSource } from './model';
import type { DriverStage } from './model';
import type { RideUpdatedLike } from './stage';

/**
 * Local lifecycle guard for the driver shell. Async ride reads/writes capture
 * the generation when they start, and terminal completed ride ids stay ignored
 * so delayed socket frames or restored snapshots cannot reopen an exited receipt.
 */
export interface RideLifecycle {
  readonly generation: number;
  readonly exitedRideIds: ReadonlySet<string>;
}

export function initialRideLifecycle(): RideLifecycle {
  return { generation: 0, exitedRideIds: new Set<string>() };
}

/** Exiting a completed receipt invalidates in-flight work and retires its ride id. */
export function exitRideLifecycle(
  lifecycle: RideLifecycle,
  completedRideId: string | undefined,
): RideLifecycle {
  const exitedRideIds = new Set(lifecycle.exitedRideIds);
  if (completedRideId) exitedRideIds.add(completedRideId);
  return { generation: lifecycle.generation + 1, exitedRideIds };
}

/** Accepting a new ride invalidates prior reads and makes that ride active again. */
export function beginRideLifecycle(lifecycle: RideLifecycle, rideId: string): RideLifecycle {
  const exitedRideIds = new Set(lifecycle.exitedRideIds);
  exitedRideIds.delete(rideId);
  return { generation: lifecycle.generation + 1, exitedRideIds };
}

/** Signing out invalidates in-flight work and forgets retired ride ids. */
export function endDriverSessionLifecycle(lifecycle: RideLifecycle): RideLifecycle {
  return { generation: lifecycle.generation + 1, exitedRideIds: new Set<string>() };
}

export function isCurrentRideGeneration(lifecycle: RideLifecycle, generation: number): boolean {
  return lifecycle.generation === generation;
}

export function isExitedRide(lifecycle: RideLifecycle, rideId: string | undefined): boolean {
  return rideId !== undefined && lifecycle.exitedRideIds.has(rideId);
}

/**
 * Ignores frames for a retired completed ride or for a different active ride.
 * A frame with no ride id cannot advance an idle shell after an exit.
 */
export function isIgnoredRideUpdated(
  lifecycle: RideLifecycle,
  activeRideId: string | undefined,
  message: RideUpdatedLike,
): boolean {
  const frameRideId = optionalString(rideUpdateSource(message)?.ride_id);
  if (!frameRideId) return activeRideId === undefined;
  if (lifecycle.exitedRideIds.has(frameRideId)) return true;
  return activeRideId !== undefined && frameRideId !== activeRideId;
}

export const COMPLETED_TRIP_EXIT_ANNOUNCEMENT = 'Receipt closed. Back to online and offers.';

/**
 * Local-only completed-trip reset. Online/offline server state, socket
 * connection, location loop, appearance state, active location fix, and any
 * pending offer are intentionally absent so the shell preserves them.
 */
export interface CompletedTripResetState {
  readonly stage: Extract<DriverStage, 'none'>;
  readonly section: 'home';
  readonly menuOpen: false;
  readonly ride: null;
  readonly receipt: null;
  readonly earnings: null;
  readonly paymentStatus: null;
  readonly completionError: undefined;
  readonly ratingError: undefined;
  readonly messageEta: undefined;
  readonly nearPickup: false;
  readonly appError: undefined;
  readonly busy: false;
  readonly ratingBusy: false;
  readonly offerAnnouncement: string;
}

export function completedTripResetState(): CompletedTripResetState {
  return {
    stage: 'none',
    section: 'home',
    menuOpen: false,
    ride: null,
    receipt: null,
    earnings: null,
    paymentStatus: null,
    completionError: undefined,
    ratingError: undefined,
    messageEta: undefined,
    nearPickup: false,
    appError: undefined,
    busy: false,
    ratingBusy: false,
    offerAnnouncement: COMPLETED_TRIP_EXIT_ANNOUNCEMENT,
  };
}

/** Done is disabled only while a rating request is in flight; failures never block it. */
export function isCompletedTripExitDisabled(ratingBusy: boolean): boolean {
  return ratingBusy;
}
