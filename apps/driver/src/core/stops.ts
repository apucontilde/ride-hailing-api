import {
  asRecord,
  optionalString,
  parseRideStop,
  parseRideStops,
  parseVersion,
  type RideSnapshot,
  type RideStopSnapshot,
} from './model';

export const STOPS_UNAVAILABLE_MESSAGE = 'Ride stops could not be loaded.';

export interface StopProgressUpdate {
  readonly rideId?: string;
  readonly stopId?: string;
  readonly sequence?: number;
  readonly status: 'passed';
  readonly passedAt?: string | null;
}

function parseProgressRecord(value: unknown): StopProgressUpdate | undefined {
  const record = asRecord(value);
  if (!record) return undefined;
  // WS frames may arrive flat or wrapped in a `data` envelope; accept both.
  const data = asRecord(record.data);
  const source = data ? { ...record, ...data } : record;
  if (optionalString(source.status) !== 'passed') return undefined;
  const sequenceRaw = source.sequence;
  const sequence = typeof sequenceRaw === 'number' && Number.isFinite(sequenceRaw)
    ? sequenceRaw
    : undefined;
  const stopId = optionalString(source.stop_id) ?? optionalString(source.id);
  if (sequence === undefined && stopId === undefined) return undefined;
  const passedAtRaw = source.passed_at;
  const passedAt = typeof passedAtRaw === 'string' && passedAtRaw.length > 0
    ? passedAtRaw
    : null;
  return {
    rideId: optionalString(source.ride_id),
    ...(stopId === undefined ? {} : { stopId }),
    ...(sequence === undefined ? {} : { sequence }),
    status: 'passed',
    passedAt,
  };
}

/** Parse a `ride.stop_progress` WS frame into a monotonic pass update. */
export function parseStopProgressMessage(value: unknown): StopProgressUpdate | undefined {
  return parseProgressRecord(value);
}

/** Parse the `POST /driver/rides/:id/stops/:sequence/pass` response. */
export function parseStopProgressResponse(value: unknown): {
  readonly rideId: string;
  readonly stop: RideStopSnapshot;
} | undefined {
  const root = asRecord(value);
  const rideId = optionalString(root?.ride_id);
  const stop = parseRideStop(root?.stop);
  if (!rideId || !stop) return undefined;
  return { rideId, stop };
}

function matchesStop(stop: RideStopSnapshot, update: StopProgressUpdate): boolean {
  if (update.stopId !== undefined && stop.id !== undefined) {
    return stop.id === update.stopId;
  }
  return update.sequence !== undefined && stop.sequence === update.sequence;
}

/**
 * Apply a server-owned stop pass to one ride. Progress is monotonic: a passed
 * stop never reverts to pending, and frames for a different ride are ignored.
 */
export function applyStopProgressToRide(
  ride: RideSnapshot,
  update: StopProgressUpdate,
): RideSnapshot | null {
  if (update.rideId !== undefined && update.rideId !== ride.id) return null;
  if (ride.stopsUnavailable) return null;
  let changed = false;
  const stops = ride.stops.map((stop) => {
    if (!matchesStop(stop, update)) return stop;
    if (stop.status === 'passed') return stop;
    changed = true;
    return {
      ...stop,
      status: 'passed' as const,
      passed_at: update.passedAt ?? stop.passed_at ?? null,
    };
  });
  if (!changed) return null;
  return { ...ride, stops };
}

function mergePassedStatus(
  incoming: readonly RideStopSnapshot[],
  current: readonly RideStopSnapshot[],
): RideStopSnapshot[] {
  return incoming.map((stop) => {
    if (stop.status === 'passed') return stop;
    const previous = current.find((candidate) => candidate.sequence === stop.sequence
      && candidate.kind === stop.kind);
    if (!previous || previous.status !== 'passed') return stop;
    return {
      ...stop,
      status: 'passed' as const,
      passed_at: previous.passed_at ?? stop.passed_at ?? null,
    };
  });
}

/**
 * Merge an authoritative ride read into the currently displayed ride:
 * - passed stop progress is monotonic (a stale pending refetch cannot reopen a
 *   passed stop);
 * - a response without a usable stops array (e.g. PUT status) keeps already
 *   loaded stops instead of wiping the itinerary;
 * - a failed stops load with nothing loaded stays flagged `stopsUnavailable` so
 *   in-progress routing/markers fail honestly.
 */
function preserveNewerVersion(
  current: RideSnapshot | null,
  sameRide: boolean,
  incoming: RideSnapshot,
  merged: RideSnapshot,
): RideSnapshot {
  if (!sameRide || current === null) return merged;
  const currentVersion = parseVersion(current.version);
  const incomingVersion = parseVersion(incoming.version);
  if (
    currentVersion !== undefined
    && (incomingVersion === undefined || incomingVersion < currentVersion)
  ) {
    return merged.version === currentVersion ? merged : { ...merged, version: currentVersion };
  }
  return merged;
}

export function mergeAuthoritativeRide(
  current: RideSnapshot | null,
  incoming: RideSnapshot,
): RideSnapshot {
  const sameRide = current !== null && current.id === incoming.id;
  if (!incoming.stopsUnavailable) {
    const stops = mergePassedStatus(
      parseRideStops(incoming.stops).stops,
      sameRide && !current.stopsUnavailable ? current.stops : [],
    );
    return preserveNewerVersion(current, sameRide, incoming, {
      ...incoming,
      stops,
      stopsUnavailable: undefined,
      stopsError: undefined,
    });
  }
  if (sameRide && !current.stopsUnavailable) {
    return preserveNewerVersion(current, sameRide, incoming, {
      ...incoming,
      stops: current.stops,
      stopsUnavailable: undefined,
      stopsError: undefined,
    });
  }
  return preserveNewerVersion(current, sameRide, incoming, {
    ...incoming,
    stopsUnavailable: true,
    stopsError: incoming.stopsError ?? STOPS_UNAVAILABLE_MESSAGE,
  });
}
