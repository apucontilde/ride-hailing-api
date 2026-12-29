import { asRecord } from './model';

/** Receipt amounts are INTEGER MINOR UNITS (with currency exponent); earnings are INTEGER CENTS. */

export interface ReceiptSnapshot {
  readonly currency?: string;
  readonly minorUnitExponent?: number;
  readonly totalMinor?: number;
  readonly baseMinor?: number;
  readonly distanceMinor?: number;
  readonly timeMinor?: number;
  readonly surgeMultiplier?: number;
  readonly gradeUpliftPct?: number;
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
  return {
    currency: stringField(breakdown.currency),
    minorUnitExponent: integerField(breakdown.minor_unit_exponent),
    totalMinor: integerField(breakdown.grand_total_minor),
    baseMinor: integerField(breakdown.base_fare_minor),
    distanceMinor: integerField(breakdown.distance_fare_minor),
    timeMinor: integerField(breakdown.time_fare_minor),
    surgeMultiplier: numberField(receipt.surge_multiplier),
    gradeUpliftPct: numberField(receipt.grade_uplift_pct),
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
