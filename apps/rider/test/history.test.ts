import { describe, expect, it } from 'vitest';
import {
  formatHistoryDate,
  historyRideDate,
  historyRowFromRide,
  historyStatusLabel,
  parseHistoryRides,
} from '../src/features/history/history';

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
    expect(row.dropoff).toBe('Dropoff');
  });
});
