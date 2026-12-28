import type { HandlerRideReceiptResponse } from '@ride-hailing/api-client';
import { formatApiMoney } from './format';

type ReceiptPayload = NonNullable<HandlerRideReceiptResponse['receipt']>;

export type ReceiptRowTestID =
  | 'rider-receipt-base'
  | 'rider-receipt-distance'
  | 'rider-receipt-time'
  | 'rider-receipt-conditions'
  | 'rider-receipt-uplift';

export interface ReceiptRow {
  readonly testID: ReceiptRowTestID;
  readonly label: string;
  readonly value: string;
}

export interface ReceiptBreakdown {
  readonly total: string;
  readonly rows: readonly ReceiptRow[];
  readonly context: string | undefined;
}

function isFiniteNumber(value: number | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function moneyRow(
  testID: ReceiptRowTestID,
  label: string,
  value: number | undefined,
  currency: string | undefined,
): ReceiptRow | undefined {
  if (!isFiniteNumber(value)) return undefined;
  return { testID, label, value: formatApiMoney(value, currency) };
}

/** Conditions are a multiplier (1.25 => "1.25×"); never a currency amount. */
export function formatMultiplier(value: number | undefined): string | undefined {
  if (!isFiniteNumber(value) || value <= 0) return undefined;
  const formatted = value.toFixed(2).replace(/0+$/, '').replace(/\.$/, '');
  return `${formatted}×`;
}

/** grade_uplift_pct arrives as a fraction (0.12 => "+12%"), never a money field. */
export function formatUpliftPct(value: number | undefined): string | undefined {
  if (!isFiniteNumber(value) || value <= 0) return undefined;
  return `+${Number((value * 100).toFixed(2))}%`;
}

/**
 * Maps the API receipt to row data only. Money stays in API major units with
 * the API currency; absent optional fields are omitted instead of rendered as
 * fabricated zeros, and nothing is summed or rounded client-side.
 */
export function receiptBreakdown(receipt: ReceiptPayload | undefined): ReceiptBreakdown {
  const payload = receipt ?? {};
  const currency = payload.currency;

  const rows: ReceiptRow[] = [];
  const row = (candidate: ReceiptRow | undefined): void => {
    if (candidate !== undefined) rows.push(candidate);
  };

  row(moneyRow('rider-receipt-base', 'Base fare', payload.base_fare, currency));
  row(moneyRow('rider-receipt-distance', 'Distance fare', payload.distance_fare, currency));
  row(moneyRow('rider-receipt-time', 'Time fare', payload.time_fare, currency));

  const multiplier = formatMultiplier(payload.surge_multiplier);
  if (multiplier !== undefined) {
    rows.push({
      testID: 'rider-receipt-conditions',
      label: 'Conditions',
      value: multiplier,
    });
  }

  const uplift = formatUpliftPct(payload.grade_uplift_pct);
  if (uplift !== undefined) {
    rows.push({
      testID: 'rider-receipt-uplift',
      label: 'Grade uplift',
      value: uplift,
    });
  }

  const contextParts: string[] = [];
  const region = payload.region_id?.trim();
  if (region) contextParts.push(`Region ${region}`);
  const currencyCode = currency?.trim();
  if (currencyCode) contextParts.push(currencyCode);

  return {
    total: formatApiMoney(payload.total, currency),
    rows,
    context: contextParts.length > 0 ? contextParts.join(' · ') : undefined,
  };
}
