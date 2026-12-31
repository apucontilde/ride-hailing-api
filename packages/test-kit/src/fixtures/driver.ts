import type {
  ClientEarningsSummary,
  ClientWithdrawalResponse,
  HandlerDriverLocationResponse,
  HandlerDriverResponse,
  HandlerNearbyDriversResponse,
  ModelDriver,
} from '@ride-hailing/api-client';
import { COORDS, DRIVER_ID, FARE_CURRENCY, TIME } from './constants.js';

export const driver: ModelDriver = {
  // model.Driver has no `id` or `vehicle_type`, and rating_summary is a STRING
  // in Go (sql.NullString) — the generated Zod schema mirrors that exactly.
  user_id: 'user-fixture-1',
  first_name: 'Fixture',
  last_name: 'Driver',
  photo_url: '',
  status: 'online',
  onboarding_status: 'complete',
  rating_summary: '4.8',
  version: 1,
  created_at: TIME.createdAt,
  updated_at: TIME.createdAt,
};

export const driverResponse: HandlerDriverResponse = { driver };

export const driverLocation: HandlerDriverLocationResponse = {
  driver_id: DRIVER_ID,
  lat: COORDS.pickup.lat + 0.0002,
  lng: COORDS.pickup.lng + 0.0002,
  heading: 90,
  speed: 6,
  status: 'online',
  updated_at: TIME.acceptedAt,
};

export const nearbyDrivers: HandlerNearbyDriversResponse = {
  drivers: [{ ...driverLocation, distance_m: 25 }],
};

/**
 * Ledger money is INTEGER CENTS here (4500 = 45.00), unlike ride/estimate major
 * units. `available_cents`/`pending_cents` are platform-only; Cash ride credits
 * are reported separately with `cash_total_cents = pending + confirmed` and are
 * never part of the withdrawable balance.
 */
export const earningsSummary: ClientEarningsSummary = {
  earnings: {
    available_cents: 4500,
    pending_cents: 0,
    cash_pending_cents: 800,
    cash_confirmed_cents: 1200,
    cash_total_cents: 2000,
    withdrawn_cents: 3000,
    lifetime_cents: 10000,
    currency: FARE_CURRENCY,
    month_total_cents: 4500,
    month_trips: 3,
    completed_trips: 4,
    months: [{ month: '2026-11', total_cents: 4500, trips: 3 }],
  },
};

export const withdrawalResponse: ClientWithdrawalResponse = {
  withdrawal: {
    id: 'withdrawal-fixture-1',
    kind: 'withdrawal',
    amount_cents: -2000,
    status: 'pending',
    currency: FARE_CURRENCY,
    created_at: TIME.completedAt,
  },
  earnings: {
    ...earningsSummary.earnings,
    available_cents: 2500,
    withdrawn_cents: 5000,
  },
};
