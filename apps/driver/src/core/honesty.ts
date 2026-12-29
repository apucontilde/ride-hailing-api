import { formatCents, formatMinor, formatMoney } from '@ride-hailing/api-client';
import { hasKnownEta } from '@ride-hailing/api-client';
import { routeStateFromResponse, type RouteResponseLike, type RouteRenderState } from '@poc/mapkit';

export const UNKNOWN_ETA_LABEL = 'ETA unavailable';
export const ESTIMATE_ROUTE_CAPTION = 'Estimated · not fully road-routed';

/** 300 is the API's unknown sentinel; it is never rendered as a number. */
export function etaLabel(seconds: number | undefined): string {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0 || !hasKnownEta(seconds)) {
    return UNKNOWN_ETA_LABEL;
  }
  return `${String(Math.ceil(seconds))}s`;
}

export function isUnknownEta(seconds: number | undefined): boolean {
  return typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0 || !hasKnownEta(seconds);
}

export function etaSecondsWithFallback(
  offerSeconds: number | undefined,
  routeSeconds: number | undefined,
): number | undefined {
  if (!isUnknownEta(offerSeconds)) return offerSeconds;
  return isUnknownEta(routeSeconds) ? undefined : routeSeconds;
}

export function routeState(
  response: RouteResponseLike | null | undefined,
  failed = false,
): RouteRenderState {
  return routeStateFromResponse(response, { failed });
}

/** Ride/estimate amounts are major units. */
export function formatRideAmount(
  major: number | undefined,
  currency: string | undefined,
  locale?: string,
): string {
  if (major === undefined || !currency) return 'Amount unavailable';
  return formatMoney(major, currency, locale);
}

/** Receipt breakdown amounts are integer minor units with a declared currency exponent. */
export function formatRideMinor(
  minor: number | undefined,
  currency: string | undefined,
  exponent: number | undefined,
  locale?: string,
): string {
  if (
    minor === undefined
    || !Number.isSafeInteger(minor)
    || !currency
    || exponent === undefined
    || !Number.isInteger(exponent)
    || exponent < 0
  ) {
    return 'Amount unavailable';
  }
  return formatMinor(minor, currency, exponent, locale);
}

/** Earnings are INTEGER CENTS; never reuse formatMoney on them. */
export function formatEarningAmount(
  cents: number | undefined,
  currency: string | undefined,
  locale?: string,
): string {
  if (cents === undefined || !currency) return 'Amount unavailable';
  return formatCents(cents, currency, locale);
}
