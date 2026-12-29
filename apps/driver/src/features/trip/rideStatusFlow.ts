import { publicMessage } from '../../core/errors';
import { parseRideResponse, type RideSnapshot } from '../../core/model';
import { isRideStatusConflict } from '../../core/stage';

export type DriverRideStatus = 'driver_arrived' | 'in_progress' | 'completed';

export interface RideStatusDeps {
  readonly setRideStatus: (id: string, status: DriverRideStatus) => Promise<unknown>;
  readonly getCurrentRide: () => Promise<unknown>;
}

export interface RideStatusAttempt {
  readonly rideId: string;
  readonly status: DriverRideStatus;
  readonly isCurrent: () => boolean;
}

export type RideStatusResult =
  | { readonly kind: 'ignored' }
  | { readonly kind: 'ride'; readonly ride: RideSnapshot; readonly message?: string }
  | { readonly kind: 'cleared'; readonly message?: string }
  | { readonly kind: 'unchanged'; readonly message?: string }
  | { readonly kind: 'error'; readonly message: string };

type ConvergeResult =
  | { readonly kind: 'ignored' }
  | { readonly kind: 'ride'; readonly ride: RideSnapshot }
  | { readonly kind: 'cleared' }
  | { readonly kind: 'unchanged' };

async function convergeCurrentRide(
  deps: RideStatusDeps,
  rideId: string,
  isCurrent: () => boolean,
): Promise<ConvergeResult> {
  try {
    const parsed = parseRideResponse(await deps.getCurrentRide());
    if (!isCurrent()) return { kind: 'ignored' };
    if (!parsed) return { kind: 'cleared' };
    if (parsed.id !== rideId) return { kind: 'unchanged' };
    return { kind: 'ride', ride: parsed };
  } catch {
    if (!isCurrent()) return { kind: 'ignored' };
    return { kind: 'unchanged' };
  }
}

function withMessage(result: ConvergeResult, message?: string): RideStatusResult {
  switch (result.kind) {
    case 'ignored':
      return { kind: 'ignored' };
    case 'ride':
      return { kind: 'ride', ride: result.ride, ...(message ? { message } : {}) };
    case 'cleared':
      return { kind: 'cleared', ...(message ? { message } : {}) };
    case 'unchanged':
      return { kind: 'unchanged', ...(message ? { message } : {}) };
  }
}

/**
 * PUT /driver/rides/:id/status never sends expected_version. Local ride
 * version/stage only advance from authoritative responses; 400/409 conflicts
 * converge from GET /driver/rides/current under ride-id/generation guards so
 * an exited ride is never resurrected and no optimistic stage jump occurs.
 */
export async function submitRideStatusTransition(
  deps: RideStatusDeps,
  attempt: RideStatusAttempt,
): Promise<RideStatusResult> {
  if (!attempt.isCurrent()) return { kind: 'ignored' };
  try {
    const response = await deps.setRideStatus(attempt.rideId, attempt.status);
    if (!attempt.isCurrent()) return { kind: 'ignored' };
    const parsed = parseRideResponse(response);
    if (parsed && parsed.id === attempt.rideId && parsed.status !== 'unknown') {
      return { kind: 'ride', ride: parsed };
    }
    return withMessage(await convergeCurrentRide(deps, attempt.rideId, attempt.isCurrent));
  } catch (cause) {
    if (!attempt.isCurrent()) return { kind: 'ignored' };
    const message = publicMessage(cause);
    if (!isRideStatusConflict(cause)) return { kind: 'error', message };
    return withMessage(
      await convergeCurrentRide(deps, attempt.rideId, attempt.isCurrent),
      message,
    );
  }
}
