import { pendingStops } from '@poc/mapkit';
import { publicMessage } from '../../core/errors';
import type { RideSnapshot } from '../../core/model';
import {
  applyStopProgressToRide,
  parseStopProgressResponse,
} from '../../core/stops';

export const STOP_PROGRESS_UNCONFIRMED_MESSAGE = 'Stop progress could not be confirmed.';

export interface StopPassDeps {
  readonly passStop: (
    rideId: string,
    sequence: number,
    idempotencyKey: string,
  ) => Promise<unknown>;
  readonly nextKey: () => string;
}

export type StopPassOutcome =
  | { readonly kind: 'unavailable' }
  | { readonly kind: 'ignored' }
  | {
    readonly kind: 'updated';
    readonly ride: RideSnapshot;
    readonly sequence: number;
  }
  | { readonly kind: 'error'; readonly message: string; readonly sequence: number };

/**
 * Explicit manual stop pass: only the next pending intermediate stop (shared
 * `pendingStops` selector) may be passed, using a fresh Idempotency-Key per
 * explicit attempt. Progress reconciles only from the authoritative response;
 * a failed attempt surfaces a retryable public error and never advances from
 * client GPS.
 */
export async function submitPassNextStop(
  deps: StopPassDeps,
  attempt: {
    readonly ride: RideSnapshot;
    readonly isCurrent: () => boolean;
  },
): Promise<StopPassOutcome> {
  if (attempt.ride.stopsUnavailable) return { kind: 'unavailable' };
  const next = pendingStops(attempt.ride.stops)[0];
  if (!next) return { kind: 'unavailable' };
  const sequence = next.sequence;
  let response: unknown;
  try {
    response = await deps.passStop(attempt.ride.id, sequence, deps.nextKey());
  } catch (cause) {
    if (!attempt.isCurrent()) return { kind: 'ignored' };
    return { kind: 'error', message: publicMessage(cause), sequence };
  }
  if (!attempt.isCurrent()) return { kind: 'ignored' };
  const progress = parseStopProgressResponse(response);
  if (!progress || progress.rideId !== attempt.ride.id) {
    return { kind: 'error', message: STOP_PROGRESS_UNCONFIRMED_MESSAGE, sequence };
  }
  const ride = applyStopProgressToRide(attempt.ride, {
    rideId: progress.rideId,
    stopId: progress.stop.id,
    sequence: progress.stop.sequence,
    status: 'passed',
    passedAt: progress.stop.passed_at,
  });
  if (!ride) {
    return { kind: 'error', message: STOP_PROGRESS_UNCONFIRMED_MESSAGE, sequence };
  }
  return { kind: 'updated', ride, sequence };
}
