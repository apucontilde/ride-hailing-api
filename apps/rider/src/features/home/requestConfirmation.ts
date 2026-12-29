import type { HandlerEstimate } from '@ride-hailing/api-client';
import type { RouteRenderState } from '@poc/mapkit';
import type { ApiPoint } from '../../services/api';
import {
  paymentMethodDetail,
  paymentMethodLabel,
  resolveSelectedPaymentMethodId,
} from '../payments/payments';
import type { RiderPaymentMethodView } from '../payments/payments';
import { estimateBreakdownRows } from '../ride/estimateBreakdown';
import type { EstimateBreakdownRow } from '../ride/estimateBreakdown';
import { formatApiMoney, tierIdFor, tierLabelFor } from '../ride/format';
import {
  formatDistanceMeters,
  formatDurationSeconds,
  routeSummaryText,
} from '../ride/routeSummary';

export const REQUEST_CONFIRMATION_TIER_CAVEAT =
  'Price tier only — dispatch does not guarantee this vehicle class.';

export interface RequestConfirmationInput {
  readonly pickup: ApiPoint | null;
  readonly dropoff: ApiPoint | null;
  readonly stops: readonly ApiPoint[];
  readonly selectedTier: string | undefined;
  readonly estimates: readonly HandlerEstimate[];
  readonly currency: string | undefined;
  readonly routeState: RouteRenderState;
  readonly totalDistanceM: number | undefined;
  readonly totalDurationS: number | undefined;
  readonly paymentMethods: readonly RiderPaymentMethodView[];
  readonly selectedPaymentMethodId: string | undefined;
  readonly loading?: boolean;
  readonly quoteError?: string | undefined;
  readonly requestBusy?: boolean;
  readonly rideActive?: boolean;
}

export interface RequestConfirmationStopRow {
  readonly label: string;
  readonly detail?: string;
}

export interface RequestConfirmationSnapshot {
  readonly pickup: ApiPoint;
  readonly dropoff: ApiPoint;
  readonly stops: readonly ApiPoint[];
  readonly tierId: string;
  readonly tierLabel: string;
  readonly estimate: HandlerEstimate;
  readonly currency: string | undefined;
  readonly totalText: string;
  readonly breakdown: readonly EstimateBreakdownRow[];
  readonly paymentMethodId: string | undefined;
  readonly paymentLabel: string;
  readonly paymentDetail: string | undefined;
  readonly routeSummary: string | undefined;
  readonly pickupLabel: string;
  readonly dropoffLabel: string;
  readonly stopRows: readonly RequestConfirmationStopRow[];
  readonly fingerprint: string;
}

export interface RequestConfirmationCreateInput {
  readonly pickup: ApiPoint;
  readonly dropoff: ApiPoint;
  readonly stops: readonly ApiPoint[];
  readonly vehicleType: string | undefined;
  readonly paymentMethodId: string | undefined;
}

interface SelectedEstimate {
  readonly index: number;
  readonly estimate: HandlerEstimate;
  readonly tierId: string;
}

function selectedEstimate(input: RequestConfirmationInput): SelectedEstimate | undefined {
  if (input.selectedTier === undefined) return undefined;
  const index = input.estimates.findIndex(
    (estimate, estimateIndex) => tierIdFor(estimate.vehicle_type, estimateIndex) === input.selectedTier,
  );
  if (index < 0) return undefined;
  const estimate = input.estimates[index];
  if (estimate === undefined) return undefined;
  return { index, estimate, tierId: input.selectedTier };
}

