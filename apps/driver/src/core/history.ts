import { asRecord, optionalNumber, optionalString } from './model';
import {
  parseDriverCancellationRide,
  type DriverCancellationSnapshot,
} from './cancellation';
import {
  CASH_LABEL,
  COMPLETED_CASH_PENDING_COPY,
  PAYMENT_RECEIVED_LABEL,
  SAVED_PAYMENT_METHOD_LABEL,
  paymentMethodLabel,
  paymentStatusCopy,
  paymentStatusFromRide,
  type RidePaymentMethodType,
  type RidePaymentSnapshot,
  type RidePaymentStatus,
} from './receipt';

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
  /** Strict payment method/status; missing/malformed stays unknown (never Cash/paid). */
  readonly paymentStatus: RidePaymentStatus;
  readonly paymentMethodType: RidePaymentMethodType;
  readonly paymentFailureReason?: string;
  readonly paymentPaidAt?: string;
  readonly version?: number;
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
  const payment = paymentStatusFromRide(ride);
  return {
    id,
    status: optionalString(ride.status) ?? 'unknown',
    pickupAddress: optionalString(ride.pickup_address),
    dropoffAddress: optionalString(ride.dropoff_address),
    date: rideDate(ride),
    fareMajor: optionalNumber(ride.total_fare),
    currency: optionalString(ride.fare_currency),
    ...(cancellation !== undefined ? { cancellation } : {}),
    paymentStatus: payment.status,
    paymentMethodType: payment.methodType,
    ...(payment.failureReason !== undefined ? { paymentFailureReason: payment.failureReason } : {}),
    ...(payment.paidAt !== undefined ? { paymentPaidAt: payment.paidAt } : {}),
    ...(payment.version !== undefined ? { version: payment.version } : {}),
  };
}

export interface HistoryPaymentView {
  readonly methodLabel?: string;
  readonly statusLabel: string;
  /** Row/detail copy: `Cash · Payment pending`, `Cash · Payment received`, etc. */
  readonly text: string;
  readonly showAction: boolean;
  readonly readOnly: boolean;
  readonly failed: boolean;
  readonly failure?: string;
  readonly supportingCopy?: string;
}

/**
 * Per-trip history payment state per resolved decisions:
 * - non-completed rides hide payment state/action entirely;
 * - Cash pending: `Cash · Payment pending` + per-trip action;
 * - Cash confirmed: `Cash · Payment received`, no action;
 * - card/wallet: read-only pending/paid/failed labels;
 * - missing/unknown method: existing status copy only (legacy paid keeps `Paid`),
 *   no method row/action; unknown status is not shown.
 */
export function historyPaymentView(
  ride: Pick<
    HistoryRide,
    'status' | 'paymentStatus' | 'paymentMethodType' | 'paymentFailureReason'
  > | null | undefined,
): HistoryPaymentView | undefined {
  if (!ride || ride.status !== 'completed') return undefined;
  if (ride.paymentStatus === 'unknown') return undefined;
  const snapshot: RidePaymentSnapshot = {
    status: ride.paymentStatus,
    methodType: ride.paymentMethodType,
    ...(ride.paymentFailureReason !== undefined ? { failureReason: ride.paymentFailureReason } : {}),
  };
  const copy = paymentStatusCopy(snapshot);
  const methodLabel = paymentMethodLabel(ride.paymentMethodType);
  if (ride.paymentMethodType === 'cash') {
    if (ride.paymentStatus === 'pending') {
      return {
        methodLabel: CASH_LABEL,
        statusLabel: copy.status,
        text: `${CASH_LABEL} · ${copy.status}`,
        showAction: true,
        readOnly: false,
        failed: false,
        supportingCopy: COMPLETED_CASH_PENDING_COPY,
      };
    }
    if (ride.paymentStatus === 'paid') {
      return {
        methodLabel: CASH_LABEL,
        statusLabel: PAYMENT_RECEIVED_LABEL,
        text: `${CASH_LABEL} · ${PAYMENT_RECEIVED_LABEL}`,
        showAction: false,
        readOnly: true,
        failed: false,
      };
    }
    return {
      methodLabel: CASH_LABEL,
      statusLabel: copy.status,
      text: `${CASH_LABEL} · ${copy.status}`,
      showAction: false,
      readOnly: true,
      failed: copy.failed,
      ...(copy.failure !== undefined ? { failure: copy.failure } : {}),
    };
  }
  if (methodLabel !== undefined) {
    return {
      methodLabel,
      statusLabel: copy.status,
      text: `${methodLabel} · ${copy.status}`,
      showAction: false,
      readOnly: true,
      failed: copy.failed,
      ...(copy.failure !== undefined ? { failure: copy.failure } : {}),
    };
  }
  return {
    statusLabel: copy.status,
    text: copy.status,
    showAction: false,
    readOnly: true,
    failed: copy.failed,
    ...(copy.failure !== undefined ? { failure: copy.failure } : {}),
  };
}

export function historyPaymentSupportingCopy(
  ride: Pick<
    HistoryRide,
    'status' | 'paymentStatus' | 'paymentMethodType' | 'paymentFailureReason'
  > | null | undefined,
): string | undefined {
  return historyPaymentView(ride)?.supportingCopy;
}

export function historyPaymentActionTestID(rideId: string): string {
  return `driver-history-payment-received-${rideId}`;
}

export function historyPaymentStatusTestID(rideId: string): string {
  return `driver-history-payment-status-${rideId}`;
}

export { SAVED_PAYMENT_METHOD_LABEL };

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
