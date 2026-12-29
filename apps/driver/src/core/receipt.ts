import type { HandlerRideReceiptChargeLine } from '@ride-hailing/api-client';
import { asRecord } from './model';
import {
  parseDriverCancellationReceipt,
  type DriverCancellationSnapshot,
} from './cancellation';

/** Receipt amounts are INTEGER MINOR UNITS (with currency exponent); earnings are INTEGER CENTS. */

type GeneratedChargeLine = HandlerRideReceiptChargeLine;

/** Driver-safe receipt charge line; fields come only from the API response. */
export interface ReceiptChargeLineSnapshot {
  readonly ruleId?: GeneratedChargeLine['rule_id'];
  readonly code?: GeneratedChargeLine['code'];
  readonly name?: GeneratedChargeLine['name'];
  readonly kind?: GeneratedChargeLine['kind'];
  readonly jurisdiction?: GeneratedChargeLine['jurisdiction'];
  readonly currency?: GeneratedChargeLine['currency'];
  readonly rateType?: GeneratedChargeLine['rate_type'];
  readonly rateBps?: GeneratedChargeLine['rate_bps'];
  readonly fixedMinor?: GeneratedChargeLine['fixed_minor'];
  readonly taxableBase?: GeneratedChargeLine['taxable_base'];
  readonly inclusive?: GeneratedChargeLine['inclusive'];
  readonly roundingMode?: GeneratedChargeLine['rounding_mode'];
  readonly amountMinor?: GeneratedChargeLine['amount_minor'];
}

export interface ReceiptSnapshot {
  readonly currency?: string;
  readonly minorUnitExponent?: number;
  /** Driver-safe final total: grand_total_minor (equals total_minor with no rider tip). */
  readonly totalMinor?: number;
  readonly subtotalMinor?: number;
  readonly baseMinor?: number;
  readonly distanceMinor?: number;
  readonly timeMinor?: number;
  readonly taxMinor?: number;
  readonly taxAddedMinor?: number;
  readonly taxIncludedMinor?: number;
  readonly feesMinor?: number;
  readonly discountMinor?: number;
  readonly totalBeforeTipMinor?: number;
  readonly lines?: readonly ReceiptChargeLineSnapshot[];
  readonly surgeMultiplier?: number;
  readonly gradeUpliftPct?: number;
  /** Driver-safe cancellation snapshot (`receipt.cancellation`); never rider payment/tip. */
  readonly cancellation?: DriverCancellationSnapshot;
}

export interface EarningsSnapshot {
  readonly currency?: string;
  readonly todayCents?: number;
  readonly availableCents?: number;
  readonly monthTotalCents?: number;
  readonly monthTrips?: number;
  readonly completedTrips?: number;
}

