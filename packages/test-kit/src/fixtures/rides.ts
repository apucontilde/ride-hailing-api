import type {
  HandlerErrorResponse,
  HandlerRatingListResponse,
  HandlerRideListResponse,
  HandlerRideReceiptResponse,
  HandlerRideWithStopsResponse,
  ModelRide,
  ModelRideStop,
} from '@ride-hailing/api-client';
import { COORDS, DRIVER_ID, FARE_CURRENCY, RATE_ID, REGION_ID, RIDE_ID, RIDER_ID, TIME } from './constants.js';

const money = {
  base_fare: 2.5,
  distance_fare: 3.71,
  time_fare: 0.9,
  surge_multiplier: 1,
  total_fare: 7.11,
  fare_currency: FARE_CURRENCY,
  fare_region_id: REGION_ID,
  fare_rate_id: RATE_ID,
  grade_uplift_pct: 0,
};

/** Ride JSON amounts are MAJOR currency units (not cents). */
export const pendingRide: ModelRide = {
  id: RIDE_ID,
  rider_id: RIDER_ID,
  status: 'pending',
  pickup_lat: COORDS.pickup.lat,
  pickup_lng: COORDS.pickup.lng,
  pickup_address: 'Fixture Pickup Ave',
  dropoff_lat: COORDS.dropoff.lat,
  dropoff_lng: COORDS.dropoff.lng,
  dropoff_address: 'Fixture Dropoff St',
  vehicle_type: 'sedan',
  version: 1,
  requested_at: TIME.createdAt,
  created_at: TIME.createdAt,
  updated_at: TIME.createdAt,
  ...money,
};

export const acceptedRide: ModelRide = { ...pendingRide, status: 'accepted', driver_id: DRIVER_ID, accepted_at: TIME.acceptedAt };
export const arrivedRide: ModelRide = { ...acceptedRide, status: 'driver_arrived', driver_arrived_at: TIME.arrivedAt };
export const inProgressRide: ModelRide = { ...arrivedRide, status: 'in_progress', started_at: TIME.startedAt };
export const completedRide: ModelRide = {
  ...inProgressRide,
  status: 'completed',
  completed_at: TIME.completedAt,
  actual_distance_m: 2094,
  actual_duration_s: 600,
};
export const noDriverRide: ModelRide = { ...pendingRide, status: 'no_driver_available' };

export const intermediateStop: ModelRideStop = {
  id: 'stop-fixture-1',
  ride_id: RIDE_ID,
  sequence: 1,
  kind: 'stop',
  lat: COORDS.stop.lat,
  lng: COORDS.stop.lng,
  address: 'Fixture Intermediate Stop',
  created_at: TIME.createdAt,
  updated_at: TIME.createdAt,
};

export const destinationStop: ModelRideStop = {
  id: 'stop-fixture-2',
  ride_id: RIDE_ID,
  sequence: 2,
  kind: 'destination',
  lat: COORDS.dropoff.lat,
  lng: COORDS.dropoff.lng,
  address: pendingRide.dropoff_address ?? '',
  created_at: TIME.createdAt,
  updated_at: TIME.createdAt,
};

export const stops = [intermediateStop, destinationStop];

export function rideWithStops(ride: ModelRide = pendingRide): HandlerRideWithStopsResponse {
  return { ride, stops };
}

export const rideListResponse: HandlerRideListResponse = {
  rides: [completedRide],
  stops: { [RIDE_ID]: stops },
  has_more: false,
};

export const ratingListResponse: HandlerRatingListResponse = {
  ratings: [],
  has_more: false,
};

/** Receipt money is INTEGER MINOR UNITS via `receipt.breakdown` (currency + exponent). */
export const receiptResponse: HandlerRideReceiptResponse = {
  receipt: {
    breakdown: {
      currency: FARE_CURRENCY,
      minor_unit_exponent: 2,
      base_fare_minor: 250,
      distance_fare_minor: 371,
      time_fare_minor: 90,
      subtotal_minor: 711,
      tax_minor: 71,
      tax_added_minor: 71,
      tax_included_minor: 0,
      fees_minor: 25,
      discount_minor: 0,
      total_minor: 807,
      tip_minor: 0,
      grand_total_minor: 807,
      lines: [
        {
          rule_id: 'rule-fixture-vat',
          code: 'vat',
          name: 'VAT',
          kind: 'tax',
          jurisdiction: 'CR',
          currency: FARE_CURRENCY,
          rate_type: 'percentage_bps',
          rate_bps: 1000,
          fixed_minor: 0,
          taxable_base: 'subtotal',
          inclusive: false,
          rounding_mode: 'half_up',
          amount_minor: 71,
        },
        {
          rule_id: 'rule-fixture-platform-fee',
          code: 'platform_fee',
          name: 'Platform fee',
          kind: 'fee',
          jurisdiction: 'CR',
          currency: FARE_CURRENCY,
          rate_type: 'fixed_minor',
          rate_bps: 0,
          fixed_minor: 25,
          taxable_base: 'subtotal',
          inclusive: false,
          rounding_mode: 'half_up',
          amount_minor: 25,
        },
      ],
    },
    payment: {
      payment_id: 'payment-fixture-1',
      status: 'paid',
      amount_cents: 807,
      captured_cents: 807,
      refunded_cents: 0,
      chargeback_cents: 0,
      adjustment_cents: 0,
      net_cents: 807,
      currency: FARE_CURRENCY,
    },
    surge_multiplier: money.surge_multiplier,
    region_id: REGION_ID,
    currency: FARE_CURRENCY,
    grade_uplift_pct: 0,
  },
};

export function errorEnvelope(code: string, message: string): HandlerErrorResponse {
  return { error: { code, message } };
}

export const routeOutageError = errorEnvelope('INTERNAL', 'failed to calculate route');
export const estimateOutageError = errorEnvelope('INTERNAL', 'failed to compute estimate');
export const validationError = errorEnvelope('VALIDATION_ERROR', 'pickup_lat is required');
export const unauthorizedError = errorEnvelope('UNAUTHORIZED', 'authentication required');
export const notFoundError = errorEnvelope('NOT_FOUND', 'ride not found');
