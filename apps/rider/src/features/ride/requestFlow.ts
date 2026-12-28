import type {
  HandlerRideWithStopsResponse,
  ModelRide,
  ModelRideStop,
} from '@ride-hailing/api-client';

export type RideCreationOutcome =
  | {
      readonly kind: 'ride';
      readonly ride: ModelRide;
      readonly stops: readonly ModelRideStop[] | undefined;
      readonly source: 'created' | 'reconciled';
    }
  | { readonly kind: 'none'; readonly error?: string }
  | { readonly kind: 'stale' };

export interface RideCreationDeps {
  readonly create: () => Promise<HandlerRideWithStopsResponse>;
  readonly current: () => Promise<HandlerRideWithStopsResponse>;
  readonly isCurrent: () => boolean;
  readonly messageForError: (error: unknown) => string;
}

/**
 * Resolve POST /rides without leaving a committed ride invisible.
 *
 * A non-null create response is authoritative and returns immediately. Any
 * ambiguous outcome (a thrown timeout/network/parse error after a possible
 * server commit, or a 2xx without a ride payload) reconciles through
 * GET /rides/current; an active ride is adopted, while a confirmed null leaves
 * the rider on Home with the original public failure message.
 */
export async function resolveRideCreation(
  deps: RideCreationDeps,
): Promise<RideCreationOutcome> {
  let createError: unknown;
  let createFailed = false;
  try {
    const created = await deps.create();
    if (!deps.isCurrent()) return { kind: 'stale' };
    if (created?.ride) {
      return {
        kind: 'ride',
        ride: created.ride,
        stops: created.stops,
        source: 'created',
      };
    }
  } catch (error) {
    if (!deps.isCurrent()) return { kind: 'stale' };
    createError = error;
    createFailed = true;
  }

  try {
    const current = await deps.current();
    if (!deps.isCurrent()) return { kind: 'stale' };
    if (current?.ride) {
      return {
        kind: 'ride',
        ride: current.ride,
        stops: current.stops,
        source: 'reconciled',
      };
    }
    return createFailed
      ? { kind: 'none', error: deps.messageForError(createError) }
      : { kind: 'none' };
  } catch (currentError) {
    if (!deps.isCurrent()) return { kind: 'stale' };
    return {
      kind: 'none',
      error: deps.messageForError(createFailed ? createError : currentError),
    };
  }
}

export type CurrentRideOutcome =
  | {
      readonly kind: 'ride';
      readonly ride: ModelRide | null;
      readonly stops: readonly ModelRideStop[] | undefined;
    }
  | { readonly kind: 'stale' }
  | { readonly kind: 'failed' };

export interface CurrentRideDeps {
  readonly current: () => Promise<HandlerRideWithStopsResponse>;
  readonly isCurrent: () => boolean;
}

/** Authoritative restore fetch; failures are outages, never "no ride". */
export async function resolveCurrentRide(
  deps: CurrentRideDeps,
): Promise<CurrentRideOutcome> {
  try {
    const current = await deps.current();
    if (!deps.isCurrent()) return { kind: 'stale' };
    return { kind: 'ride', ride: current?.ride ?? null, stops: current?.stops };
  } catch {
    return deps.isCurrent() ? { kind: 'failed' } : { kind: 'stale' };
  }
}

export interface LifecycleTicket {
  readonly requestId: number;
  readonly epoch: number;
}

/** Issue a restore ticket and stamp it with the lifecycle epoch it started in. */
export function nextLifecycleTicket(
  latestRequestId: number,
  epoch: number,
): LifecycleTicket {
  return { requestId: latestRequestId + 1, epoch };
}

/**
 * A restore result applies only while it is still the newest restore request
 * AND no local lifecycle dispatch happened since it started (create response,
 * WS event, cancel, sign out, ...).
 */
export function isLifecycleTicketCurrent(
  ticket: LifecycleTicket,
  latestRequestId: number,
  currentEpoch: number,
): boolean {
  return ticket.requestId === latestRequestId && ticket.epoch === currentEpoch;
}
