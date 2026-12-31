import type {
  ErrorCode,
  HandlerErrorResponse,
  HandlerPaymentMethodSnapshotView,
  HandlerPaymentPublicView,
  HandlerRatingListResponse,
  HandlerRideListResponse,
  HandlerRideReceiptBreakdown,
  HandlerRideReceiptPayment,
  HandlerRideReceiptResponse,
  HandlerRideWithStopsResponse,
  ModelRide,
  ModelRideStop,
} from '@ride-hailing/api-client';
import { ADDRESSES, COORDS, DRIVER_ID, FARE_CURRENCY, RATE_ID, REGION_ID, RIDE_ID, RIDER_ID, SNAPPED_COORDS, TIME } from './constants.js';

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

const basePendingRide: ModelRide = {
  id: RIDE_ID,
  rider_id: RIDER_ID,
  status: 'pending',
  pickup_lat: COORDS.pickup.lat,
  pickup_lng: COORDS.pickup.lng,
  pickup_address: ADDRESSES.pickup,
  dropoff_lat: COORDS.dropoff.lat,
  dropoff_lng: COORDS.dropoff.lng,
  dropoff_address: ADDRESSES.dropoff,
  vehicle_type: 'sedan',
  version: 1,
  requested_at: TIME.createdAt,
  created_at: TIME.createdAt,
  updated_at: TIME.createdAt,
  // Every ride snapshots its explicit payment method (migration 051). Cash is
  // the fixture default: "pay the driver directly", no saved method id.
  payment_method_id: null,
  payment_method_type: 'cash',
  payment_status: 'pending',
  ...money,
};

/** Raw-pin ride without snapped fields (fallback/null-snap test shape). */
export const rawPendingRide: ModelRide = { ...basePendingRide };

/** Ride JSON amounts are MAJOR currency units (not cents). */
export const pendingRide: ModelRide = {
  ...basePendingRide,
  pickup_snapped_lat: SNAPPED_COORDS.pickup.lat,
  pickup_snapped_lng: SNAPPED_COORDS.pickup.lng,
  dropoff_snapped_lat: SNAPPED_COORDS.dropoff.lat,
  dropoff_snapped_lng: SNAPPED_COORDS.dropoff.lng,
};

export const acceptedRide: ModelRide = { ...pendingRide, status: 'accepted', driver_id: DRIVER_ID, accepted_at: TIME.acceptedAt };
export const arrivedRide: ModelRide = { ...acceptedRide, status: 'driver_arrived', driver_arrived_at: TIME.arrivedAt };
export const inProgressRide: ModelRide = { ...arrivedRide, status: 'in_progress', started_at: TIME.startedAt };
/** Completed Cash ride before driver receipt confirmation (`payment_status: 'pending'`). */
export const completedRide: ModelRide = {
  ...inProgressRide,
  status: 'completed',
  completed_at: TIME.completedAt,
  actual_distance_m: 2094,
  actual_duration_s: 600,
};
/** Completed Cash ride after the assigned driver confirmed receipt. */
export const cashConfirmedRide: ModelRide = {
  ...completedRide,
  payment_status: 'paid',
  payment_paid_at: TIME.completedAt,
};
export const noDriverRide: ModelRide = { ...pendingRide, status: 'no_driver_available' };

const baseIntermediateStop: ModelRideStop = {
  id: 'stop-fixture-1',
  ride_id: RIDE_ID,
  sequence: 1,
  kind: 'stop',
  lat: COORDS.stop.lat,
  lng: COORDS.stop.lng,
  address: ADDRESSES.stop,
  created_at: TIME.createdAt,
  updated_at: TIME.createdAt,
};

export const intermediateStop: ModelRideStop = {
  ...baseIntermediateStop,
  snapped_lat: SNAPPED_COORDS.stop.lat,
  snapped_lng: SNAPPED_COORDS.stop.lng,
};

