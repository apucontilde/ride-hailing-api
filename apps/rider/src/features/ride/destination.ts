import type { ModelRide } from '@ride-hailing/api-client';
import {
  expectationFromVersion,
  isConflictFailure,
  parseEntityVersion,
  type ConflictFailureLike,
} from '../consistency/version';

export function rideVersion(ride: ModelRide | null | undefined): number | undefined {
  return parseEntityVersion(ride?.version);
}

export function rideExpectedVersion(ride: ModelRide | null | undefined): number | undefined {
  return expectationFromVersion(parseEntityVersion(ride?.version));
}

/**
 * The destination endpoint answers 409 CONFLICT both for a stale ride version
 * and for a ride whose itinerary is closed; both require refreshing the ride
 * and an explicit retry. Other 409s (different code/message) are unrelated.
 */
export function isDestinationConflict(failure: ConflictFailureLike | unknown): boolean {
  return isConflictFailure(failure)
    && /ride destination (?:can no longer be changed|was modified)/i.test(failure.message.trim());
}
