import { describe, expect, it, vi } from 'vitest';
import { ApiFailure } from '@poc/core';
import { retainOnNotModified, unwrapConditionalRead } from '../src/core/conditional';
import {
  applyHistoryPageState,
  historyFrom,
  type HistoryPage,
  type HistoryPageState,
} from '../src/core/history';
import { mergeHistoryPaymentStates } from '../src/core/paymentState';
import { loadDriverProfile, shouldApplyDriverProfile } from '../src/features/profile/profileFlow';

const loadedPages: HistoryPageState = {
  rides: [
    { id: 'ride-1', status: 'completed', paymentStatus: 'unknown', paymentMethodType: 'unknown' },
    { id: 'ride-2', status: 'completed', paymentStatus: 'unknown', paymentMethodType: 'unknown' },
  ],
  nextCursor: 'cursor-2',
  hasMore: true,
  loaded: true,
};

const firstPage: HistoryPage = {
  rides: [{ id: 'ride-1', status: 'completed', paymentStatus: 'unknown', paymentMethodType: 'unknown' }],
  nextCursor: 'cursor-2',
  hasMore: true,
};

describe('driver conditional profile retention', () => {
  it('unwraps the shared ConditionalResult shape and keeps plain legacy responses compatible', async () => {
    const conditional = await loadDriverProfile({
      getDriverMe: vi.fn().mockResolvedValue({
        data: { driver: { first_name: 'Ada', version: 3 } },
        notModified: true,
        status: 304,
      }),
      isCurrent: () => true,
    });
    expect(conditional).toEqual({
      kind: 'loaded',
      response: { driver: { first_name: 'Ada', version: 3 } },
      notModified: true,
    });

    const plain = await loadDriverProfile({
      getDriverMe: vi.fn().mockResolvedValue({ driver: { first_name: 'Grace', version: 4 } }),
      isCurrent: () => true,
    });
    expect(plain).toEqual({
      kind: 'loaded',
      response: { driver: { first_name: 'Grace', version: 4 } },
      notModified: false,
    });
  });

  it('applies a 304 only when the screen has no current profile yet', () => {
    expect(shouldApplyDriverProfile(true, true)).toBe(false);
    expect(shouldApplyDriverProfile(false, true)).toBe(true);
    expect(shouldApplyDriverProfile(true, false)).toBe(true);
    expect(shouldApplyDriverProfile(false, false)).toBe(true);
  });

  it('keeps profile errors retryable without inventing data', async () => {
    const outcome = await loadDriverProfile({
      getDriverMe: vi.fn().mockRejectedValue(new ApiFailure({
        status: 500,
        code: 'INTERNAL',
        message: 'profile unavailable',
        retryable: true,
      })),
      isCurrent: () => true,
    });
    expect(outcome).toEqual({ kind: 'error', message: 'profile unavailable' });
  });

  it('normalizes unknown values and keeps the current snapshot on a 304', () => {
    expect(unwrapConditionalRead({ driver: {} })).toEqual({ data: { driver: {} }, notModified: false });
    const current = { availableCents: 4500, currency: 'USD' };
    const incoming = { availableCents: 100, currency: 'EUR' };
    expect(retainOnNotModified(current, incoming, true)).toBe(current);
    expect(retainOnNotModified(current, incoming, false)).toBe(incoming);
    expect(retainOnNotModified(null, incoming, true)).toBe(incoming);
  });
});

describe('driver history pagination with 304 revalidation', () => {
  it('a 200 replace resets pagination to the returned page', () => {
    const next = applyHistoryPageState(loadedPages, {
      rides: [{ id: 'ride-3', status: 'completed', paymentStatus: 'unknown', paymentMethodType: 'unknown' }],
      nextCursor: undefined,
      hasMore: false,
    }, { append: false, notModified: false });
    expect(next).toEqual({
      rides: [{ id: 'ride-3', status: 'completed', paymentStatus: 'unknown', paymentMethodType: 'unknown' }],
      nextCursor: undefined,
      hasMore: false,
      loaded: true,
    });
  });

  it('a 304 refresh preserves every loaded page, cursor metadata, and loaded flag', () => {
    const next = applyHistoryPageState(loadedPages, firstPage, {
      append: false,
      notModified: true,
    });
    expect(next).toBe(loadedPages);
    expect(next.rides.map((ride) => ride.id)).toEqual(['ride-1', 'ride-2']);
    expect(next.nextCursor).toBe('cursor-2');
    expect(next.hasMore).toBe(true);
  });

  it('a 304 with no loaded state yet populates from the validated cached page', () => {
    const empty: HistoryPageState = { rides: [], nextCursor: undefined, hasMore: false, loaded: false };
    const next = applyHistoryPageState(empty, firstPage, { append: false, notModified: true });
    expect(next).toEqual({ ...firstPage, loaded: true });
  });

  it('a 304 load-more appends the cached page idempotently without dropping earlier rows', () => {
    const pageTwo: HistoryPage = {
      rides: [
        { id: 'ride-2', status: 'completed', paymentStatus: 'unknown', paymentMethodType: 'unknown' },
        { id: 'ride-3', status: 'completed', paymentStatus: 'unknown', paymentMethodType: 'unknown' },
      ],
      nextCursor: 'cursor-3',
      hasMore: true,
    };
    const next = applyHistoryPageState(loadedPages, pageTwo, { append: true, notModified: true });
    expect(next.rides.map((ride) => ride.id)).toEqual(['ride-1', 'ride-2', 'ride-3']);
    expect(next.nextCursor).toBe('cursor-3');
    expect(next.hasMore).toBe(true);
  });

  it('a stale pending history refresh never overwrites a confirmed paid row', () => {
    const currentRides = historyFrom({
      rides: [{
        id: 'ride-1',
        status: 'completed',
        payment_status: 'paid',
        payment_method_type: 'cash',
        payment_paid_at: '2026-12-30T10:00:00Z',
        version: 5,
      }],
    });
    const stalePending = historyFrom({
      rides: [{
        id: 'ride-1',
        status: 'completed',
        payment_status: 'pending',
        payment_method_type: 'cash',
        version: 4,
      }],
    });
    const merged = mergeHistoryPaymentStates(currentRides, stalePending);
    expect(merged[0]).toMatchObject({
      id: 'ride-1',
      paymentStatus: 'paid',
      paymentMethodType: 'cash',
      paymentPaidAt: '2026-12-30T10:00:00Z',
      version: 5,
    });
  });

  it('a changed 200 load-more appends server order without duplicates', () => {
    const pageTwo: HistoryPage = {
      rides: [
        { id: 'ride-2', status: 'completed', paymentStatus: 'unknown', paymentMethodType: 'unknown' },
        { id: 'ride-4', status: 'cancelled', paymentStatus: 'unknown', paymentMethodType: 'unknown' },
      ],
      nextCursor: undefined,
      hasMore: false,
    };
    const next = applyHistoryPageState(loadedPages, pageTwo, { append: true, notModified: false });
    expect(next.rides.map((ride) => ride.id)).toEqual(['ride-1', 'ride-2', 'ride-4']);
    expect(next.nextCursor).toBeUndefined();
    expect(next.hasMore).toBe(false);
  });
});
