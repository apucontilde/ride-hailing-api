import {
  currencyMinorUnitExponent,
  formatMinor,
  type HandlerCancellationFeeAttemptResponse,
  type HandlerRideReceiptResponse,
} from '@ride-hailing/api-client';
import {
  cancellationSnapshotView,
  type CancellationSnapshotView,
} from './cancelFlow';

type ReceiptPayload = NonNullable<HandlerRideReceiptResponse['receipt']>;
type ReceiptBreakdownPayload = NonNullable<ReceiptPayload['breakdown']>;
type ReceiptPaymentPayload = NonNullable<ReceiptPayload['payment']>;
type ReceiptPaymentBreakdownContext = {
  readonly currency?: string | undefined;
  readonly minor_unit_exponent?: number | undefined;
};
const VALID_CURRENCY = /^[A-Za-z]{3}$/;

export type ReceiptRowTestID =
  | 'rider-receipt-base'
  | 'rider-receipt-distance'
  | 'rider-receipt-time'
  | 'rider-receipt-conditions'
  | 'rider-receipt-uplift'
  | 'rider-receipt-subtotal'
  | 'rider-receipt-tax'
  | 'rider-receipt-fees'
  | 'rider-receipt-discount'
  | 'rider-receipt-tip'
  | 'rider-receipt-fare-total'
  | 'rider-receipt-grand-total'
  | `rider-receipt-tax-${string}`
  | `rider-receipt-fee-${string}`;

export type ReceiptPaymentRowTestID =
  | 'rider-receipt-payment-amount'
  | 'rider-receipt-payment-captured'
  | 'rider-receipt-payment-refunded'
  | 'rider-receipt-payment-chargeback'
  | 'rider-receipt-payment-adjustment'
  | 'rider-receipt-payment-net';

export interface ReceiptRow {
  readonly testID: ReceiptRowTestID;
  readonly label: string;
  readonly detail?: string;
  readonly value: string;
}

export interface ReceiptPaymentRow {
  readonly testID: ReceiptPaymentRowTestID;
  readonly label: string;
  readonly value: string;
}

export interface ReceiptPaymentSummary {
  readonly statusKey: string;
  readonly statusLabel: string;
  readonly rows: readonly ReceiptPaymentRow[];
}

export interface ReceiptCancellationSummary extends CancellationSnapshotView {
  readonly payment?: ReceiptPaymentSummary;
  readonly paymentAmountLabel?: string;
  readonly canRetryPayment: boolean;
}

