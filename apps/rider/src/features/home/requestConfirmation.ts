import type { HandlerEstimate } from '@ride-hailing/api-client';
import type { RouteRenderState } from '@poc/mapkit';
import type { ApiPoint } from '../../services/api';
import {
  resolveRequestPayment,
  type RequestPaymentSelection,
  type RequestPaymentSubmitPayload,
  type ResolvedRequestPayment,
  type RiderPaymentMethodView,
} from '../payments/payments';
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
  readonly paymentSelection?: RequestPaymentSelection;
  readonly paymentMethodsLoading?: boolean;
  readonly paymentMethodsError?: string | undefined;
  readonly loading?: boolean;
  readonly quoteError?: string | undefined;
  readonly requestBusy?: boolean;
  readonly rideActive?: boolean;
  readonly itineraryEditorOpen?: boolean;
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
  readonly paymentKind: ResolvedRequestPayment['kind'];
  readonly paymentMethodId: string | undefined;
  readonly paymentLabel: string;
  readonly paymentDetail: string | undefined;
  readonly paymentSubmit: RequestPaymentSubmitPayload;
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
  readonly paymentMethodType?: 'cash';
  readonly paymentMethodId?: string;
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

function inputPaymentSelection(input: RequestConfirmationInput): RequestPaymentSelection {
  return input.paymentSelection ?? { kind: 'auto' };
}

function resolvedInputPayment(
  input: RequestConfirmationInput,
): ResolvedRequestPayment | undefined {
  return resolveRequestPayment(input.paymentSelection, input.paymentMethods, {
    loading: input.paymentMethodsLoading === true,
    error: input.paymentMethodsError,
  });
}

function paymentFingerprint(resolved: ResolvedRequestPayment | undefined): unknown {
  if (resolved === undefined) return null;
  return {
    kind: resolved.kind,
    id: resolved.kind === 'method' ? resolved.id : null,
    label: resolved.label,
    detail: resolved.detail ?? null,
    isDefault: resolved.isDefault,
    submit: resolved.submit,
  };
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
  const selection = inputPaymentSelection(input);
  const resolvedPayment = resolvedInputPayment(input);
  return JSON.stringify({
    pickup: pointFingerprint(pickup),
    dropoff: pointFingerprint(dropoff),
    stops: input.stops.map((stop) => pointFingerprint(stop)),
    tierId: selected.tierId,
    estimate: estimateFingerprint(selected, input.currency),
    paymentSelection: selection.kind === 'method'
      ? { kind: 'method', id: selection.id }
      : { kind: selection.kind },
    payment: paymentFingerprint(resolvedPayment),
    paymentMethodsLoading: input.paymentMethodsLoading === true,
    paymentMethodsError: input.paymentMethodsError ?? null,
    routeSummary: knownRouteSummary(input) ?? null,
    loading: input.loading === true,
    quoteError: input.quoteError ?? null,
  });
}

export function canOpenRequestConfirmation(input: RequestConfirmationInput): boolean {
  if (input.itineraryEditorOpen === true) return false;
  if (input.loading === true) return false;
  if (input.requestBusy === true || input.rideActive === true) return false;
  if (input.quoteError !== undefined) return false;
  if (input.paymentMethodsLoading === true) return false;
  if (
    typeof input.paymentMethodsError === 'string'
    && input.paymentMethodsError.trim().length > 0
  ) {
    return false;
  }
  if (resolvedInputPayment(input) === undefined) return false;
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
  const resolvedPayment = resolvedInputPayment(input);
  if (resolvedPayment === undefined) return undefined;
  const paymentMethodId = resolvedPayment.kind === 'method' ? resolvedPayment.id : undefined;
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
    paymentKind: resolvedPayment.kind,
    paymentMethodId,
    paymentLabel: resolvedPayment.label,
    paymentDetail: resolvedPayment.detail,
    paymentSubmit: resolvedPayment.submit,
    routeSummary: knownRouteSummary(input),
    pickupLabel: trimmedLabel(pickup.label) ?? 'Current location',
    dropoffLabel: trimmedLabel(dropoff.label) ?? 'Destination',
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
  const base = {
    pickup: snapshot.pickup,
    dropoff: snapshot.dropoff,
    stops: snapshot.stops,
    vehicleType: snapshot.estimate.vehicle_type,
  };
  if ('paymentMethodType' in snapshot.paymentSubmit) {
    return { ...base, paymentMethodType: snapshot.paymentSubmit.paymentMethodType };
  }
  return { ...base, paymentMethodId: snapshot.paymentSubmit.paymentMethodId };
}
