import type { HandlerEstimate, HandlerEstimatesETAResponse, HandlerEstimatesPriceResponse } from '@ride-hailing/api-client';
import { FARE_CURRENCY, REGION_ID } from './constants.js';

// One base fare, one multiplier and one uplift per estimate. Per-leg amounts
// exclude the base/multiplier and are informational only; sums must reconcile.
const legs = [
  { distance_m: 1650, duration_s: 150, distance_fare: 2.47, time_fare: 0.6 },
  { distance_m: 820, duration_s: 75, distance_fare: 1.24, time_fare: 0.3 },
];

function estimateFor(vehicleType: string, total: number, isEstimate: boolean): HandlerEstimate {
  return {
    vehicle_type: vehicleType,
    base_fare: 2.5,
    distance_rate: 1.5,
    time_rate: 0.4,
    distance_fare: 3.71,
    time_fare: 0.9,
    surge_multiplier: 1,
    total,
    region_id: REGION_ID,
    currency: FARE_CURRENCY,
    demand_multiplier: 1,
    supply_multiplier: 1,
    grade_uplift_pct: 0,
    is_estimate: isEstimate,
    legs,
  };
}

/** Price amounts are MAJOR currency units; render with estimate.currency. */
export const priceResponse: HandlerEstimatesPriceResponse = {
  estimates: [estimateFor('sedan', 7.11, false), estimateFor('suv', 8.4, false), estimateFor('luxury', 11.2, false)],
};

export const estimatedRoutePriceResponse: HandlerEstimatesPriceResponse = {
  estimates: [estimateFor('sedan', 7.11, true), estimateFor('suv', 8.4, true), estimateFor('luxury', 11.2, true)],
};

export const etaResponse: HandlerEstimatesETAResponse = {
  eta_seconds: 120,
  distance_meters: 1800,
  is_estimate: false,
};

/** 300 is the API's "unknown ETA" sentinel — never render it as 5 minutes. */
export const unknownEtaResponse: HandlerEstimatesETAResponse = {
  eta_seconds: 300,
  distance_meters: 1800,
  is_estimate: false,
};
