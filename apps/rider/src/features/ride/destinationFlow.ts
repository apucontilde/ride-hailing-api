import type {
  HandlerRideWithStopsResponse,
  ModelRide,
  ModelRideStop,
} from '@ride-hailing/api-client';
import type { ConflictFailureLike } from '../consistency/version';

export type DestinationChangeOutcome =
  | {
      readonly kind: 'changed';
      readonly ride: ModelRide;
      readonly stops: readonly ModelRideStop[] | undefined;
    }
  | {
      readonly kind: 'conflict';
      readonly message: string;
      readonly ride?: ModelRide | null;
      readonly stops?: readonly ModelRideStop[];
      readonly refreshError?: string;
    }
  | { readonly kind: 'failed'; readonly message: string }
  | { readonly kind: 'stale' };

export interface DestinationChangeDeps {
  readonly change: () => Promise<HandlerRideWithStopsResponse>;
  readonly refresh: () => Promise<HandlerRideWithStopsResponse>;
  readonly isCurrent: () => boolean;
  readonly isConflict: (failure: ConflictFailureLike | unknown) => boolean;
  readonly failureFrom: (error: unknown) => ConflictFailureLike;
}

/**
 * Runs one explicit destination change. A conflict refreshes the authoritative
 * ride/stops and returns the server message; it never re-issues the change on
 * its own — the caller must wait for an explicit retry with the new version.
 */
export async function runDestinationChange(
  deps: DestinationChangeDeps,
): Promise<DestinationChangeOutcome> {
  try {
    const response = await deps.change();
    if (!deps.isCurrent()) return { kind: 'stale' };
    if (!response?.ride) {
      return { kind: 'failed', message: 'The server did not return the updated ride.' };
    }
    return { kind: 'changed', ride: response.ride, stops: response.stops };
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
