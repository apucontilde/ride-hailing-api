import { describe, expect, it, vi } from 'vitest';
import type { ModelRide } from '@ride-hailing/api-client';
import { receiptCancellationSummary } from '../src/features/ride/receiptBreakdown';
import {
  appendHistoryRides,
  beginHistoryLoadMore,
  beginHistoryReset,
  cancelHistoryRequests,
  canLoadMoreHistory,
  createHistoryRequestState,
  endHistoryLoadMore,
  formatHistoryDate,
  historyPaginationView,
  historyRideDate,
  historyRowFromRide,
  historyStatusLabel,
  isCurrentHistoryRequest,
  parseHistoryPage,
  parseHistoryRides,
  resolveHistoryReceiptResult,
  resolveHistoryResetResult,
} from '../src/features/history/history';

vi.mock('react-native', async () => {
  const React = await import('react');
  const View = () => React.createElement('div');
  return {
    Platform: { OS: 'web' },
    View,
    Text: View,
    Pressable: View,
    TextInput: View,
    ScrollView: View,
    SafeAreaView: View,
  };
});

vi.mock('react-native-svg', async () => {
  const React = await import('react');
  const Svg = ({ children }: { children?: import('react').ReactNode }) =>
    React.createElement('svg', null, children);
  const shape = (name: string) => (props: Record<string, unknown>) =>
    React.createElement(name, props);
  return {
    default: Svg,
    Circle: shape('circle'),
    Line: shape('line'),
    Path: shape('path'),
    Polygon: shape('polygon'),
    Polyline: shape('polyline'),
    Rect: shape('rect'),
  };
});

