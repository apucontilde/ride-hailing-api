// The spec exposes GET /ws but declares no message schemas. These types are
// transcribed from RIDER_API_GUIDE.md (## WebSocket) and are therefore NOT
// generated. They are intentionally additive-safe: check `type` before use.
export const WS_PATH = '/ws';

export interface PingMessage {
  type: 'ping';
}

export interface PongMessage {
  type: 'pong';
}

export interface RideOfferMessage {
  type: 'ride.offer';
  ride_id: string;
  /** Additive server-owned offer expiry (RFC3339 UTC) and total TTL seconds. */
  expires_at?: string;
  offer_timeout_seconds?: number;
  /** Coarse pre-accept area labels only; absent when no named place is within 1.5 km. */
  pickup_area_label?: string;
  dropoff_area_label?: string;
  /** Server-computed distances/ETAs; omitted when the route is unavailable. */
  pickup_distance_m?: number;
  pickup_eta_seconds?: number;
  trip_distance_m?: number;
  trip_eta_seconds?: number;
  /** Non-destination intermediate stop count (direct ride sends 0). */
  stops_count?: number;
  /** Server-computed estimated driver payout in integer minor units. */
  payout_amount_minor?: number;
  currency?: string;
  minor_unit_exponent?: number;
  [key: string]: unknown;
}

/**
 * `ride.updated` pickup/dropoff place payload. Raw request coordinates/address
 * stay authoritative for labels, while additive snapped fields (when present
 * and valid) are the road-projected map/route endpoints.
 */
export interface PlaceInfo {
  lat: number;
  lng: number;
  address?: string;
  /** Additive road-snapped coordinates; optional and nullable (missing/null = raw fallback). */
  snapped_lat?: number | null;
  snapped_lng?: number | null;
  [key: string]: unknown;
}

export interface RideUpdatedMessage {
  type: 'ride.updated';
  ride_id?: string;
  /** Additive authoritative rides.version; clients reject frames older than their local snapshot. */
  version?: number;
  status?: 'pending' | 'accepted' | 'driver_arrived' | 'in_progress' | 'completed' | 'cancelled' | 'no_driver_available';
  /** Additive on accept/create and destination-change events; raw + optional snapped pair. */
  pickup?: PlaceInfo;
  dropoff?: PlaceInfo;
  /** Additive on completion events; mirrors rides.payment_status. */
  payment_status?: 'pending' | 'paid' | 'failed';
  fare?: {
    total?: number;
    currency?: string;
    region_id?: string;
    grade_uplift_pct?: number;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

export interface RideStopProgressMessage {
  type: 'ride.stop_progress';
  ride_id: string;
  stop_id: string;
  sequence: number;
  status: 'passed';
  passed_at: string;
  [key: string]: unknown;
}

export interface DriverLocationMessage {
  type: 'driver.location';
  driver_id?: string;
  lat: number;
  lng: number;
  heading?: number;
  speed?: number;
  status?: string;
  updated_at?: string;
  /** Additive proximity fields, omitted while false / zero. */
  near_pickup?: boolean;
  distance_to_pickup_m?: number;
  [key: string]: unknown;
}

export type ServerMessage = PongMessage | RideOfferMessage | RideUpdatedMessage | RideStopProgressMessage | DriverLocationMessage;
/** The /ws hub reads ride commands from the same `{type, data}` envelope it emits. */
export type ClientMessage = PingMessage
  | { type: 'ride.accept'; data: { ride_id: string } }
  | { type: 'ride.decline'; data: { ride_id: string } };

export function isServerMessage(value: unknown): value is ServerMessage {
  if (!value || typeof value !== 'object') return false;
  const type = (value as { type?: unknown }).type;
  return type === 'pong' || type === 'ride.offer' || type === 'ride.updated'
    || type === 'ride.stop_progress' || type === 'driver.location';
}

/** 300 is the API's "unknown ETA" sentinel. Only finite, positive, 24-hour-bounded values are usable. */
export function hasKnownEta(etaSeconds: number | undefined): boolean {
  return typeof etaSeconds === 'number'
    && Number.isFinite(etaSeconds)
    && etaSeconds > 0
    && etaSeconds <= 24 * 60 * 60
    && etaSeconds !== 300;
}