export interface ReceiptBreakdown {
  readonly total: string;
  readonly rows: readonly ReceiptRow[];
  readonly context: string | undefined;
  readonly payment: ReceiptPaymentSummary | undefined;
  readonly cancellation?: ReceiptCancellationSummary;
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
  detail?: string,
): ReceiptRow | undefined {
  if (!isFiniteNumber(value)) return undefined;
  return {
    testID,
    label,
    ...(detail !== undefined && detail.length > 0 ? { detail } : {}),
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

function taxSummaryDetail(breakdown: ReceiptBreakdownPayload | undefined): string | undefined {
  if (breakdown === undefined) return undefined;
  const parts: string[] = [];
  if (isFiniteNumber(breakdown.tax_added_minor)) {
    parts.push(
      `Added ${formatReceiptMinor(breakdown.tax_added_minor, breakdown.currency, breakdown.minor_unit_exponent)}`,
    );
  }
  if (isFiniteNumber(breakdown.tax_included_minor)) {
    parts.push(
      `Included ${formatReceiptMinor(breakdown.tax_included_minor, breakdown.currency, breakdown.minor_unit_exponent)}`,
    );
  }
  return parts.length > 0 ? parts.join(' · ') : undefined;
}

function chargeLineRows(
  lines: ReceiptBreakdownPayload['lines'] | undefined,
  breakdown: ReceiptBreakdownPayload | undefined,
): ReceiptRow[] {
  if (!Array.isArray(lines)) return [];
  const rows: ReceiptRow[] = [];
  const counts = new Map<string, number>();
  for (const [index, candidate] of lines.entries()) {
    if (typeof candidate !== 'object' || candidate === null) continue;
    const line = candidate as ReceiptBreakdownPayload['lines'][number];
    const kind = line.kind === 'tax' ? 'tax' : 'fee';
    const code = typeof line.code === 'string' ? line.code.trim() : '';
    const baseTestID = `${kind === 'tax' ? 'rider-receipt-tax' : 'rider-receipt-fee'}-${code || `line-${index + 1}`}`;
    const seen = counts.get(baseTestID) ?? 0;
    counts.set(baseTestID, seen + 1);
    const testID = (seen === 0 ? baseTestID : `${baseTestID}-${seen + 1}`) as ReceiptRowTestID;

    const name = typeof line.name === 'string' && line.name.trim().length > 0
      ? line.name.trim()
      : undefined;
    const label = name ?? (code || (kind === 'tax' ? 'Tax' : 'Fee'));
    const detailParts: string[] = [];
    if (kind === 'tax') {
      const exempt = (line as Record<string, unknown>).exempt === true
        || /exempt/i.test(`${code} ${name ?? ''}`);
      if (exempt) {
        detailParts.push('Exempt');
      } else {
        detailParts.push(line.inclusive === true ? 'Included in subtotal' : 'Added to total');
      }
    }
    if (typeof line.jurisdiction === 'string' && line.jurisdiction.trim().length > 0) {
      detailParts.push(line.jurisdiction.trim());
    }
    const detail = detailParts.length > 0 ? detailParts.join(' · ') : undefined;
    const amount = typeof line.amount_minor === 'number' ? line.amount_minor : undefined;
    if (!isFiniteNumber(amount)) continue;
    rows.push({
      testID,
      label,
      ...(detail !== undefined ? { detail } : {}),
      value: formatReceiptMinor(amount, breakdown?.currency, breakdown?.minor_unit_exponent),
    });
  }
  return rows;
}

const PAYMENT_STATUS_LABELS: Readonly<Record<string, string>> = {
  pending: 'Payment pending',
  processing: 'Payment processing',
  authorized: 'Payment authorized',
  paid: 'Paid',
  failed: 'Payment failed',
  partially_refunded: 'Partially refunded',
  refunded: 'Refunded',
  disputed: 'Payment disputed',
  chargeback: 'Chargeback',
  cancelled: 'Payment cancelled',
};

const UNKNOWN_PAYMENT_STATUS_LABEL = 'Not reported';

export interface ReceiptPaymentStatusCopy {
  readonly key: string;
  readonly label: string;
}

/** Maps known ledger statuses to honest copy; anything else stays explicitly unreported. */
export function receiptPaymentStatusCopy(status: string | undefined): ReceiptPaymentStatusCopy {
  if (typeof status !== 'string') {
    return { key: 'unknown', label: UNKNOWN_PAYMENT_STATUS_LABEL };
  }
  const normalized = status.trim().toLowerCase();
  const label = PAYMENT_STATUS_LABELS[normalized];
  if (label === undefined) {
    return { key: 'unknown', label: UNKNOWN_PAYMENT_STATUS_LABEL };
  }
  return { key: normalized, label };
}

function paymentMoneyRow(
  testID: ReceiptPaymentRowTestID,
  label: string,
  minor: number | undefined,
  currency: string | undefined,
  exponent: number | undefined,
): ReceiptPaymentRow | undefined {
  if (typeof minor !== 'number' || !Number.isFinite(minor)) return undefined;
  return {
    testID,
    label,
    value: formatReceiptMinor(minor, currency, exponent),
  };
}

/**
 * Additive owner-rider receipt.payment ledger summary. Absent/malformed
 * payment data is omitted; every ledger total is formatted directly from the
 * API's integer value with the receipt currency/exponent and never summed.
 */
export function receiptPaymentSummary(
  payment: ReceiptPaymentPayload | undefined,
  breakdown: ReceiptPaymentBreakdownContext | undefined,
): ReceiptPaymentSummary | undefined {
  if (typeof payment !== 'object' || payment === null || Array.isArray(payment)) return undefined;
  const currency = usableCurrency(breakdown?.currency) ?? usableCurrency(payment.currency);
  const exponent = breakdown?.minor_unit_exponent;
  const status = receiptPaymentStatusCopy(payment.status);
  const rows: ReceiptPaymentRow[] = [];
  const add = (candidate: ReceiptPaymentRow | undefined): void => {
    if (candidate !== undefined) rows.push(candidate);
  };
  add(paymentMoneyRow('rider-receipt-payment-amount', 'Amount', payment.amount_cents, currency, exponent));
  add(paymentMoneyRow('rider-receipt-payment-captured', 'Captured', payment.captured_cents, currency, exponent));
  add(paymentMoneyRow('rider-receipt-payment-refunded', 'Refunded', payment.refunded_cents, currency, exponent));
  add(paymentMoneyRow('rider-receipt-payment-chargeback', 'Chargeback', payment.chargeback_cents, currency, exponent));
  add(paymentMoneyRow('rider-receipt-payment-adjustment', 'Adjustment', payment.adjustment_cents, currency, exponent));
  add(paymentMoneyRow('rider-receipt-payment-net', 'Net', payment.net_cents, currency, exponent));
  return {
    statusKey: status.key,
    statusLabel: status.label,
    rows,
  };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Owner-rider `receipt.cancellation` section. Fee/payment values are formatted
 * only from server integer minor units and the cancellation currency exponent;
 * a driver-safe payload naturally has no `payment` and is rendered as absent.
 */
export function receiptCancellationSummary(
  cancellation: unknown,
  breakdown: ReceiptPaymentBreakdownContext | undefined,
): ReceiptCancellationSummary | undefined {
  if (!isPlainRecord(cancellation)) return undefined;
  const rawCurrency = typeof cancellation.currency === 'string'
    ? cancellation.currency.trim()
    : '';
  const breakdownCurrency = usableCurrency(breakdown?.currency);
  const fallbackCurrency = usableCurrency(rawCurrency) ?? breakdownCurrency;
  const snapshot = cancellationSnapshotView(
    {
      cancelledBy: cancellation.cancelled_by,
      reasonCode: cancellation.reason_code,
      reasonLabel: cancellation.reason_label,
      note: cancellation.note,
      feeCents: cancellation.fee_cents,
      currency: rawCurrency || breakdown?.currency,
      waiverReason: cancellation.waiver_reason,
    },
  );

  const rawPayment = cancellation.payment;
  let payment: ReceiptPaymentSummary | undefined;
  let paymentAmountLabel: string | undefined;
  let canRetryPayment = false;
  if (isPlainRecord(rawPayment)) {
    const paymentCurrency = usableCurrency(
      typeof rawPayment.currency === 'string' ? rawPayment.currency : undefined,
    ) ?? fallbackCurrency;
    let paymentExponent: number | undefined;
    if (paymentCurrency !== undefined) {
      if (paymentCurrency === breakdownCurrency) {
        paymentExponent = usableExponent(breakdown?.minor_unit_exponent);
      }
      if (paymentExponent === undefined) {
        paymentExponent = currencyMinorUnitExponent(paymentCurrency);
      }
    }
    payment = receiptPaymentSummary(
      rawPayment as ReceiptPaymentPayload,
      { currency: paymentCurrency, minor_unit_exponent: paymentExponent },
    );
    const amountCents = typeof rawPayment.amount_cents === 'number'
      && Number.isSafeInteger(rawPayment.amount_cents)
      ? rawPayment.amount_cents
      : undefined;
    if (amountCents !== undefined && paymentCurrency !== undefined && paymentExponent !== undefined) {
      const formatted = formatReceiptMinor(amountCents, paymentCurrency, paymentExponent);
      if (formatted !== 'Price unavailable') paymentAmountLabel = formatted;
    }
    const paymentStatus = typeof rawPayment.status === 'string'
      ? rawPayment.status.trim().toLowerCase()
      : '';
    canRetryPayment = snapshot.feeCents !== undefined
      && snapshot.feeCents > 0
      && (paymentStatus === 'failed' || paymentStatus === 'pending')
      && amountCents !== undefined
      && amountCents > 0;
  }

  return {
    ...snapshot,
    ...(payment !== undefined ? { payment } : {}),
    ...(paymentAmountLabel !== undefined ? { paymentAmountLabel } : {}),
    canRetryPayment,
  };
}

export interface CancellationFeeRetryErrorState {
  readonly message: string;
  readonly nonRetryable: boolean;
}

/** 503 PAYMENT_UNAVAILABLE is intentionally non-retryable; keep public text verbatim. */
export function cancellationFeeRetryErrorState(failure: {
  readonly code: string;
  readonly message: string;
}): CancellationFeeRetryErrorState {
  return {
    message: failure.message,
    nonRetryable: failure.code === 'PAYMENT_UNAVAILABLE',
  };
}

/** Apply the updated owner-rider cancellation snapshot from a fee attempt response. */
export function receiptCancellationFromFeeAttemptResponse(
  response: HandlerCancellationFeeAttemptResponse | unknown,
  breakdown?: ReceiptPaymentBreakdownContext,
): ReceiptCancellationSummary | undefined {
  if (!isPlainRecord(response)) return undefined;
  const receipt = response.receipt;
  if (!isPlainRecord(receipt)) return undefined;
  return receiptCancellationSummary(receipt.cancellation, breakdown);
}

/**
 * Maps the API receipt to row data only. All receipt money comes from the
 * integer-minor-unit `receipt.breakdown` with its declared currency/exponent;
 * absent optional fields are omitted instead of rendered as fabricated zeros,
 * and nothing is summed or rounded client-side.
 */
export function receiptBreakdown(receipt: ReceiptPayload | undefined): ReceiptBreakdown {
  const payload = receipt ?? {};
  const rawBreakdown = payload.breakdown;
  const breakdown = typeof rawBreakdown === 'object' && rawBreakdown !== null
    ? rawBreakdown
    : undefined;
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

  row(moneyRow('rider-receipt-subtotal', 'Subtotal', breakdown?.subtotal_minor, breakdown));
  for (const lineRow of chargeLineRows(breakdown?.lines, breakdown)) {
    rows.push(lineRow);
  }
  row(moneyRow(
    'rider-receipt-tax',
    'Tax',
    breakdown?.tax_minor,
    breakdown,
    taxSummaryDetail(breakdown),
  ));
  row(moneyRow('rider-receipt-fees', 'Fees', breakdown?.fees_minor, breakdown));
  row(moneyRow('rider-receipt-discount', 'Discount', breakdown?.discount_minor, breakdown));
  row(moneyRow('rider-receipt-tip', 'Tip', breakdown?.tip_minor, breakdown));
  row(moneyRow(
    'rider-receipt-fare-total',
    'Total',
    breakdown?.total_minor,
    breakdown,
  ));
  row(moneyRow(
    'rider-receipt-grand-total',
    'Grand total',
    breakdown?.grand_total_minor,
    breakdown,
  ));

  const contextParts: string[] = [];
  const region = payload.region_id?.trim();
  if (region) contextParts.push(`Region ${region}`);
  const currencyCode = usableCurrency(currency);
  if (currencyCode) contextParts.push(currencyCode);

  const cancellation = receiptCancellationSummary(payload.cancellation, breakdown);

  return {
    total: formatReceiptMinor(
      breakdown?.grand_total_minor,
      currency,
      breakdown?.minor_unit_exponent,
    ),
    rows,
    context: contextParts.length > 0 ? contextParts.join(' · ') : undefined,
    payment: receiptPaymentSummary(payload.payment, breakdown),
    ...(cancellation !== undefined ? { cancellation } : {}),
  };
}
