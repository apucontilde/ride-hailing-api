import type {
  HandlerRideResponse,
  HandlerRideWithStopsResponse,
  ModelRide,
  ModelRideStop,
} from '@ride-hailing/api-client';
import type { ConflictFailureLike } from '../consistency/version';

export type RidePaymentChangeOutcome =
  | { readonly kind: 'changed'; readonly ride: ModelRide }
  | {
      readonly kind: 'conflict';
      readonly message: string;
      readonly ride?: ModelRide | null;
      readonly stops?: readonly ModelRideStop[];
      readonly refreshError?: string;
    }
  | { readonly kind: 'failed'; readonly message: string }
  | { readonly kind: 'stale' };

export interface RidePaymentChangeDeps {
  readonly change: () => Promise<HandlerRideResponse>;
  readonly refresh: () => Promise<HandlerRideWithStopsResponse>;
  readonly isCurrent: () => boolean;
  readonly isConflict: (failure: ConflictFailureLike | unknown) => boolean;
  readonly failureFrom: (error: unknown) => ConflictFailureLike;
}

/**
 * Runs one explicit payment-method change. A conflict refreshes the ride and
 * returns the public message; the chooser stays open and the caller only
 * retries when the rider explicitly asks to.
 */
export async function runRidePaymentChange(
  deps: RidePaymentChangeDeps,
): Promise<RidePaymentChangeOutcome> {
  try {
    const response = await deps.change();
    if (!deps.isCurrent()) return { kind: 'stale' };
    if (!response?.ride) {
      return { kind: 'failed', message: 'The server did not return the updated ride.' };
    }
    return { kind: 'changed', ride: response.ride };
  } catch (error) {
    if (!deps.isCurrent()) return { kind: 'stale' };
    const failure = deps.failureFrom(error);
    if (!deps.isConflict(failure)) return { kind: 'failed', message: failure.message };
    try {
      const current = await deps.refresh();
      if (!deps.isCurrent()) return { kind: 'stale' };
      return {
        kind: 'conflict',
        message: failure.message,
        ride: current?.ride ?? null,
        stops: current?.stops,
      };
    } catch (refreshError) {
      if (!deps.isCurrent()) return { kind: 'stale' };
      return {
        kind: 'conflict',
        message: failure.message,
        refreshError: deps.failureFrom(refreshError).message,
      };
    }
  }
}
