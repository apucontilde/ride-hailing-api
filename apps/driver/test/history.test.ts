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
  historyPaymentActionTestID,
  historyPaymentStatusTestID,
  historyPaymentSupportingCopy,
  historyPaymentView,
  isCurrentHistoryRequest,
} from '../src/core/history';
import { COMPLETED_CASH_PENDING_COPY } from '../src/core/receipt';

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
        paymentStatus: 'unknown',
        paymentMethodType: 'unknown',
      },
    ]);
  });

  it('parses additive payment method/status/paid_at/version defensively', () => {
    const rides = historyFrom({
      rides: [
        { id: 'cash-pending', status: 'completed', payment_status: 'pending', payment_method_type: 'cash', version: 5 },
        { id: 'cash-paid', status: 'completed', payment_status: 'paid', payment_method_type: 'cash', payment_paid_at: '2026-12-30T10:00:00Z', version: 6 },
        { id: 'card-failed', status: 'completed', payment_status: 'failed', payment_method_type: 'card', payment_failure_reason: 'card_declined', version: 2 },
        { id: 'legacy', status: 'completed', payment_status: 'paid', payment_method_type: 'CASH' },
        { id: 'malformed', status: 'completed', payment_status: 'captured', payment_method_type: 7, version: -1, payment_paid_at: '' },
      ],
    });
    expect(rides[0]).toMatchObject({
      paymentStatus: 'pending',
      paymentMethodType: 'cash',
      version: 5,
    });
    expect(rides[1]).toMatchObject({
      paymentStatus: 'paid',
      paymentMethodType: 'cash',
      paymentPaidAt: '2026-12-30T10:00:00Z',
      version: 6,
    });
    expect(rides[2]).toMatchObject({
      paymentStatus: 'failed',
      paymentMethodType: 'card',
      paymentFailureReason: 'card_declined',
      version: 2,
    });
    expect(rides[3]).toMatchObject({
      paymentStatus: 'paid',
      paymentMethodType: 'unknown',
    });
    expect(rides[3]).not.toHaveProperty('version');
    expect(rides[4]).toMatchObject({
      paymentStatus: 'unknown',
      paymentMethodType: 'unknown',
    });
    expect(rides[4]).not.toHaveProperty('paymentPaidAt');
    expect(rides[4]).not.toHaveProperty('version');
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
        paymentStatus: 'unknown',
        paymentMethodType: 'unknown',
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
        { id: 'ride-1', status: 'completed', paymentStatus: 'unknown', paymentMethodType: 'unknown' },
        { id: 'ride-2', status: 'completed', paymentStatus: 'unknown', paymentMethodType: 'unknown' },
      ],
      [
        { id: 'ride-2', status: 'completed', paymentStatus: 'unknown', paymentMethodType: 'unknown' },
        { id: 'ride-3', status: 'cancelled', paymentStatus: 'unknown', paymentMethodType: 'unknown' },
        { id: 'ride-1', status: 'completed', paymentStatus: 'unknown', paymentMethodType: 'unknown' },
        { id: '', status: 'completed', paymentStatus: 'unknown', paymentMethodType: 'unknown' },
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

describe('driver history per-trip payment visibility', () => {
  const base = {
    status: 'completed',
    paymentStatus: 'unknown',
    paymentMethodType: 'unknown',
  } as const;

  it('shows Cash pending with action and Cash confirmed without action only when completed', () => {
    const pending = historyPaymentView({
      ...base,
      paymentStatus: 'pending',
      paymentMethodType: 'cash',
    });
    expect(pending).toEqual({
      methodLabel: 'Cash',
      statusLabel: 'Payment pending',
      text: 'Cash · Payment pending',
      showAction: true,
      readOnly: false,
      failed: false,
      supportingCopy: COMPLETED_CASH_PENDING_COPY,
    });
    expect(historyPaymentSupportingCopy({
      ...base,
      paymentStatus: 'pending',
      paymentMethodType: 'cash',
    })).toBe(COMPLETED_CASH_PENDING_COPY);

    const paid = historyPaymentView({
      ...base,
      paymentStatus: 'paid',
      paymentMethodType: 'cash',
    });
    expect(paid).toEqual({
      methodLabel: 'Cash',
      statusLabel: 'Payment received',
      text: 'Cash · Payment received',
      showAction: false,
      readOnly: true,
      failed: false,
    });
    expect(historyPaymentSupportingCopy({
      ...base,
      paymentStatus: 'paid',
      paymentMethodType: 'cash',
    })).toBeUndefined();

    for (const status of ['in_progress', 'accepted', 'cancelled', 'no_driver_available']) {
      expect(historyPaymentView({
        ...base,
        status,
        paymentStatus: 'pending',
        paymentMethodType: 'cash',
      })).toBeUndefined();
    }
  });

  it('renders card/wallet rows read-only with pending/paid/failed copy and failure code', () => {
    expect(historyPaymentView({
      ...base,
      paymentStatus: 'pending',
      paymentMethodType: 'card',
    })).toMatchObject({
      methodLabel: 'Saved payment method',
      statusLabel: 'Payment pending',
      text: 'Saved payment method · Payment pending',
      showAction: false,
      readOnly: true,
    });
    expect(historyPaymentView({
      ...base,
      paymentStatus: 'paid',
      paymentMethodType: 'wallet',
    })).toMatchObject({
      methodLabel: 'Saved payment method',
      statusLabel: 'Paid',
      text: 'Saved payment method · Paid',
      showAction: false,
      readOnly: true,
    });
    expect(historyPaymentView({
      ...base,
      paymentStatus: 'failed',
      paymentMethodType: 'card',
      paymentFailureReason: 'card_declined',
    })).toEqual({
      methodLabel: 'Saved payment method',
      statusLabel: 'Payment failed',
      text: 'Saved payment method · Payment failed',
      showAction: false,
      readOnly: true,
      failed: true,
      failure: 'Card declined',
    });
  });

  it('keeps legacy Paid status copy with no method row/action and hides unknown status', () => {
    const legacy = historyPaymentView({
      ...base,
      paymentStatus: 'paid',
      paymentMethodType: 'unknown',
    });
    expect(legacy).toEqual({
      statusLabel: 'Paid',
      text: 'Paid',
      showAction: false,
      readOnly: true,
      failed: false,
    });
    expect(legacy).not.toHaveProperty('methodLabel');
    expect(historyPaymentView({
      ...base,
      paymentStatus: 'unknown',
      paymentMethodType: 'cash',
    })).toBeUndefined();
    expect(historyPaymentView(undefined)).toBeUndefined();
    expect(historyPaymentActionTestID('ride-1')).toBe('driver-history-payment-received-ride-1');
    expect(historyPaymentStatusTestID('ride-1')).toBe('driver-history-payment-status-ride-1');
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