function numberField(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function stringField(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function integerField(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) ? value : undefined;
}

function booleanField(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined;
}

function chargeLineFrom(value: unknown): ReceiptChargeLineSnapshot | undefined {
  const line = asRecord(value);
  if (!line) return undefined;
  const snapshot: ReceiptChargeLineSnapshot = {
    ruleId: stringField(line.rule_id),
    code: stringField(line.code),
    name: stringField(line.name),
    kind: stringField(line.kind),
    jurisdiction: stringField(line.jurisdiction),
    currency: stringField(line.currency),
    rateType: stringField(line.rate_type),
    rateBps: integerField(line.rate_bps),
    fixedMinor: integerField(line.fixed_minor),
    taxableBase: stringField(line.taxable_base),
    inclusive: booleanField(line.inclusive),
    roundingMode: stringField(line.rounding_mode),
    amountMinor: integerField(line.amount_minor),
  };
  const hasAnyValue = Object.values(snapshot).some((entry) => entry !== undefined);
  return hasAnyValue ? snapshot : undefined;
}

function chargeLinesFrom(value: unknown): readonly ReceiptChargeLineSnapshot[] {
  if (!Array.isArray(value)) return [];
  const lines: ReceiptChargeLineSnapshot[] = [];
  for (const item of value) {
    const line = chargeLineFrom(item);
    if (line !== undefined) lines.push(line);
  }
  return lines;
}

export function receiptFrom(value: unknown): ReceiptSnapshot {
  const root = typeof value === 'object' && value !== null
    ? (value as Record<string, unknown>)
    : {};
  const receipt = typeof root.receipt === 'object' && root.receipt !== null
    ? (root.receipt as Record<string, unknown>)
    : {};
  const breakdown = typeof receipt.breakdown === 'object' && receipt.breakdown !== null
    ? (receipt.breakdown as Record<string, unknown>)
    : {};
  const totalBeforeTipMinor = integerField(breakdown.total_minor);
  const incomingTipMinor = integerField(breakdown.tip_minor);
  // Driver-safe receipts never include a rider tip. The API guarantees
  // tip_minor=0 and grand_total_minor==total_minor; defensively ignore any
  // unexpected nonzero tip and use the pre-tip total instead.
  const totalMinor = incomingTipMinor !== undefined && incomingTipMinor > 0
    ? totalBeforeTipMinor
    : integerField(breakdown.grand_total_minor);
  const cancellation = parseDriverCancellationReceipt(receipt.cancellation);
  return {
    currency: stringField(breakdown.currency),
    minorUnitExponent: integerField(breakdown.minor_unit_exponent),
    totalMinor,
    subtotalMinor: integerField(breakdown.subtotal_minor),
    baseMinor: integerField(breakdown.base_fare_minor),
    distanceMinor: integerField(breakdown.distance_fare_minor),
    timeMinor: integerField(breakdown.time_fare_minor),
    taxMinor: integerField(breakdown.tax_minor),
    taxAddedMinor: integerField(breakdown.tax_added_minor),
    taxIncludedMinor: integerField(breakdown.tax_included_minor),
    feesMinor: integerField(breakdown.fees_minor),
    discountMinor: integerField(breakdown.discount_minor),
    totalBeforeTipMinor,
    lines: chargeLinesFrom(breakdown.lines),
    surgeMultiplier: numberField(receipt.surge_multiplier),
    gradeUpliftPct: numberField(receipt.grade_uplift_pct),
    ...(cancellation !== undefined ? { cancellation } : {}),
  };
}

export type RidePaymentStatus = 'pending' | 'paid' | 'failed' | 'unknown';

export interface RidePaymentSnapshot {
  readonly status: RidePaymentStatus;
  /** Only a fixed public failure code, never raw server/provider text. */
  readonly failureReason?: string;
}

export interface PaymentStatusCopy {
  readonly status: string;
  readonly failure?: string;
  readonly failed: boolean;
}

const PAYMENT_STATUS_COPY: Readonly<Record<RidePaymentStatus, string>> = {
  pending: 'Payment pending',
  paid: 'Paid',
  failed: 'Payment failed',
  unknown: 'Not reported',
};

const PAYMENT_FAILURE_MESSAGES = new Map<string, string>([
  ['card_declined', 'Card declined'],
  ['expired_card', 'Card expired'],
  ['insufficient_funds', 'Insufficient funds'],
  ['processing_error', 'Payment processing error'],
  ['payment_failed', 'Payment could not be completed'],
]);

const PAYMENT_FAILURE_FALLBACK = 'Payment could not be completed';

export function publicPaymentFailureCode(value: unknown): string | undefined {
  return typeof value === 'string' && PAYMENT_FAILURE_MESSAGES.has(value) ? value : undefined;
}

/**
 * Payment state comes from the ride detail, never from the fare receipt. Missing,
 * legacy, or malformed values stay explicitly unknown — never inferred as paid.
 */
export function paymentStatusFromRide(value: unknown): RidePaymentSnapshot {
  const root = asRecord(value);
  const ride = asRecord(root?.ride) ?? root;
  const raw = ride?.payment_status;
  if (raw !== 'pending' && raw !== 'paid' && raw !== 'failed') {
    return { status: 'unknown' };
  }
  const failureReason = raw === 'failed'
    ? publicPaymentFailureCode(ride?.payment_failure_reason)
    : undefined;
  return failureReason ? { status: raw, failureReason } : { status: raw };
}

export function paymentStatusCopy(snapshot: RidePaymentSnapshot | null | undefined): PaymentStatusCopy {
  const status = snapshot?.status ?? 'unknown';
  if (status === 'failed') {
    const failure = snapshot?.failureReason !== undefined
      ? PAYMENT_FAILURE_MESSAGES.get(snapshot.failureReason)
      : undefined;
    return {
      status: PAYMENT_STATUS_COPY.failed,
      failed: true,
      failure: failure ?? PAYMENT_FAILURE_FALLBACK,
    };
  }
  return {
    status: PAYMENT_STATUS_COPY[status] ?? PAYMENT_STATUS_COPY.unknown,
    failed: false,
  };
}

export function earningsFrom(value: unknown): EarningsSnapshot {
  const root = typeof value === 'object' && value !== null
    ? (value as Record<string, unknown>)
    : {};
  const earnings = typeof root.earnings === 'object' && root.earnings !== null
    ? (root.earnings as Record<string, unknown>)
    : {};
  return {
    currency: stringField(earnings.currency),
    todayCents: numberField(earnings.today_cents),
    availableCents: numberField(earnings.available_cents),
    monthTotalCents: numberField(earnings.month_total_cents),
    monthTrips: numberField(earnings.month_trips),
    completedTrips: numberField(earnings.completed_trips),
  };
}