describe('ride history parsing', () => {
  it('extracts only ride objects with ids from the untyped rides array', () => {
    const rides = parseHistoryRides({
      rides: [
        { id: 'ride-1', status: 'completed' },
        { id: '   ', status: 'completed' },
        { status: 'completed' },
        null,
        'nope',
        { id: 'ride-2', status: 'cancelled' },
      ],
    });

    expect(rides.map((ride) => ride.id)).toEqual(['ride-1', 'ride-2']);
    expect(parseHistoryRides(null)).toEqual([]);
    expect(parseHistoryRides({ rides: 'not-an-array' })).toEqual([]);
    expect(parseHistoryRides({})).toEqual([]);
  });

  it('parses cursor metadata verbatim and fails safe on malformed metadata', () => {
    const next = parseHistoryPage({
      rides: [{ id: 'ride-1', status: 'completed' }],
      next_cursor: 'opaque+server=cursor',
      has_more: true,
    });
    expect(next.rides.map((ride) => ride.id)).toEqual(['ride-1']);
    expect(next.nextCursor).toBe('opaque+server=cursor');
    expect(next.hasMore).toBe(true);

    const final = parseHistoryPage({ rides: [{ id: 'ride-2' }], has_more: false });
    expect(final.nextCursor).toBeUndefined();
    expect(final.hasMore).toBe(false);

    const missingCursor = parseHistoryPage({ rides: [], has_more: true });
    expect(missingCursor.nextCursor).toBeUndefined();
    expect(missingCursor.hasMore).toBe(false);
    expect(canLoadMoreHistory(missingCursor.hasMore, missingCursor.nextCursor)).toBe(false);

    const malformed = parseHistoryPage({
      rides: [{ id: 'ride-3' }],
      next_cursor: 42,
      has_more: 'yes',
    });
    expect(malformed.nextCursor).toBeUndefined();
    expect(malformed.hasMore).toBe(false);

    const blankCursor = parseHistoryPage({ rides: [], next_cursor: '   ', has_more: true });
    expect(blankCursor.nextCursor).toBeUndefined();
    expect(blankCursor.hasMore).toBe(false);
  });

  it('appends pages in server order and dedupes by ride id without losing selection', () => {
    const merged = appendHistoryRides(
      [{ id: 'ride-1', status: 'completed' }, { id: 'ride-2', status: 'completed' }],
      [
        { id: 'ride-2', status: 'completed' },
        { id: 'ride-3', status: 'cancelled' },
        { id: 'ride-1', status: 'completed' },
        { id: '   ', status: 'completed' },
      ],
    );
    expect(merged.map((ride) => ride.id)).toEqual(['ride-1', 'ride-2', 'ride-3']);
    expect(merged.find((ride) => ride.id === 'ride-2')?.id).toBe('ride-2');
  });

  it('derives initial, loading-more, error/retry and final-pagination view states', () => {
    expect(historyPaginationView({
      hasMore: true,
      nextCursor: 'cursor-1',
      loadingMore: false,
      loadMoreError: undefined,
    })).toEqual({
      showLoadMore: true,
      showLoadingMore: false,
      showLoadMoreError: false,
      showEnd: false,
    });

    expect(historyPaginationView({
      hasMore: true,
      nextCursor: 'cursor-1',
      loadingMore: true,
      loadMoreError: undefined,
    })).toEqual({
      showLoadMore: false,
      showLoadingMore: true,
      showLoadMoreError: false,
      showEnd: false,
    });

    expect(historyPaginationView({
      hasMore: true,
      nextCursor: 'cursor-1',
      loadingMore: false,
      loadMoreError: 'network down',
    })).toEqual({
      showLoadMore: false,
      showLoadingMore: false,
      showLoadMoreError: true,
      showEnd: false,
    });

    expect(historyPaginationView({
      hasMore: false,
      nextCursor: undefined,
      loadingMore: false,
      loadMoreError: undefined,
    })).toEqual({
      showLoadMore: false,
      showLoadingMore: false,
      showLoadMoreError: false,
      showEnd: true,
    });
  });

  it('guards double-taps and ignores stale responses after refresh or unmount', () => {
    const state = createHistoryRequestState();
    const generation = beginHistoryReset(state);
    const first = beginHistoryLoadMore(state);
    expect(first).toBe(generation);
    expect(beginHistoryLoadMore(state)).toBeUndefined();

    const refreshed = beginHistoryReset(state);
    expect(isCurrentHistoryRequest(state, generation)).toBe(false);
    expect(isCurrentHistoryRequest(state, refreshed)).toBe(true);
    expect(endHistoryLoadMore(state, generation)).toBe(false);
    expect(beginHistoryLoadMore(state)).toBe(refreshed);
    expect(endHistoryLoadMore(state, refreshed)).toBe(true);

    cancelHistoryRequests(state);
    expect(isCurrentHistoryRequest(state, refreshed)).toBe(false);
    expect(endHistoryLoadMore(state, refreshed)).toBe(false);
  });

  it('preserves the current page on a 304 and replaces it on a 200', () => {
    const page = { rides: [{ id: 'ride-9', status: 'completed' }], next_cursor: undefined };
    const revalidated = resolveHistoryResetResult(true, { notModified: true, data: page });
    expect(revalidated).toEqual({ preserve: true });

    const fresh = resolveHistoryResetResult(true, {
      notModified: false,
      data: {
        rides: [{ id: 'ride-10', status: 'cancelled' }],
        next_cursor: 'opaque-2',
        has_more: true,
      },
    });
    expect(fresh).toMatchObject({
      preserve: false,
      page: { rides: [{ id: 'ride-10' }], nextCursor: 'opaque-2', hasMore: true },
    });

    // A first load receiving 304 still has to materialize the cached page body.
    const firstLoad = resolveHistoryResetResult(false, { notModified: true, data: page });
    expect(firstLoad).toMatchObject({
      preserve: false,
      page: { rides: [{ id: 'ride-9' }], nextCursor: undefined, hasMore: false },
    });
  });

  it('preserves a rendered receipt on 304 and materializes cached data on a fresh view', () => {
    const data = { receipt: { region_id: 'cr-sj', currency: 'USD' } };
    expect(resolveHistoryReceiptResult(true, { notModified: true, data })).toEqual({ preserve: true });
    expect(resolveHistoryReceiptResult(false, { notModified: true, data })).toEqual({
      preserve: false,
      receipt: data,
    });
    expect(resolveHistoryReceiptResult(true, { notModified: false, data })).toEqual({
      preserve: false,
      receipt: data,
    });
  });

  it('maps a row with API currency and pickup/dropoff labels', () => {
    const row = historyRowFromRide({
      id: 'ride-1',
      status: 'completed',
      completed_at: '2026-12-20T12:30:00.000Z',
      pickup_address: 'Avenida Central',
      dropoff_address: 'Mall San Pedro',
      total_fare: 12.5,
      fare_currency: 'EUR',
    });

    expect(row.id).toBe('ride-1');
    expect(row.status).toBe('Ride complete');
    expect(row.pickup).toBe('Avenida Central');
    expect(row.dropoff).toBe('Mall San Pedro');
    expect(row.fare).toBe('€12.50');
    expect(row.dateTime).toBe('2026-12-20T12:30:00.000Z');
    expect(row.date.length).toBeGreaterThan(0);
  });

  it('never hardcodes a currency symbol or rounds to whole units', () => {
    const row = historyRowFromRide({
      id: 'ride-2',
      status: 'completed',
      total_fare: 7.11,
      fare_currency: 'CRC',
    });
    expect(row.fare).not.toContain('$');
    expect(row.fare).toContain('7.11');
  });

  it('falls back honestly for unknown statuses, dates, and missing currency', () => {
    expect(historyStatusLabel('mystery')).toBe('mystery');
    expect(historyStatusLabel(undefined)).toBe('Status unavailable');
    expect(formatHistoryDate(undefined)).toBe('Date unavailable');
    expect(formatHistoryDate('not-a-date')).toBe('not-a-date');
    expect(historyRideDate({ id: 'x' })).toBeUndefined();

    const row = historyRowFromRide({ id: 'ride-3', status: 'cancelled', total_fare: 4 });
    expect(row.fare).toBe('Price unavailable');
    expect(row.pickup).toBe('Pickup');
    expect(row.dropoff).toBe('Destination');
  });

  it('keeps Cash ride history rows honest and maps Cash cancellation payment copy', () => {
    const cancellation = receiptCancellationSummary({
      fee_cents: 500,
      currency: 'USD',
      reason_code: 'rider_changed_plan',
      reason_label: 'Rider changed plans',
      payment: {
        status: 'paid',
        payment_method_type: 'cash',
        amount_cents: 500,
        currency: 'USD',
      },
    }, undefined);
    const row = historyRowFromRide({
      id: 'ride-cash',
      status: 'cancelled',
      payment_method_type: 'cash',
      payment_status: 'paid',
      total_fare: 12.5,
      fare_currency: 'USD',
    } as ModelRide & { payment_method_type: string }, cancellation);
    expect(row.hasPaymentMethod).toBe(false);
    expect(row.cancellation?.payment?.statusLabel).toBe('Payment received');
    expect(row.cancellation?.payment).not.toHaveProperty('methodType');
  });
});
