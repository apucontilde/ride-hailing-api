import type { ModelRide } from '@ride-hailing/api-client';
import { formatApiMoney } from '../ride/format';
import { riderStatusCopy } from '../ride/state';

export interface RideHistoryRowView {
  readonly id: string;
  readonly status: string;
  readonly date: string;
  readonly dateTime: string | undefined;
  readonly pickup: string;
  readonly dropoff: string;
  readonly fare: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function clean(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/** GET /rides/history returns `rides` as an untyped JSON array in the generated schema. */
export function parseHistoryRides(response: unknown): ModelRide[] {
  if (!isRecord(response)) return [];
  const rides = response.rides;
  if (!Array.isArray(rides)) return [];
  return rides.filter((ride): ride is ModelRide => isRecord(ride) && clean(ride.id).length > 0);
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

export function historyRowFromRide(ride: ModelRide): RideHistoryRowView {
  const dateTime = historyRideDate(ride);
  const pickup = clean(ride.pickup_address) || 'Pickup';
  const dropoff = clean(ride.dropoff_address) || 'Dropoff';
  const currency = typeof ride.fare_currency === 'string' ? ride.fare_currency : undefined;
  return {
    id: clean(ride.id),
    status: historyStatusLabel(ride.status),
    date: formatHistoryDate(dateTime),
    dateTime,
    pickup,
    dropoff,
    fare: formatApiMoney(ride.total_fare, currency),
  };
}
