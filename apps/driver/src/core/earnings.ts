import type { EarningsSnapshot } from './receipt';
import { earningsFrom } from './receipt';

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
