import { asRecord, optionalNumber, optionalString } from './model';

export interface HistoryRide {
  readonly id: string;
  readonly status: string;
  readonly pickupAddress?: string;
  readonly dropoffAddress?: string;
  readonly date?: string;
  /** Ride amounts are MAJOR currency units; never treat them as cents. */
  readonly fareMajor?: number;
  readonly currency?: string;
}

function rideDate(ride: Record<string, unknown>): string | undefined {
  return optionalString(ride.completed_at)
    ?? optionalString(ride.requested_at)
    ?? optionalString(ride.created_at)
    ?? optionalString(ride.updated_at);
}

function historyRideFrom(value: unknown): HistoryRide | undefined {
  const ride = asRecord(value);
  const id = optionalString(ride?.id);
  if (!ride || !id) return undefined;
  return {
    id,
    status: optionalString(ride.status) ?? 'unknown',
    pickupAddress: optionalString(ride.pickup_address),
    dropoffAddress: optionalString(ride.dropoff_address),
    date: rideDate(ride),
    fareMajor: optionalNumber(ride.total_fare),
    currency: optionalString(ride.fare_currency),
  };
}

/**
 * `GET /driver/rides/history` is generated as unknown because its route has no
 * swagger response model. Parse defensively; malformed rows are omitted rather
 * than synthesized.
 */
export function historyFrom(value: unknown): readonly HistoryRide[] {
  const root = asRecord(value);
  const rides = root?.rides;
  if (!Array.isArray(rides)) return [];
  return rides
    .map(historyRideFrom)
    .filter((ride): ride is HistoryRide => ride !== undefined);
}

export function formatHistoryDate(value: string | undefined): string {
  if (!value) return 'Not provided';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}
