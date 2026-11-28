import { formatCents, formatMoney } from '@ride-hailing/api-client';
import { hasKnownEta } from '@ride-hailing/api-client';
import { routeStateFromResponse, type RouteResponseLike, type RouteRenderState } from '@poc/mapkit';

export const UNKNOWN_ETA_LABEL = 'ETA unavailable';
export const ESTIMATE_ROUTE_CAPTION = 'Estimated · not fully road-routed';

/** 300 is the API's unknown sentinel; it is never rendered as a number. */
export function etaLabel(seconds: number | undefined): string {
  return hasKnownEta(seconds) ? `${String(Math.ceil(seconds as number))}s` : UNKNOWN_ETA_LABEL;
}

export function isUnknownEta(seconds: number | undefined): boolean {
  return !hasKnownEta(seconds);
}

export function routeState(
  response: RouteResponseLike | null | undefined,
  failed = false,
): RouteRenderState {
  return routeStateFromResponse(response, { failed });
}

/** Ride/receipt amounts are major units. */
export function formatRideAmount(
  major: number | undefined,
  currency: string | undefined,
  locale?: string,
): string {
  if (major === undefined || !currency) return 'Amount unavailable';
  return formatMoney(major, currency, locale);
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
