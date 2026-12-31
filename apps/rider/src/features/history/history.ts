import type { HandlerRideReceiptResponse, ModelRide } from '@ride-hailing/api-client';
import {
  cancellationSnapshotView,
  type CancellationSnapshotView,
} from '../ride/cancelFlow';
import type { ReceiptCancellationSummary } from '../ride/receiptBreakdown';
import { formatApiMoney } from '../ride/format';
import { riderStatusCopy } from '../ride/state';

export interface HistoryCancellationPaymentView {
  readonly statusKey: string;
  readonly statusLabel: string;
  readonly amountLabel?: string;
}

export interface HistoryCancellationView extends CancellationSnapshotView {
  readonly payment?: HistoryCancellationPaymentView;
}

export interface RideHistoryRowView {
  readonly id: string;
  readonly status: string;
  readonly date: string;
  readonly dateTime: string | undefined;
  readonly pickup: string;
  readonly dropoff: string;
  readonly fare: string;
  readonly hasPaymentMethod: boolean;
  readonly cancellation?: HistoryCancellationView;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function clean(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

export const HISTORY_PAGE_LIMIT = 20;

export interface HistoryPage {
  readonly rides: readonly ModelRide[];
  readonly nextCursor: string | undefined;
  readonly hasMore: boolean;
}

/**
 * Parse the generated cursor envelope defensively. Opaque cursors are only
 * forwarded verbatim when the server provides a non-empty string; malformed or
 * missing metadata fails safe to a final page and never invents a cursor.
 */
export function parseHistoryPage(response: unknown): HistoryPage {
  if (!isRecord(response)) {
    return { rides: [], nextCursor: undefined, hasMore: false };
  }
  const rawRides = response.rides;
  const rides = Array.isArray(rawRides)
    ? rawRides.filter((ride): ride is ModelRide => isRecord(ride) && clean(ride.id).length > 0)
    : [];
  const rawCursor = response.next_cursor;
  const nextCursor = typeof rawCursor === 'string' && clean(rawCursor).length > 0
    ? rawCursor
    : undefined;
  const hasMore = response.has_more === true && nextCursor !== undefined;
  return { rides, nextCursor, hasMore };
}

export type HistoryReceiptResultApplication =
  | { readonly preserve: true; readonly receipt?: undefined }
  | { readonly preserve: false; readonly receipt: HandlerRideReceiptResponse };

/** Preserve a rendered receipt on 304; materialize cached data on fresh mounts. */
export function resolveHistoryReceiptResult(
  hadReceipt: boolean,
  result: { readonly notModified: boolean; readonly data: HandlerRideReceiptResponse },
): HistoryReceiptResultApplication {
  if (result.notModified && hadReceipt) return { preserve: true };
  return { preserve: false, receipt: result.data };
}

export function parseHistoryRides(response: unknown): ModelRide[] {
  return [...parseHistoryPage(response).rides];
}

export type HistoryResetOutcome =
  | { readonly preserve: true; readonly page?: undefined }
  | { readonly preserve: false; readonly page: HistoryPage };

/**
 * Maps a conditional history-page result to the screen state change: a 304
 * for an already-loaded current page preserves rows/cursor/selection, while a
 * 200 (or a first load) replaces the page from the response body.
 */
export function resolveHistoryResetResult(
  hadLoadedPage: boolean,
  result: { readonly notModified: boolean; readonly data: unknown },
): HistoryResetOutcome {
  if (result.notModified && hadLoadedPage) return { preserve: true };
  return { preserve: false, page: parseHistoryPage(result.data) };
}

/** Append pages in server order and drop duplicate ride ids defensively. */
export function appendHistoryRides(
  current: readonly ModelRide[],
  incoming: readonly ModelRide[],
): readonly ModelRide[] {
  const seen = new Set<string>();
  const merged: ModelRide[] = [];
  for (const ride of [...current, ...incoming]) {
    const id = clean(ride.id);
    if (id.length === 0 || seen.has(id)) continue;
    seen.add(id);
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

export function historyStatusLabel(status: string | undefined): string {
  const raw = clean(status);
  switch (raw) {
    case 'pending':
    case 'accepted':
    case 'driver_arrived':
    case 'in_progress':
    case 'completed':
    case 'cancelled':
    case 'no_driver_available':
      return riderStatusCopy(raw).primary;
    default:
      return raw.length > 0 ? raw : 'Status unavailable';
  }
}

export function historyRideDate(ride: ModelRide): string | undefined {
  const candidates = [
    ride.completed_at,
    ride.cancelled_at,
    ride.requested_at,
    ride.created_at,
    ride.updated_at,
  ];
  for (const candidate of candidates) {
    const raw = clean(candidate);
    if (raw.length === 0) continue;
    const parsed = new Date(raw);
    if (!Number.isNaN(parsed.getTime())) return raw;
  }
  const fallback = candidates.map(clean).find((value) => value.length > 0);
  return fallback;
}

export function formatHistoryDate(raw: string | undefined): string {
  const value = clean(raw);
  if (value.length === 0) return 'Date unavailable';
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return value;
  return parsed.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

function historyCancellationFromRide(
  ride: ModelRide,
  receiptCancellation?: ReceiptCancellationSummary,
): HistoryCancellationView | undefined {
  const cancelled = clean(ride.status) === 'cancelled';
  const hasSnapshot = clean(ride.cancelled_by).length > 0
    || clean(ride.cancellation_reason_code).length > 0
    || clean(ride.cancellation_reason_label).length > 0
    || clean(ride.cancellation_note).length > 0
    || clean(ride.cancellation_fee_waiver_reason).length > 0
    || typeof ride.cancellation_fee_cents === 'number';
  if (!cancelled && !hasSnapshot) return undefined;
  const cancellationCurrency = clean(ride.cancellation_currency)
    || clean(ride.fare_currency ?? undefined)
    || undefined;
  const snapshot = cancellationSnapshotView({
    cancelledBy: ride.cancelled_by,
    reasonCode: ride.cancellation_reason_code,
    reasonLabel: ride.cancellation_reason_label,
    note: ride.cancellation_note,
    feeCents: ride.cancellation_fee_cents,
    currency: cancellationCurrency,
    waiverReason: ride.cancellation_fee_waiver_reason,
  });
  const payment = receiptCancellation?.payment !== undefined
    ? {
        statusKey: receiptCancellation.payment.statusKey,
        statusLabel: receiptCancellation.payment.statusLabel,
        ...(receiptCancellation.paymentAmountLabel !== undefined
          ? { amountLabel: receiptCancellation.paymentAmountLabel }
          : {}),
      }
    : undefined;
  return {
    ...snapshot,
    ...(payment !== undefined ? { payment } : {}),
  };
}

export function historyRowFromRide(
  ride: ModelRide,
  receiptCancellation?: ReceiptCancellationSummary,
): RideHistoryRowView {
  const dateTime = historyRideDate(ride);
  const pickup = clean(ride.pickup_address) || 'Pickup';
  const dropoff = clean(ride.dropoff_address) || 'Destination';
  const currency = typeof ride.fare_currency === 'string' ? ride.fare_currency : undefined;
  const cancellation = historyCancellationFromRide(ride, receiptCancellation);
  return {
    id: clean(ride.id),
    status: historyStatusLabel(ride.status),
    date: formatHistoryDate(dateTime),
    dateTime,
    pickup,
    dropoff,
    fare: formatApiMoney(ride.total_fare, currency),
    hasPaymentMethod: clean(ride.payment_method_id).length > 0,
    ...(cancellation !== undefined ? { cancellation } : {}),
  };
}