function trimmedLabel(label: string | undefined): string | undefined {
  if (typeof label !== 'string') return undefined;
  const trimmed = label.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function copyPoint(point: ApiPoint): ApiPoint {
  const label = trimmedLabel(point.label);
  return {
    lat: point.lat,
    lng: point.lng,
    ...(label !== undefined ? { label } : {}),
  };
}

function stopRows(stops: readonly ApiPoint[]): RequestConfirmationStopRow[] {
  return stops.map((stop, index) => {
    const detail = trimmedLabel(stop.label);
    return detail !== undefined
      ? { label: `Stop ${index + 1}`, detail }
      : { label: `Stop ${index + 1}` };
  });
}

function knownRouteSummary(input: RequestConfirmationInput): string | undefined {
  if (input.routeState.status === 'error') return undefined;
  const distance = formatDistanceMeters(input.totalDistanceM);
  const duration = formatDurationSeconds(input.totalDurationS);
  if (distance === undefined && duration === undefined) return undefined;
  return routeSummaryText(input.totalDistanceM, input.totalDurationS);
}

function pointFingerprint(point: ApiPoint | null): readonly [number, number, string] | null {
  if (point === null) return null;
  return [point.lat, point.lng, trimmedLabel(point.label) ?? ''];
}

function estimateFingerprint(
  selected: SelectedEstimate,
  fallbackCurrency: string | undefined,
): readonly unknown[] {
  const estimate = selected.estimate;
  return [
    estimate.vehicle_type ?? null,
    estimate.total ?? null,
    estimate.base_fare ?? null,
    estimate.distance_fare ?? null,
    estimate.time_fare ?? null,
    estimate.surge_multiplier ?? null,
    estimate.demand_multiplier ?? null,
    estimate.supply_multiplier ?? null,
    estimate.grade_uplift_pct ?? null,
    estimate.currency ?? null,
    estimate.currency ?? fallbackCurrency ?? null,
    tierLabelFor(estimate.vehicle_type, selected.index),
  ];
}

/**
 * Stable identity of everything the confirmation sheet displays and submits.
 * Object identity never matters; a value change (stops/endpoints/tier/payment/
 * quote/route summary) changes this key and marks an open snapshot stale.
 */
export function requestConfirmationContextKey(
  input: RequestConfirmationInput,
): string | undefined {
  const pickup = input.pickup;
  const dropoff = input.dropoff;
  if (pickup === null || dropoff === null) return undefined;
  const selected = selectedEstimate(input);
  if (selected === undefined) return undefined;
  const paymentMethodId = resolveSelectedPaymentMethodId(
    input.paymentMethods,
    input.selectedPaymentMethodId,
  );
  const method = paymentMethodId === undefined
    ? undefined
    : input.paymentMethods.find((candidate) => candidate.id === paymentMethodId);
  return JSON.stringify({
    pickup: pointFingerprint(pickup),
    dropoff: pointFingerprint(dropoff),
    stops: input.stops.map((stop) => pointFingerprint(stop)),
    tierId: selected.tierId,
    estimate: estimateFingerprint(selected, input.currency),
    payment: method === undefined
      ? null
      : {
          id: method.id,
          label: paymentMethodLabel(method),
          detail: paymentMethodDetail(method) ?? null,
        },
    routeSummary: knownRouteSummary(input) ?? null,
    loading: input.loading === true,
    quoteError: input.quoteError ?? null,
  });
}

export function canOpenRequestConfirmation(input: RequestConfirmationInput): boolean {
  if (input.loading === true) return false;
  if (input.requestBusy === true || input.rideActive === true) return false;
  if (input.quoteError !== undefined) return false;
  if (input.pickup === null || input.dropoff === null) return false;
  if (input.estimates.length === 0) return false;
  return selectedEstimate(input) !== undefined;
}

/** Builds the immutable confirmation snapshot; returns undefined while closed. */
export function buildRequestConfirmationSnapshot(
  input: RequestConfirmationInput,
): RequestConfirmationSnapshot | undefined {
  if (!canOpenRequestConfirmation(input)) return undefined;
  const pickup = input.pickup;
  const dropoff = input.dropoff;
  if (pickup === null || dropoff === null) return undefined;
  const selected = selectedEstimate(input);
  if (selected === undefined) return undefined;
  const fingerprint = requestConfirmationContextKey(input);
  if (fingerprint === undefined) return undefined;

  const estimate = { ...selected.estimate };
  const currency = estimate.currency ?? input.currency;
  const paymentMethodId = resolveSelectedPaymentMethodId(
    input.paymentMethods,
    input.selectedPaymentMethodId,
  );
  const method = paymentMethodId === undefined
    ? undefined
    : input.paymentMethods.find((candidate) => candidate.id === paymentMethodId);
  const stops = input.stops.map(copyPoint);

  return {
    pickup: copyPoint(pickup),
    dropoff: copyPoint(dropoff),
    stops,
    tierId: selected.tierId,
    tierLabel: tierLabelFor(estimate.vehicle_type, selected.index),
    estimate,
    currency: input.currency,
    totalText: formatApiMoney(estimate.total, currency),
    breakdown: estimateBreakdownRows(estimate, input.currency),
    paymentMethodId,
    paymentLabel: method === undefined ? 'No payment method' : paymentMethodLabel(method),
    paymentDetail: method === undefined ? undefined : paymentMethodDetail(method),
    routeSummary: knownRouteSummary(input),
    pickupLabel: trimmedLabel(pickup.label) ?? 'Current location',
    dropoffLabel: trimmedLabel(dropoff.label) ?? 'Dropoff',
    stopRows: stopRows(stops),
    fingerprint,
  };
}

export function isRequestConfirmationStale(
  snapshot: RequestConfirmationSnapshot,
  input: RequestConfirmationInput,
): boolean {
  return requestConfirmationContextKey(input) !== snapshot.fingerprint;
}

export function canSubmitRequestConfirmation(input: {
  readonly snapshot: RequestConfirmationSnapshot | undefined;
  readonly open: boolean;
  readonly stale: boolean;
  readonly busy: boolean;
}): boolean {
  if (!input.open || input.snapshot === undefined) return false;
  if (input.stale || input.busy) return false;
  return true;
}

/** The exact create payload captured by the snapshot (never live draft state). */
export function requestConfirmationCreateInput(
  snapshot: RequestConfirmationSnapshot,
): RequestConfirmationCreateInput {
  return {
    pickup: snapshot.pickup,
    dropoff: snapshot.dropoff,
    stops: snapshot.stops,
    vehicleType: snapshot.estimate.vehicle_type,
    paymentMethodId: snapshot.paymentMethodId,
  };
}
