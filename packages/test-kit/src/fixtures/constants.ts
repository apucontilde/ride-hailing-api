export const API_ORIGIN = 'http://localhost:8080';
export const API_PREFIX = '/api/v1';

export const ACCESS_TOKEN = 'fixture-access-token';
export const REFRESH_TOKEN = 'fixture-refresh-token';
export const USER_ID = 'user-fixture-1';
export const RIDER_ID = 'rider-fixture-1';
export const DRIVER_ID = 'driver-fixture-1';
export const RIDE_ID = 'ride-fixture-1';
export const RATE_ID = 'rate-fixture-1';
export const REGION_ID = 'cr-sj';
export const FARE_CURRENCY = 'USD';

/** Raw request/ride coordinates (rider-entered/GPS pins). */
export const COORDS = {
  pickup: { lat: -23.5505, lng: -46.6333 },
  stop: { lat: -23.5555, lng: -46.6444 },
  dropoff: { lat: -23.561, lng: -46.656 },
} as const;

/**
 * Deterministic server-snapped road projections for the fixture pins above.
 * Distinct from `COORDS` so tests can prove snapped-as-display vs raw-as-input.
 */
export const SNAPPED_COORDS = {
  pickup: { lat: -23.5508, lng: -46.633 },
  stop: { lat: -23.5558, lng: -46.6442 },
  dropoff: { lat: -23.5608, lng: -46.6556 },
} as const;

export const ADDRESSES = {
  pickup: 'Fixture Pickup Ave',
  stop: 'Fixture Intermediate Stop',
  dropoff: 'Fixture Dropoff St',
} as const;

export const TIME = {
  createdAt: '2026-11-28T12:00:00Z',
  acceptedAt: '2026-11-28T12:01:00Z',
  arrivedAt: '2026-11-28T12:03:00Z',
  startedAt: '2026-11-28T12:04:00Z',
  completedAt: '2026-11-28T12:14:00Z',
} as const;
