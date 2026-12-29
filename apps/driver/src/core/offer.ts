import { formatMinor, hasKnownEta } from '@ride-hailing/api-client';
import { asRecord, optionalString, type OfferDetails } from './model';

const MILLISECONDS_PER_SECOND = 1000;
const MAX_MINUTES_DIVISOR = 60;
const DEFAULT_PAYOUT_LABEL = 'Estimated earnings';

function optionalTrimmedString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function optionalNonNegativeInteger(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

function optionalPositiveInteger(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

/**
 * The API owns offer expiry. The locked snapshot contract sends an absolute
 * `expires_at` deadline plus the total `offer_timeout_seconds` for the progress
 * bar. An absent/malformed absolute deadline hides the expiry row; no timer is
 * ever invented on the client.
 */
export function expiryFrom(source: unknown, nowMs: number): { expiresAtMs: number; totalSeconds: number } | undefined {
  const record = asRecord(source);
  if (!record) return undefined;

  const expiresAtText = optionalString(record.expires_at);
  if (!expiresAtText) return undefined;
  const expiresAtMs = Date.parse(expiresAtText);
  if (!Number.isFinite(expiresAtMs)) return undefined;

  const remainingSeconds = Math.max(0, Math.ceil((expiresAtMs - nowMs) / MILLISECONDS_PER_SECOND));
  const timeoutSeconds = optionalPositiveInteger(record.offer_timeout_seconds);
  return {
    expiresAtMs,
    totalSeconds: timeoutSeconds ?? Math.max(1, remainingSeconds),
  };
}

/** Pure so the countdown can be tested without timers. Never negative. */
export function secondsRemaining(expiresAtMs: number, nowMs: number): number {
  return Math.max(0, Math.ceil((expiresAtMs - nowMs) / MILLISECONDS_PER_SECOND));
}

export function formatCountdown(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  const minutes = Math.floor(whole / 60);
  const rest = whole % 60;
  return `${String(minutes).padStart(2, '0')}:${String(rest).padStart(2, '0')}`;
}

/** Coarse area labels only; never a street address. */
export function formatAreaLabel(label: string | undefined): string | undefined {
  const trimmed = optionalTrimmedString(label);
  if (!trimmed) return undefined;
  return /area$/i.test(trimmed) ? trimmed : `${trimmed} area`;
}

/** Distance in kilometres to one decimal place; undefined when absent/invalid. */
export function formatDistanceKm(meters: number | undefined): string | undefined {
  if (typeof meters !== 'number' || !Number.isFinite(meters) || meters < 0) return undefined;
  return `${(meters / 1000).toFixed(1)} km`;
}

export function pickupDistanceLabel(meters: number | undefined): string | undefined {
  const distance = formatDistanceKm(meters);
  return distance === undefined ? undefined : `${distance} away`;
}

/**
 * ETA in whole minutes for a known server value. The legacy unknown sentinel
 * (and missing/non-positive values) yields undefined so the row is hidden.
 */
export function formatEtaMinutes(seconds: number | undefined): string | undefined {
  if (typeof seconds !== 'number' || !hasKnownEta(seconds)) return undefined;
  return `${String(Math.max(1, Math.ceil(seconds / MAX_MINUTES_DIVISOR)))} min`;
}

/** Intermediate-stop chip copy; zero/absent stops hide the chip. */
export function formatStopsLabel(count: number | undefined): string | undefined {
  if (typeof count !== 'number' || !Number.isSafeInteger(count) || count <= 0) return undefined;
  return `${String(count)} ${count === 1 ? 'stop' : 'stops'}`;
}

/**
 * Formats the server-computed estimated driver earnings from integer minor
 * units. This is pure currency formatting only — commission is never computed
 * on the client, and incomplete payout data hides the row instead of guessing.
 */
export function formatOfferPayout(
  amountMinor: number | undefined,
  currency: string | undefined,
  minorUnitExponent: number | undefined,
  locale?: string,
): string | undefined {
  if (
    typeof amountMinor !== 'number'
    || !Number.isSafeInteger(amountMinor)
    || amountMinor < 0
    || typeof currency !== 'string'
    || currency.trim().length === 0
    || typeof minorUnitExponent !== 'number'
    || !Number.isInteger(minorUnitExponent)
    || minorUnitExponent < 0
  ) {
    return undefined;
  }
  return formatMinor(amountMinor, currency, minorUnitExponent, locale);
}

export { DEFAULT_PAYOUT_LABEL };

/** Message fields are additive and privacy-safe; no REST fallback feeds the card. */
export function offerFromMessage(message: unknown, nowMs: number): Partial<OfferDetails> & { rideId?: string } {
  const record = asRecord(message);
  if (!record) return {};
  const nested = asRecord(record.data);
  const source = nested ? { ...record, ...nested } : record;
  const rideId = optionalString(source.ride_id);
  const expiry = expiryFrom(source, nowMs);
  const payoutAmountMinor = optionalNonNegativeInteger(source.payout_amount_minor);
  const currency = optionalTrimmedString(source.currency);
  const minorUnitExponent = optionalNonNegativeInteger(source.minor_unit_exponent);
  const payoutAvailable = payoutAmountMinor !== undefined
    && currency !== undefined
    && minorUnitExponent !== undefined;

  return {
    rideId,
    pickupAreaLabel: optionalTrimmedString(source.pickup_area_label),
    dropoffAreaLabel: optionalTrimmedString(source.dropoff_area_label),
    pickupDistanceM: optionalNonNegativeInteger(source.pickup_distance_m),
    pickupEtaSeconds: optionalNonNegativeInteger(source.pickup_eta_seconds),
    tripDistanceM: optionalNonNegativeInteger(source.trip_distance_m),
    tripEtaSeconds: optionalNonNegativeInteger(source.trip_eta_seconds),
    stopsCount: optionalNonNegativeInteger(source.stops_count),
    payoutAmountMinor: payoutAvailable ? payoutAmountMinor : undefined,
    currency: payoutAvailable ? currency : undefined,
    minorUnitExponent: payoutAvailable ? minorUnitExponent : undefined,
    expiresAtMs: expiry?.expiresAtMs,
    totalSeconds: expiry?.totalSeconds,
  };
}
