import { asRecord, optionalNumber, optionalString } from './model';
import {
  parseDriverCancellationRide,
  type DriverCancellationSnapshot,
} from './cancellation';

export const HISTORY_PAGE_LIMIT = 20;

export interface HistoryRide {
  readonly id: string;
  readonly status: string;
  readonly pickupAddress?: string;
  readonly dropoffAddress?: string;
  readonly date?: string;
  /** Ride amounts are MAJOR currency units; never treat them as cents. */
  readonly fareMajor?: number;
  readonly currency?: string;
  /** Driver-safe cancellation snapshot for cancelled rides (reason/fee/waiver/fault). */
  readonly cancellation?: DriverCancellationSnapshot;
}

export interface HistoryPage {
  readonly rides: readonly HistoryRide[];
  readonly nextCursor: string | undefined;
  readonly hasMore: boolean;
}

function rideDate(ride: Record<string, unknown>): string | undefined {
  return optionalString(ride.completed_at)
    ?? optionalString(ride.requested_at)
    ?? optionalString(ride.created_at)
    ?? optionalString(ride.updated_at);
}

function historyRideFrom(value: unknown): HistoryRide | undefined {
  const ride = asRecord(value);
  const id = optionalString(ride?.id);
  if (!ride || !id) return undefined;
  const cancellation = parseDriverCancellationRide(ride);
  return {
    id,
    status: optionalString(ride.status) ?? 'unknown',
    pickupAddress: optionalString(ride.pickup_address),
    dropoffAddress: optionalString(ride.dropoff_address),
    date: rideDate(ride),
    fareMajor: optionalNumber(ride.total_fare),
    currency: optionalString(ride.fare_currency),
    ...(cancellation !== undefined ? { cancellation } : {}),
  };
}

/**
 * Parse the generated cursor envelope defensively. Malformed rows are omitted
 * rather than synthesized, opaque cursors are forwarded verbatim, and missing
 * or malformed metadata fails safe to a final page without inventing a cursor.
 */
export function historyPageFrom(value: unknown): HistoryPage {
  const root = asRecord(value);
  const rides = root?.rides;
  const parsedRides = Array.isArray(rides)
    ? rides
      .map(historyRideFrom)
      .filter((ride): ride is HistoryRide => ride !== undefined)
    : [];
  const rawCursor = root?.next_cursor;
  const nextCursor = typeof rawCursor === 'string' && rawCursor.trim().length > 0
    ? rawCursor
    : undefined;
  const hasMore = root?.has_more === true && nextCursor !== undefined;
  return { rides: parsedRides, nextCursor, hasMore };
}

export function historyFrom(value: unknown): readonly HistoryRide[] {
  return historyPageFrom(value).rides;
}

export interface HistoryPageState {
  readonly rides: readonly HistoryRide[];
  readonly nextCursor: string | undefined;
  readonly hasMore: boolean;
  readonly loaded: boolean;
}

/**
 * Apply a history page response. A 304 on the first-page revalidation keeps
 * every currently loaded page/cursor (and the separately held receipt
 * selection); a 304 with no loaded page yet populates from the validated cache.
 * Load-more appends are idempotent and dedupe by ride id, so a cached 304 page
 * can still advance pagination without dropping earlier rows.
 */
export function applyHistoryPageState(
  current: HistoryPageState,
  incoming: HistoryPage,
  options: { readonly append: boolean; readonly notModified: boolean },
): HistoryPageState {
  if (options.notModified && !options.append && current.loaded) {
    return current;
  }
  if (options.append) {
    return {
      rides: appendHistoryRides(current.rides, incoming.rides),
      nextCursor: incoming.nextCursor,
      hasMore: incoming.hasMore,
      loaded: true,
    };
  }
  return {
    rides: incoming.rides,
    nextCursor: incoming.nextCursor,
    hasMore: incoming.hasMore,
    loaded: true,
  };
}

/** Append pages in server order and drop duplicate ride ids defensively. */
export function appendHistoryRides(
  current: readonly HistoryRide[],
  incoming: readonly HistoryRide[],
): readonly HistoryRide[] {
  const seen = new Set<string>();
  const merged: HistoryRide[] = [];
  for (const ride of [...current, ...incoming]) {
    if (ride.id.length === 0 || seen.has(ride.id)) continue;
    seen.add(ride.id);
    merged.push(ride);
  }
  return merged;
}

export function canLoadMoreHistory(hasMore: boolean, nextCursor: string | undefined): boolean {
  return hasMore && nextCursor !== undefined && nextCursor.length > 0;
}

export interface HistoryPaginationView {
  readonly showLoadMore: boolean;
  readonly showLoadingMore: boolean;
  readonly showLoadMoreError: boolean;
  readonly showEnd: boolean;
}

export function historyPaginationView(input: {
  readonly hasMore: boolean;
  readonly nextCursor: string | undefined;
  readonly loadingMore: boolean;
  readonly loadMoreError: string | undefined;
}): HistoryPaginationView {
  if (input.loadingMore) {
    return { showLoadMore: false, showLoadingMore: true, showLoadMoreError: false, showEnd: false };
  }
  if (input.loadMoreError) {
    return { showLoadMore: false, showLoadingMore: false, showLoadMoreError: true, showEnd: false };
  }
  const canLoadMore = canLoadMoreHistory(input.hasMore, input.nextCursor);
  return {
    showLoadMore: canLoadMore,
    showLoadingMore: false,
    showLoadMoreError: false,
    showEnd: !canLoadMore,
  };
}

export interface HistoryRequestState {
  generation: number;
  loadMoreInFlight: boolean;
}

export function createHistoryRequestState(): HistoryRequestState {
  return { generation: 0, loadMoreInFlight: false };
}

/** Start a fresh initial load/refresh and invalidate every earlier response. */
export function beginHistoryReset(state: HistoryRequestState): number {
  state.generation += 1;
  state.loadMoreInFlight = false;
  return state.generation;
}

/** Synchronous double-tap guard; returns the generation captured by the request. */
export function beginHistoryLoadMore(state: HistoryRequestState): number | undefined {
  if (state.loadMoreInFlight) return undefined;
  state.loadMoreInFlight = true;
  return state.generation;
}

export function isCurrentHistoryRequest(state: HistoryRequestState, generation: number): boolean {
  return state.generation === generation;
}

export function endHistoryLoadMore(state: HistoryRequestState, generation: number): boolean {
  if (state.generation !== generation) return false;
  state.loadMoreInFlight = false;
  return true;
}

/** Unmount/refresh cleanup: stale responses are ignored and load-more unlocks on reset. */
export function cancelHistoryRequests(state: HistoryRequestState): void {
  state.generation += 1;
  state.loadMoreInFlight = false;
}

export function formatHistoryDate(value: string | undefined): string {
  if (!value) return 'Not provided';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}
