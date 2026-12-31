import type { HandlerRideReceiptChargeLine } from '@ride-hailing/api-client';
import { asRecord, optionalString, parseVersion } from './model';
import {
  parseDriverCancellationReceipt,
  type DriverCancellationSnapshot,
} from './cancellation';

export type { CashEarningsSnapshot, EarningsSnapshot } from './earnings';
export { earningsFrom } from './earnings';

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
export type RidePaymentMethodType = 'cash' | 'card' | 'wallet' | 'unknown';

export interface RidePaymentSnapshot {
  readonly status: RidePaymentStatus;
  /** Strict API payment_method_type; missing/invalid stays `unknown` (never Cash). */
  readonly methodType: RidePaymentMethodType;
  /** Only a fixed public failure code, never raw server/provider text. */
  readonly failureReason?: string;
  /** Authoritative payment_paid_at when the API provides a non-empty string. */
  readonly paidAt?: string;
  /** Additive ride/payment version used for monotonic merge guards. */
  readonly version?: number;
}

export interface PaymentStatusCopy {
  readonly status: string;
  readonly failure?: string;
  readonly failed: boolean;
}

/** Approved driver copy constants (exact strings covered by unit tests). */
export const CASH_LABEL = 'Cash';
export const SAVED_PAYMENT_METHOD_LABEL = 'Saved payment method';
export const CASH_SUPPORTING_COPY =
  'Pay the driver directly. The app only records that payment was received.';
export const COMPLETED_CASH_PENDING_COPY =
  'Pay the driver directly. The driver confirms receipt in their app.';
export const PAYMENT_PENDING_LABEL = 'Payment pending';
export const PAYMENT_RECEIVED_LABEL = 'Payment received';
export const PAYMENT_PAID_LABEL = 'Paid';
export const PAYMENT_FAILED_LABEL = 'Payment failed';
export const PAYMENT_NOT_REPORTED_LABEL = 'Not reported';
export const PAYMENT_RECEIVED_TITLE = 'Payment received';
export const PAYMENT_RECEIVED_BUSY_LABEL = 'Saving…';
export const PAYMENT_NOT_NOW_LABEL = 'Not now';
export const PAYMENT_RETRY_LABEL = 'Retry';
export const PAYMENT_TRIP_TOTAL_LABEL = 'Trip total';
export const PAYMENT_LOADING_TOTAL_LABEL = 'Loading total…';

export const PAYMENT_COPY = {
  cashLabel: CASH_LABEL,
  savedMethodLabel: SAVED_PAYMENT_METHOD_LABEL,
  paymentPending: PAYMENT_PENDING_LABEL,
  paymentReceived: PAYMENT_RECEIVED_LABEL,
  paid: PAYMENT_PAID_LABEL,
  paymentFailed: PAYMENT_FAILED_LABEL,
  notReported: PAYMENT_NOT_REPORTED_LABEL,
  cashSupportingCopy: CASH_SUPPORTING_COPY,
  completedCashPendingCopy: COMPLETED_CASH_PENDING_COPY,
  windowTitle: PAYMENT_RECEIVED_TITLE,
  windowBusyLabel: PAYMENT_RECEIVED_BUSY_LABEL,
  windowNotNowLabel: PAYMENT_NOT_NOW_LABEL,
  retryLabel: PAYMENT_RETRY_LABEL,
  tripTotalLabel: PAYMENT_TRIP_TOTAL_LABEL,
  loadingTotalLabel: PAYMENT_LOADING_TOTAL_LABEL,
} as const;

