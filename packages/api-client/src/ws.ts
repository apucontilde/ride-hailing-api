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
  [key: string]: unknown;
}

export interface RideUpdatedMessage {
  type: 'ride.updated';
  ride_id?: string;
  status?: 'pending' | 'accepted' | 'driver_arrived' | 'in_progress' | 'completed' | 'cancelled' | 'no_driver_available';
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

export type ServerMessage = PongMessage | RideOfferMessage | RideUpdatedMessage | DriverLocationMessage;
/** The /ws hub reads ride commands from the same `{type, data}` envelope it emits. */
export type ClientMessage = PingMessage
  | { type: 'ride.accept'; data: { ride_id: string } }
  | { type: 'ride.decline'; data: { ride_id: string } };

export function isServerMessage(value: unknown): value is ServerMessage {
  if (!value || typeof value !== 'object') return false;
  const type = (value as { type?: unknown }).type;
  return type === 'pong' || type === 'ride.offer' || type === 'ride.updated' || type === 'driver.location';
}

/** 300 is the API's "unknown ETA" sentinel. Only finite, positive, 24-hour-bounded values are usable. */
export function hasKnownEta(etaSeconds: number | undefined): boolean {
  return typeof etaSeconds === 'number'
    && Number.isFinite(etaSeconds)
    && etaSeconds > 0
    && etaSeconds <= 24 * 60 * 60
    && etaSeconds !== 300;
}
