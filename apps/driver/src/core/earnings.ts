import { asRecord, optionalNumber, optionalString } from './model';

/** Earnings amounts are INTEGER CENTS with API currency. Never serialize major units. */

export interface CashEarningsSnapshot {
  readonly currency: string;
  readonly pendingCents: number;
  readonly confirmedCents: number;
  readonly totalCents: number;
}

export interface EarningsSnapshot {
  readonly currency?: string;
  readonly todayCents?: number;
  readonly availableCents?: number;
  readonly monthTotalCents?: number;
  readonly monthTrips?: number;
  readonly completedTrips?: number;
  /**
   * Complete, consistent server cash split. Present only when all three cash
   * fields are non-negative safe integers, total === pending + confirmed, and
   * the API currency is present; partial/malformed sets are omitted (never
   * synthesized as zeros).
   */
  readonly cash?: CashEarningsSnapshot;
}

export const CASH_EARNINGS_SUPPORTING_COPY =
  'Pay the driver directly. The app only records that payment was received.';
export const CASH_EARNINGS_PAID_NOTE = 'Paid directly — not part of Available/withdrawable.';

function nonNegativeSafeInteger(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
    ? value
    : undefined;
}

function earningsRecord(value: unknown): Record<string, unknown> {
  const root = asRecord(value) ?? {};
  return asRecord(root.earnings) ?? {};
}

/**
 * Strict, all-or-nothing Cash earnings parsing:
 * - every cash field must be a non-negative safe integer (no decimals/strings/negatives);
 * - currency must be a non-empty string;
 * - cash_total_cents must equal cash_pending_cents + cash_confirmed_cents;
 * - an omitted or incomplete set returns undefined (the UI hides the Cash section).
 */
export function cashEarningsFrom(value: unknown): CashEarningsSnapshot | undefined {
  const earnings = earningsRecord(value);
  const currency = optionalString(earnings.currency)?.trim();
  if (!currency) return undefined;
  const pendingCents = nonNegativeSafeInteger(earnings.cash_pending_cents);
  const confirmedCents = nonNegativeSafeInteger(earnings.cash_confirmed_cents);
  const totalCents = nonNegativeSafeInteger(earnings.cash_total_cents);
  if (pendingCents === undefined || confirmedCents === undefined || totalCents === undefined) {
    return undefined;
  }
  const sum = pendingCents + confirmedCents;
  if (!Number.isSafeInteger(sum) || sum !== totalCents) return undefined;
  return { currency, pendingCents, confirmedCents, totalCents };
}

export function hasCashEarnings(snapshot: EarningsSnapshot | null | undefined): boolean {
  return snapshot?.cash !== undefined;
}

export function earningsFrom(value: unknown): EarningsSnapshot {
  const earnings = earningsRecord(value);
  const cash = cashEarningsFrom(value);
  return {
    currency: optionalString(earnings.currency),
    todayCents: optionalNumber(earnings.today_cents),
    availableCents: optionalNumber(earnings.available_cents),
    monthTotalCents: optionalNumber(earnings.month_total_cents),
    monthTrips: optionalNumber(earnings.month_trips),
    completedTrips: optionalNumber(earnings.completed_trips),
    ...(cash !== undefined ? { cash } : {}),
  };
}

/** Withdraw is offered only for a positive available balance from the API ledger. */
export function withdrawableCents(availableCents: number | undefined): number {
  return typeof availableCents === 'number' && Number.isFinite(availableCents) && availableCents > 0
    ? availableCents
    : 0;
}

/** One idempotency key per confirmation attempt; retries of that attempt reuse it. */
export function newWithdrawKey(): string {
  const maybeCrypto = globalThis.crypto as { randomUUID?: () => string } | undefined;
  if (maybeCrypto && typeof maybeCrypto.randomUUID === 'function') {
    return `withdraw-${maybeCrypto.randomUUID()}`;
  }
  return `withdraw-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

/** A withdrawal response carries the updated ledger summary; parse it like GET earnings. */
export function earningsAfterWithdrawal(value: unknown): EarningsSnapshot {
  return earningsFrom(value);
}