const PAYMENT_STATUS_COPY: Readonly<Record<RidePaymentStatus, string>> = {
  pending: PAYMENT_PENDING_LABEL,
  paid: PAYMENT_PAID_LABEL,
  failed: PAYMENT_FAILED_LABEL,
  unknown: PAYMENT_NOT_REPORTED_LABEL,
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

/** Strict method parser: missing/invalid values stay unknown and never infer Cash. */
export function paymentMethodTypeFrom(value: unknown): RidePaymentMethodType {
  return value === 'cash' || value === 'card' || value === 'wallet' ? value : 'unknown';
}

/**
 * Payment state comes from the ride detail, never from the fare receipt. Missing,
 * legacy, or malformed values stay explicitly unknown — never inferred as paid
 * or Cash.
 */
export function paymentStatusFromRide(value: unknown): RidePaymentSnapshot {
  const root = asRecord(value);
  const ride = asRecord(root?.ride) ?? root;
  const raw = ride?.payment_status;
  const status: RidePaymentStatus = raw === 'pending' || raw === 'paid' || raw === 'failed'
    ? raw
    : 'unknown';
  const methodType = paymentMethodTypeFrom(ride?.payment_method_type);
  const failureReason = status === 'failed'
    ? publicPaymentFailureCode(ride?.payment_failure_reason)
    : undefined;
  const paidAt = optionalString(ride?.payment_paid_at);
  const version = parseVersion(ride?.version);
  return {
    status,
    methodType,
    ...(failureReason ? { failureReason } : {}),
    ...(paidAt ? { paidAt } : {}),
    ...(version !== undefined ? { version } : {}),
  };
}

/** Method row label: Cash for Cash; Saved payment method for card/wallet; hidden for unknown. */
export function paymentMethodLabel(
  methodType: RidePaymentMethodType | null | undefined,
): string | undefined {
  if (methodType === 'cash') return CASH_LABEL;
  if (methodType === 'card' || methodType === 'wallet') return SAVED_PAYMENT_METHOD_LABEL;
  return undefined;
}

export function paymentStatusCopy(snapshot: RidePaymentSnapshot | null | undefined): PaymentStatusCopy {
  const status = snapshot?.status ?? 'unknown';
  if (status === 'failed') {
    const failure = snapshot?.failureReason !== undefined
      ? PAYMENT_FAILURE_MESSAGES.get(snapshot.failureReason)
      : undefined;
    return {
      status: PAYMENT_FAILED_LABEL,
      failed: true,
      failure: failure ?? PAYMENT_FAILURE_FALLBACK,
    };
  }
  if (status === 'paid') {
    return {
      status: snapshot?.methodType === 'cash' ? PAYMENT_RECEIVED_LABEL : PAYMENT_PAID_LABEL,
      failed: false,
    };
  }
  return {
    status: PAYMENT_STATUS_COPY[status] ?? PAYMENT_NOT_REPORTED_LABEL,
    failed: false,
  };
}

/** Resolved #1: payment state/action only for completed+Cash+pending; non-completed Cash hides. */
export function isCompletedCashPending(
  rideStatus: string | undefined,
  snapshot: RidePaymentSnapshot | null | undefined,
): boolean {
  return rideStatus === 'completed'
    && snapshot?.methodType === 'cash'
    && snapshot.status === 'pending';
}

export function isNonCompletedCash(
  rideStatus: string | undefined,
  snapshot: RidePaymentSnapshot | null | undefined,
): boolean {
  return rideStatus !== 'completed' && snapshot?.methodType === 'cash';
}

export function paymentStateVisible(
  rideStatus: string | undefined,
  snapshot: RidePaymentSnapshot | null | undefined,
): boolean {
  return !isNonCompletedCash(rideStatus, snapshot);
}

export interface ReceiptPaymentView {
  readonly visible: boolean;
  readonly methodLabel?: string;
  readonly status: string;
  readonly failure?: string;
  readonly failed: boolean;
  readonly canConfirm: boolean;
  readonly supportingCopy?: string;
}

/** Receipt payment section copy/action view; never infers Cash or paid. */
export function receiptPaymentView(input: {
  readonly rideStatus?: string;
  readonly payment: RidePaymentSnapshot | null | undefined;
}): ReceiptPaymentView {
  if (isNonCompletedCash(input.rideStatus, input.payment)) {
    return {
      visible: false,
      status: '',
      failed: false,
      canConfirm: false,
    };
  }
  const copy = paymentStatusCopy(input.payment);
  const methodLabel = paymentMethodLabel(input.payment?.methodType);
  const canConfirm = isCompletedCashPending(input.rideStatus, input.payment);
  return {
    visible: true,
    ...(methodLabel ? { methodLabel } : {}),
    status: copy.status,
    ...(copy.failure ? { failure: copy.failure } : {}),
    failed: copy.failed,
    canConfirm,
    ...(canConfirm ? { supportingCopy: COMPLETED_CASH_PENDING_COPY } : {}),
  };
}
