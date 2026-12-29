import {
  currencyMinorUnitExponent,
  formatMinor,
  type HandlerApplyPromotionRequest,
  type HandlerApplyPromotionResponse,
  type HandlerPromotionView,
  type HandlerVersionResponse,
  type ModelRide,
} from '@ride-hailing/api-client';
import type { ApiPoint } from '../../services/api';

const VALID_CURRENCY = /^[A-Za-z]{3}$/;
const OPEN_RIDE_STATUSES = new Set(['pending', 'accepted', 'driver_arrived', 'in_progress']);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function clean(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function usableCurrency(value: unknown): string | undefined {
  const code = clean(value);
  return VALID_CURRENCY.test(code) ? code.toUpperCase() : undefined;
}

function usableMinor(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

/** Global-only capability from GET /api/v1/version; missing/malformed fails closed. */
export function resolvePromotionsCapability(
  response: HandlerVersionResponse | undefined | null,
): boolean {
  const features = response?.features;
  if (typeof features !== 'object' || features === null) return false;
  const promotions = features.promotions;
  if (typeof promotions !== 'object' || promotions === null) return false;
  return promotions.enabled === true;
}

export function isPromotionOpenRideStatus(status: string | undefined): boolean {
  return typeof status === 'string' && OPEN_RIDE_STATUSES.has(status);
}

export interface PromotionsPage {
  readonly promotions: readonly HandlerPromotionView[];
  readonly nextCursor: string | undefined;
  readonly hasMore: boolean;
}

/**
 * Parse the generated cursor envelope defensively. Cursors are opaque and only
 * forwarded when the server sends a non-empty string; malformed metadata fails
 * safe to the final page. The backend omits next_cursor on the final page; an
 * explicit `has_more: false` (if present) also ends pagination.
 */
export function parsePromotionsPage(response: unknown): PromotionsPage {
  if (!isRecord(response)) {
    return { promotions: [], nextCursor: undefined, hasMore: false };
  }
  const raw = response.promotions;
  const promotions = Array.isArray(raw)
    ? raw.filter((item): item is HandlerPromotionView => isRecord(item))
    : [];
  const nextCursor = clean(response.next_cursor);
  const cursor = nextCursor.length > 0 ? nextCursor : undefined;
  const hasMore = response.has_more === false
    ? false
    : response.has_more === true
      ? cursor !== undefined
      : cursor !== undefined;
  return { promotions, nextCursor: cursor, hasMore };
}

export function promotionKey(promotion: HandlerPromotionView, index: number): string {
  const id = clean(promotion.id);
  if (id.length > 0) return `id:${id}`;
  const code = clean(promotion.code);
  if (code.length > 0) return `code:${code}`;
  const slug = clean(promotion.slug);
  if (slug.length > 0) return `slug:${slug}`;
  return `index:${index}`;
}

export function appendPromotions(
  current: readonly HandlerPromotionView[],
  incoming: readonly HandlerPromotionView[],
): readonly HandlerPromotionView[] {
  const seen = new Set<string>();
  const merged: HandlerPromotionView[] = [];
  for (const [index, promotion] of [...current, ...incoming].entries()) {
    const key = promotionKey(promotion, index);
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(promotion);
  }
  return merged;
}

export function promotionTitle(promotion: HandlerPromotionView): string {
  const name = clean(promotion.name);
  if (name.length > 0) return name;
  const code = clean(promotion.code);
  if (code.length > 0) return code;
  const slug = clean(promotion.slug);
  return slug.length > 0 ? slug : 'Promotion';
}

export function promotionCode(promotion: HandlerPromotionView): string | undefined {
  const code = clean(promotion.code);
  return code.length > 0 ? code : undefined;
}

export function promotionDescription(promotion: HandlerPromotionView): string | undefined {
  const description = clean(promotion.description);
  return description.length > 0 ? description : undefined;
}

export function formatPromotionMinor(
  minor: number | undefined,
  currency: string | undefined,
): string | undefined {
  const amount = usableMinor(minor);
  const code = usableCurrency(currency);
  if (amount === undefined || code === undefined) return undefined;
  const exponent = currencyMinorUnitExponent(code);
  if (exponent === undefined) return undefined;
  return formatMinor(amount, code, exponent);
}

/** Formats server promotion discount fields only; never recomputes a discount. */
export function promotionValueLabel(promotion: HandlerPromotionView): string | undefined {
  if (promotion.discount_type === 'fixed_cents') {
    return formatPromotionMinor(promotion.discount_cents, promotion.currency);
  }
  if (promotion.discount_type === 'percentage_bps') {
    const bps = usableMinor(promotion.discount_bps);
    if (bps === undefined || bps > 10_000) return undefined;
    return `${Number((bps / 100).toFixed(2))}%`;
  }
  return undefined;
}

export function promotionMinFareLabel(promotion: HandlerPromotionView): string | undefined {
  const minor = usableMinor(promotion.min_fare_cents);
  if (minor === undefined || minor <= 0) return undefined;
  return formatPromotionMinor(minor, promotion.currency);
}

export interface PromotionQuoteContext {
  readonly regionId: string;
  readonly currency: string;
  readonly vehicleType: string;
  readonly fareCents: number;
}

export interface PromotionRideContext {
  readonly rideId: string;
  readonly regionId?: string;
  readonly currency?: string;
  readonly vehicleType?: string;
  readonly fareCents?: number;
  readonly open: boolean;
}

function majorToIntegerMinor(major: unknown, currency: string | undefined): number | undefined {
  if (typeof major !== 'number' || !Number.isFinite(major) || major < 0) return undefined;
  const code = usableCurrency(currency);
  if (code === undefined) return undefined;
  const exponent = currencyMinorUnitExponent(code);
  if (exponent === undefined) return undefined;
  const minor = Math.round(major * 10 ** exponent);
  return Number.isSafeInteger(minor) && minor >= 0 ? minor : undefined;
}

/**
 * Server-priced quote context from a selected estimate. Estimates are major
 * units; the integer minor fare is converted using the returned ISO currency
 * exponent and the server-returned region/vehicle fields.
 */
export function promotionQuoteContextFromEstimate(
  estimate: unknown,
  fallbackCurrency?: string,
): PromotionQuoteContext | undefined {
  if (!isRecord(estimate)) return undefined;
  const regionId = clean(estimate.region_id);
  const vehicleType = clean(estimate.vehicle_type);
  const currency = usableCurrency(estimate.currency ?? fallbackCurrency);
  if (regionId.length === 0 || vehicleType.length === 0 || currency === undefined) return undefined;
  const fareCents = majorToIntegerMinor(estimate.total, currency);
  if (fareCents === undefined || fareCents <= 0) return undefined;
  return { regionId, currency, vehicleType, fareCents };
}

/**
 * Authoritative open-ride context: fare_region_id/fare_currency/vehicle_type
 * plus the ride's integer minor fare derived from the returned total + currency
 * exponent. Missing fields stay undefined; the server still re-reads the ride.
 */
export function promotionRideContext(ride: ModelRide | null | undefined): PromotionRideContext | undefined {
  if (!ride) return undefined;
  const rideId = clean(ride.id);
  if (rideId.length === 0) return undefined;
  const record = ride as unknown as Record<string, unknown>;
  const regionId = clean(ride.fare_region_id) || clean(record.region_id);
  const currency = usableCurrency(ride.fare_currency);
  const vehicleType = clean(ride.vehicle_type);
  const fareCents = majorToIntegerMinor(ride.total_fare, currency);
  return {
    rideId,
    open: isPromotionOpenRideStatus(ride.status),
    ...(regionId.length > 0 ? { regionId } : {}),
    ...(currency !== undefined ? { currency } : {}),
    ...(vehicleType.length > 0 ? { vehicleType } : {}),
    ...(fareCents !== undefined ? { fareCents } : {}),
  };
}

function pointKey(point: { readonly lat?: number; readonly lng?: number } | null | undefined): string {
  if (!point || typeof point.lat !== 'number' || typeof point.lng !== 'number') return '-';
  return `${point.lat},${point.lng}`;
}

/**
 * Stable key for a quote evaluation. Any pickup/dropoff/stop or vehicle/fare
 * change produces a new key so the previous evaluation is invalidated.
 */
export function promotionQuoteContextKey(input: {
  readonly pickup: Pick<ApiPoint, 'lat' | 'lng'> | null;
  readonly dropoff: Pick<ApiPoint, 'lat' | 'lng'> | null;
  readonly stops: readonly Pick<ApiPoint, 'lat' | 'lng'>[];
  readonly context: PromotionQuoteContext | undefined;
}): string {
  const context = input.context;
  return JSON.stringify([
    pointKey(input.pickup),
    pointKey(input.dropoff),
    input.stops.map(pointKey),
    context?.regionId ?? null,
    context?.currency ?? null,
    context?.vehicleType ?? null,
    context?.fareCents ?? null,
  ]);
}

export type PromotionRequestBuild =
  | {
      readonly ok: true;
      readonly body: HandlerApplyPromotionRequest;
      readonly fingerprint: string;
      readonly context: PromotionRideContext | PromotionQuoteContext;
    }
  | { readonly ok: false; readonly error: string };

export function buildRidePromotionApplyRequest(
  code: string,
  ride: ModelRide | null | undefined,
): PromotionRequestBuild {
  const normalized = clean(code);
  if (normalized.length === 0) return { ok: false, error: 'Enter a promo code.' };
  const context = promotionRideContext(ride);
  if (!context) return { ok: false, error: 'The current ride is unavailable.' };
  if (!context.open) {
    return { ok: false, error: 'Promotions can only be applied to an open ride.' };
  }
  const body: HandlerApplyPromotionRequest = {
    code: normalized,
    ride_id: context.rideId,
    ...(context.regionId !== undefined ? { region_id: context.regionId } : {}),
    ...(context.currency !== undefined ? { currency: context.currency } : {}),
    ...(context.vehicleType !== undefined ? { vehicle_type: context.vehicleType } : {}),
    ...(context.fareCents !== undefined ? { fare_cents: context.fareCents } : {}),
  };
  return { ok: true, body, fingerprint: JSON.stringify(body), context };
}

export function buildQuotePromotionEvaluationRequest(
  code: string,
  context: PromotionQuoteContext | undefined,
): PromotionRequestBuild {
  const normalized = clean(code);
  if (normalized.length === 0) return { ok: false, error: 'Enter a promo code.' };
  if (!context) return { ok: false, error: 'Choose a price tier to evaluate a promotion.' };
  if (!Number.isSafeInteger(context.fareCents) || context.fareCents <= 0) {
    return { ok: false, error: 'The current quote is unavailable.' };
  }
  const body: HandlerApplyPromotionRequest = {
    code: normalized,
    region_id: context.regionId,
    currency: context.currency,
    vehicle_type: context.vehicleType,
    fare_cents: context.fareCents,
  };
  return { ok: true, body, fingerprint: JSON.stringify(body), context };
}

export interface PromotionApplyMemo {
  readonly fingerprint: string;
  readonly key: string;
}

/** Reuses one Idempotency-Key only for the exact same logical apply request. */
export function promotionApplyKey(
  current: PromotionApplyMemo | undefined,
  fingerprint: string,
  generate: () => string,
): PromotionApplyMemo {
  if (current !== undefined && current.fingerprint === fingerprint && current.key.length > 0) {
    return current;
  }
  return { fingerprint, key: generate() };
}

export interface PromotionBreakdownLabels {
  readonly base: string | undefined;
  readonly discount: string | undefined;
  readonly final: string | undefined;
}

/** Formats server integer-minor evaluation/apply fields with the returned currency. */
export function promotionBreakdownLabels(
  result: Pick<
    HandlerApplyPromotionResponse,
    'base_fare_cents' | 'discount_cents' | 'final_fare_cents' | 'currency'
  >,
): PromotionBreakdownLabels {
  return {
    base: formatPromotionMinor(result.base_fare_cents, result.currency),
    discount: formatPromotionMinor(result.discount_cents, result.currency),
    final: formatPromotionMinor(result.final_fare_cents, result.currency),
  };
}
