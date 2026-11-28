import { asRecord, optionalNumber, optionalString, type LatLng, type OfferDetails } from './model';

const MILLISECONDS_PER_SECOND = 1000;

/**
 * The API owns offer expiry. Only API-provided expiry fields are consumed; an
 * absent expiry renders no number instead of a client-invented timer.
 */
export function expiryFrom(source: unknown, nowMs: number): { expiresAtMs: number; totalSeconds: number } | undefined {
  const record = asRecord(source);
  if (!record) return undefined;

  const expiresAtText = optionalString(record.expires_at);
  if (expiresAtText) {
    const parsed = Date.parse(expiresAtText);
    if (Number.isFinite(parsed)) {
      return { expiresAtMs: parsed, totalSeconds: Math.max(0, Math.ceil((parsed - nowMs) / MILLISECONDS_PER_SECOND)) };
    }
  }

  const direct = optionalNumber(record.expires_in_seconds)
    ?? optionalNumber(record.offer_timeout_seconds)
    ?? optionalNumber(record.countdown_seconds);
  if (direct === undefined || direct <= 0) return undefined;
  const expiresAtMs = nowMs + direct * MILLISECONDS_PER_SECOND;
  return { expiresAtMs, totalSeconds: Math.ceil(direct) };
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

function readLatLng(value: unknown): LatLng | undefined {
  const record = asRecord(value);
  const lat = optionalNumber(record?.lat);
  const lng = optionalNumber(record?.lng);
  return lat === undefined || lng === undefined ? undefined : { lat, lng };
}

/** Message fields are additive; the fetched ride is the authoritative fallback. */
export function offerFromMessage(message: unknown, nowMs: number): Partial<OfferDetails> & { rideId?: string } {
  const record = asRecord(message);
  if (!record) return {};
  const rideId = optionalString(record.ride_id);
  const pickup = readLatLng(record.pickup);
  const dropoff = readLatLng(record.dropoff);
  const fare = asRecord(record.fare);
  const estimate = asRecord(record.estimate);
  const expiry = expiryFrom(record, nowMs);

  return {
    rideId,
    pickup: pickup ? {
      lat: optionalNumber(pickup.lat) ?? 0,
      lng: optionalNumber(pickup.lng) ?? 0,
    } : undefined,
    dropoff: dropoff ? {
      lat: optionalNumber(dropoff.lat) ?? 0,
      lng: optionalNumber(dropoff.lng) ?? 0,
    } : undefined,
    pickupAddress: optionalString(record.pickup_address),
    dropoffAddress: optionalString(record.dropoff_address),
    estimateMajor: optionalNumber(fare?.total)
      ?? optionalNumber(estimate?.total)
      ?? optionalNumber(record.total_fare),
    currency: optionalString(fare?.currency)
      ?? optionalString(estimate?.currency)
      ?? optionalString(record.fare_currency),
    etaSeconds: optionalNumber(record.eta_seconds),
    expiresAtMs: expiry?.expiresAtMs,
    totalSeconds: expiry?.totalSeconds,
  };
}
