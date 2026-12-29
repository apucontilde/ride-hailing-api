import { formatMinor, type HandlerRideReceiptResponse } from '@ride-hailing/api-client';

type ReceiptPayload = NonNullable<HandlerRideReceiptResponse['receipt']>;
type ReceiptBreakdownPayload = NonNullable<ReceiptPayload['breakdown']>;
const VALID_CURRENCY = /^[A-Za-z]{3}$/;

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

function usableCurrency(currency: string | undefined): string | undefined {
  if (typeof currency !== 'string') return undefined;
  const trimmed = currency.trim();
  return VALID_CURRENCY.test(trimmed) ? trimmed : undefined;
}

function usableExponent(value: number | undefined): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : undefined;
}

/** Receipt money is integer minor units; absent/invalid values stay unavailable, never invented. */
function formatReceiptMinor(
  minor: number | undefined,
  currency: string | undefined,
  exponent: number | undefined,
): string {
  const code = usableCurrency(currency);
  const scale = usableExponent(exponent);
  if (
    typeof minor !== 'number'
    || !Number.isSafeInteger(minor)
    || code === undefined
    || scale === undefined
  ) {
    return 'Price unavailable';
  }
  return formatMinor(minor, code, scale);
}

function moneyRow(
  testID: ReceiptRowTestID,
  label: string,
  value: number | undefined,
  breakdown: ReceiptBreakdownPayload | undefined,
): ReceiptRow | undefined {
  if (!isFiniteNumber(value)) return undefined;
  return {
    testID,
    label,
    value: formatReceiptMinor(value, breakdown?.currency, breakdown?.minor_unit_exponent),
  };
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
 * Maps the API receipt to row data only. All receipt money comes from the
 * integer-minor-unit `receipt.breakdown` with its declared currency/exponent;
 * absent optional fields are omitted instead of rendered as fabricated zeros,
 * and nothing is summed or rounded client-side.
 */
export function receiptBreakdown(receipt: ReceiptPayload | undefined): ReceiptBreakdown {
  const payload = receipt ?? {};
  const breakdown = payload.breakdown;
  const currency = breakdown?.currency;

  const rows: ReceiptRow[] = [];
  const row = (candidate: ReceiptRow | undefined): void => {
    if (candidate !== undefined) rows.push(candidate);
  };

  row(moneyRow('rider-receipt-base', 'Base fare', breakdown?.base_fare_minor, breakdown));
  row(moneyRow('rider-receipt-distance', 'Distance fare', breakdown?.distance_fare_minor, breakdown));
  row(moneyRow('rider-receipt-time', 'Time fare', breakdown?.time_fare_minor, breakdown));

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
  const currencyCode = usableCurrency(currency);
  if (currencyCode) contextParts.push(currencyCode);

  return {
    total: formatReceiptMinor(
      breakdown?.grand_total_minor,
      currency,
      breakdown?.minor_unit_exponent,
    ),
    rows,
    context: contextParts.length > 0 ? contextParts.join(' · ') : undefined,
  };
}
