import { describe, expect, it, vi } from 'vitest';
import { driverApi } from '../src/api/client';
import {
  appendHistoryRides,
  beginHistoryLoadMore,
  beginHistoryReset,
  cancelHistoryRequests,
  canLoadMoreHistory,
  createHistoryRequestState,
  endHistoryLoadMore,
  formatHistoryDate,
  historyFrom,
  historyPageFrom,
  historyPaginationView,
  isCurrentHistoryRequest,
} from '../src/core/history';

describe('driver trip history parsing', () => {
  it('parses ride history rows with addresses, status, date and fare', () => {
    const rides = historyFrom({
      rides: [
        {
          id: 'ride-1',
          status: 'completed',
          pickup_address: '1 E2E Way',
          dropoff_address: 'E2E Destination Plaza',
          completed_at: '2026-12-20T12:30:00.000Z',
          total_fare: 18.4,
          fare_currency: 'USD',
        },
      ],
      stops: {},
      has_more: false,
    });
    expect(rides).toEqual([
      {
        id: 'ride-1',
        status: 'completed',
        pickupAddress: '1 E2E Way',
        dropoffAddress: 'E2E Destination Plaza',
        date: '2026-12-20T12:30:00.000Z',
        fareMajor: 18.4,
        currency: 'USD',
      },
    ]);
  });

  it('returns an empty list for missing or malformed payloads without inventing rows', () => {
    expect(historyFrom(undefined)).toEqual([]);
    expect(historyFrom({})).toEqual([]);
    expect(historyFrom({ rides: 'nope' })).toEqual([]);
    expect(historyFrom({ rides: [{ status: 'completed' }, { id: 'r2', status: 'cancelled' }] })).toEqual([
      {
        id: 'r2',
        status: 'cancelled',
        pickupAddress: undefined,
        dropoffAddress: undefined,
        date: undefined,
        fareMajor: undefined,
        currency: undefined,
      },
    ]);
  });

  it('falls back to requested/created timestamps and formats invalid dates honestly', () => {
    expect(historyFrom({
      rides: [{ id: 'r1', requested_at: '2026-12-19T08:00:00.000Z' }],
    })[0]?.date).toBe('2026-12-19T08:00:00.000Z');
    expect(formatHistoryDate(undefined)).toBe('Not provided');
    expect(formatHistoryDate('not-a-date')).toBe('not-a-date');
    expect(formatHistoryDate('2026-12-20T12:30:00.000Z').length).toBeGreaterThan(0);
  });

  it('parses cursor metadata verbatim and fails safe on malformed metadata', () => {
    const next = historyPageFrom({
      rides: [{ id: 'ride-1', status: 'completed' }],
      stops: {},
      next_cursor: 'opaque+server=cursor',
      has_more: true,
    });
    expect(next.rides.map((ride) => ride.id)).toEqual(['ride-1']);
    expect(next.nextCursor).toBe('opaque+server=cursor');
    expect(next.hasMore).toBe(true);

    const final = historyPageFrom({ rides: [{ id: 'ride-2' }], has_more: false });
    expect(final.nextCursor).toBeUndefined();
    expect(final.hasMore).toBe(false);

    const missingCursor = historyPageFrom({ rides: [], has_more: true });
    expect(missingCursor.nextCursor).toBeUndefined();
    expect(missingCursor.hasMore).toBe(false);
    expect(canLoadMoreHistory(missingCursor.hasMore, missingCursor.nextCursor)).toBe(false);

    const malformed = historyPageFrom({
      rides: [{ id: 'ride-3' }],
      next_cursor: 42,
      has_more: 'yes',
    });
    expect(malformed.nextCursor).toBeUndefined();
    expect(malformed.hasMore).toBe(false);

    const blankCursor = historyPageFrom({ rides: [], next_cursor: '   ', has_more: true });
    expect(blankCursor.nextCursor).toBeUndefined();
    expect(blankCursor.hasMore).toBe(false);
  });

  it('appends pages in server order and dedupes by ride id without losing selection', () => {
    const merged = appendHistoryRides(
      [
        { id: 'ride-1', status: 'completed' },
        { id: 'ride-2', status: 'completed' },
      ],
      [
        { id: 'ride-2', status: 'completed' },
        { id: 'ride-3', status: 'cancelled' },
        { id: 'ride-1', status: 'completed' },
        { id: '', status: 'completed' },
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
});

describe('driver history API forwarding', () => {
  it('forwards only cursor/limit query fields to the generated operation', async () => {
    const fetchFn = vi.fn(async () => new Response(
      JSON.stringify({ rides: [], stops: {}, has_more: false }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    ));
    vi.stubGlobal('fetch', fetchFn);
    try {
      await driverApi.getDriverHistory({ cursor: 'opaque', limit: 10 });
      const url = String((fetchFn.mock.calls[0] as unknown as [URL])[0]);
      const parsed = new URL(url);
      expect(parsed.pathname).toBe('/api/v1/driver/rides/history');
      expect(parsed.searchParams.get('cursor')).toBe('opaque');
      expect(parsed.searchParams.get('limit')).toBe('10');
      expect(parsed.searchParams.has('page')).toBe(false);
      expect(parsed.searchParams.has('per_page')).toBe(false);

      await driverApi.getDriverHistory();
      const bareUrl = new URL(String((fetchFn.mock.calls[1] as unknown as [URL])[0]));
      expect([...bareUrl.searchParams.keys()]).toEqual([]);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
