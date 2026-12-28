import { describe, expect, it } from 'vitest';
import { formatHistoryDate, historyFrom } from '../src/core/history';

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
      total: 1,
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
});