const baseDestinationStop: ModelRideStop = {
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

/** Destination sentinel mirrors the ride's raw AND snapped dropoff coords. */
export const destinationStop: ModelRideStop = {
  ...baseDestinationStop,
  snapped_lat: SNAPPED_COORDS.dropoff.lat,
  snapped_lng: SNAPPED_COORDS.dropoff.lng,
};

export const stops: ModelRideStop[] = [intermediateStop, destinationStop];

/** Raw-pin stop rows without snapped fields (fallback/null-snap test shape). */
export const rawIntermediateStop: ModelRideStop = { ...baseIntermediateStop };
export const rawDestinationStop: ModelRideStop = { ...baseDestinationStop };
export const rawStops: ModelRideStop[] = [rawIntermediateStop, rawDestinationStop];

export function rideWithStops(
  ride: ModelRide = pendingRide,
  rideStops: ModelRideStop[] = stops,
): HandlerRideWithStopsResponse {
  return { ride, stops: rideStops };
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
const receiptBreakdown: HandlerRideReceiptBreakdown = {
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
};

const receiptMeta = {
  surge_multiplier: money.surge_multiplier,
  region_id: REGION_ID,
  currency: FARE_CURRENCY,
  grade_uplift_pct: 0,
};

const paidCardReceiptPayment: HandlerRideReceiptPayment = {
  payment_id: 'payment-fixture-1',
  status: 'paid',
  payment_method_type: 'card',
  amount_cents: 807,
  captured_cents: 807,
  refunded_cents: 0,
  chargeback_cents: 0,
  adjustment_cents: 0,
  net_cents: 807,
  currency: FARE_CURRENCY,
};

/** Completed card receipt with the additive `payment_method_type` snapshot. */
export const receiptResponse: HandlerRideReceiptResponse = {
  receipt: {
    breakdown: receiptBreakdown,
    payment: paidCardReceiptPayment,
    ...receiptMeta,
  },
};

/** Completed Cash receipt before driver confirmation: pending with no capture/net. */
export const cashPendingReceiptResponse: HandlerRideReceiptResponse = {
  receipt: {
    breakdown: receiptBreakdown,
    payment: {
      payment_id: 'payment-cash-fixture-1',
      status: 'pending',
      payment_method_type: 'cash',
      amount_cents: receiptBreakdown.total_minor,
      captured_cents: 0,
      refunded_cents: 0,
      chargeback_cents: 0,
      adjustment_cents: 0,
      net_cents: 0,
      currency: FARE_CURRENCY,
    },
    ...receiptMeta,
  },
};

/** Completed Cash receipt after driver confirmation: single capture entry. */
export const cashConfirmedReceiptResponse: HandlerRideReceiptResponse = {
  receipt: {
    breakdown: receiptBreakdown,
    payment: {
      payment_id: 'payment-cash-fixture-1',
      status: 'paid',
      payment_method_type: 'cash',
      amount_cents: receiptBreakdown.total_minor,
      captured_cents: receiptBreakdown.total_minor,
      refunded_cents: 0,
      chargeback_cents: 0,
      adjustment_cents: 0,
      net_cents: receiptBreakdown.total_minor,
      currency: FARE_CURRENCY,
    },
    ...receiptMeta,
  },
};

/** Public Cash payment method snapshot: `{ method_type: 'cash' }` only. */
export const cashPaymentMethodSnapshot: HandlerPaymentMethodSnapshotView = {
  method_type: 'cash',
};

/** Pending Cash ride-fare obligation as exposed by the payment-domain read API. */
export const cashPendingPayment: HandlerPaymentPublicView = {
  id: 'payment-cash-fixture-1',
  ride_id: RIDE_ID,
  kind: 'ride_fare',
  status: 'pending',
  method: cashPaymentMethodSnapshot,
  amount_cents: receiptBreakdown.total_minor,
  currency: FARE_CURRENCY,
  created_at: TIME.completedAt,
  updated_at: TIME.completedAt,
};

/** Confirmed Cash ride-fare obligation with its `paid_at` timestamp. */
export const cashConfirmedPayment: HandlerPaymentPublicView = {
  ...cashPendingPayment,
  status: 'paid',
  paid_at: TIME.completedAt,
};

export function errorEnvelope(code: ErrorCode, message: string): HandlerErrorResponse {
  return { error: { code, message } };
}

export const routeOutageError = errorEnvelope('INTERNAL', 'failed to calculate route');
export const estimateOutageError = errorEnvelope('INTERNAL', 'failed to compute estimate');
export const validationError = errorEnvelope('VALIDATION_ERROR', 'pickup_lat is required');
export const unauthorizedError = errorEnvelope('UNAUTHORIZED', 'authentication required');
export const notFoundError = errorEnvelope('NOT_FOUND', 'ride not found');
