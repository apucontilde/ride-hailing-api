import { formatCents, formatMinor, formatMoney } from '@ride-hailing/api-client';
import { hasKnownEta } from '@ride-hailing/api-client';
import { routeStateFromResponse, type RouteResponseLike, type RouteRenderState } from '@poc/mapkit';
import type { ReceiptChargeLineSnapshot, ReceiptSnapshot } from './receipt';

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

export type DriverReceiptRowTestID =
  | 'driver-receipt-base'
  | 'driver-receipt-distance'
  | 'driver-receipt-time'
  | 'driver-receipt-subtotal'
  | 'driver-receipt-tax'
  | 'driver-receipt-fees'
  | 'driver-receipt-discount'
  | `driver-receipt-tax-${string}`
  | `driver-receipt-fee-${string}`;

export interface DriverReceiptRow {
  readonly testID: DriverReceiptRowTestID;
  readonly label: string;
  readonly detail?: string;
  readonly value: string;
}

function lineDetail(line: ReceiptChargeLineSnapshot): string | undefined {
  const kind = line.kind?.toLowerCase();
  const parts: string[] = [];
  if (kind === 'tax') {
    const exempt = /exempt/i.test(`${line.code ?? ''} ${line.name ?? ''}`);
    if (exempt) {
      parts.push('Exempt');
    } else {
      parts.push(line.inclusive === true ? 'Included in subtotal' : 'Added to total');
    }
  }
  if (typeof line.jurisdiction === 'string' && line.jurisdiction.trim().length > 0) {
    parts.push(line.jurisdiction.trim());
  }
  return parts.length > 0 ? parts.join(' · ') : undefined;
}

function driverChargeLineRows(
  lines: readonly ReceiptChargeLineSnapshot[],
  currency: string | undefined,
  exponent: number | undefined,
): DriverReceiptRow[] {
  const rows: DriverReceiptRow[] = [];
  const counts = new Map<string, number>();
  for (const [index, line] of lines.entries()) {
    const kind = line.kind === 'tax' ? 'tax' : 'fee';
    const code = typeof line.code === 'string' ? line.code.trim() : '';
    const baseTestID = `${kind === 'tax' ? 'driver-receipt-tax' : 'driver-receipt-fee'}-${code || `line-${index + 1}`}`;
    const seen = counts.get(baseTestID) ?? 0;
    counts.set(baseTestID, seen + 1);
    const testID = (seen === 0 ? baseTestID : `${baseTestID}-${seen + 1}`) as DriverReceiptRowTestID;
    const name = typeof line.name === 'string' && line.name.trim().length > 0
      ? line.name.trim()
      : undefined;
    const label = name ?? (code || (kind === 'tax' ? 'Tax' : 'Fee'));
    const detail = lineDetail(line);
    rows.push({
      testID,
      label,
      ...(detail !== undefined ? { detail } : {}),
      value: formatRideMinor(line.amountMinor, currency, exponent),
    });
  }
  return rows;
}

function taxDetail(receipt: ReceiptSnapshot | null | undefined, currency: string | undefined): string | undefined {
  if (!receipt) return undefined;
  const parts: string[] = [];
  if (receipt.taxAddedMinor !== undefined) {
    parts.push(`Added ${formatRideMinor(receipt.taxAddedMinor, currency, receipt.minorUnitExponent)}`);
  }
  if (receipt.taxIncludedMinor !== undefined) {
    parts.push(`Included ${formatRideMinor(receipt.taxIncludedMinor, currency, receipt.minorUnitExponent)}`);
  }
  return parts.length > 0 ? parts.join(' · ') : undefined;
}

/**
 * Driver-safe breakdown rows. The single final Total row lives in ReceiptScreen
 * (`driver-receipt-total`); this list intentionally never emits another total
 * or quoted-vs-charged line, and never reads/render receipt.payment.
 */
export function driverReceiptRows(
  receipt: ReceiptSnapshot | null | undefined,
  fallbackCurrency?: string,
): DriverReceiptRow[] {
  if (!receipt) return [];
  const currency = receipt.currency ?? fallbackCurrency;
  const exponent = receipt.minorUnitExponent;
  const rows: DriverReceiptRow[] = [];
  const moneyRow = (
    testID: DriverReceiptRowTestID,
    label: string,
    minor: number | undefined,
    detail?: string,
  ): void => {
    if (minor === undefined) return;
    rows.push({
      testID,
      label,
      ...(detail !== undefined ? { detail } : {}),
      value: formatRideMinor(minor, currency, exponent),
    });
  };

  moneyRow('driver-receipt-base', 'Base fare', receipt.baseMinor);
  moneyRow('driver-receipt-distance', 'Distance', receipt.distanceMinor);
  moneyRow('driver-receipt-time', 'Time', receipt.timeMinor);
  moneyRow('driver-receipt-subtotal', 'Subtotal', receipt.subtotalMinor);
  for (const line of driverChargeLineRows(receipt.lines ?? [], currency, exponent)) {
    rows.push(line);
  }
  moneyRow('driver-receipt-tax', 'Tax', receipt.taxMinor, taxDetail(receipt, currency));
  moneyRow('driver-receipt-fees', 'Fees', receipt.feesMinor);
  moneyRow('driver-receipt-discount', 'Discount', receipt.discountMinor);
  return rows;
}
