import { toApiFailure } from '@poc/core';
import { publicMessage } from '../../core/errors';
import { formatRideMinor } from '../../core/honesty';
import { parseRideResponse } from '../../core/model';
import {
  paymentStatusFromRide,
  type ReceiptSnapshot,
  type RidePaymentSnapshot,
} from '../../core/receipt';

export const PAYMENT_TOTAL_UNAVAILABLE_MESSAGE = 'Trip total unavailable.';
export const PAYMENT_CONFIRM_UNVERIFIED_MESSAGE = 'Payment confirmation could not be verified.';

/**
 * Resolve the Payment Received window total from the authoritative receipt.
 * Missing/invalid total/currency/exponent never fabricates an amount.
 */
export function receiptTotalLabel(
  receipt: ReceiptSnapshot | null | undefined,
): string | undefined {
  if (!receipt) return undefined;
  const { totalMinor, currency, minorUnitExponent } = receipt;
  if (
    totalMinor === undefined
    || !Number.isSafeInteger(totalMinor)
    || totalMinor < 0
    || typeof currency !== 'string'
    || currency.trim().length === 0
    || minorUnitExponent === undefined
    || !Number.isInteger(minorUnitExponent)
    || minorUnitExponent < 0
  ) {
    return undefined;
  }
  try {
    const formatted = formatRideMinor(totalMinor, currency, minorUnitExponent);
    return formatted === 'Amount unavailable' ? undefined : formatted;
  } catch {
    return undefined;
  }
}

export type PaymentConfirmFailureKind = 'conflict' | 'unavailable' | 'retryable' | 'nonRetryable';

export interface PaymentConfirmFailure {
  readonly kind: PaymentConfirmFailureKind;
  readonly message: string;
  readonly retryable: boolean;
}

/**
 * Confirm-error matrix: 409 conflict and 404 unavailable reconcile/close
 * without retry; network/429/5xx keep the exact idempotency key for inline
 * Retry; other failures are non-retryable public errors.
 */
export function classifyPaymentConfirmFailure(error: unknown): PaymentConfirmFailure {
  const failure = toApiFailure(error);
  if (failure.status === 409) {
    return { kind: 'conflict', message: failure.message, retryable: false };
  }
  if (failure.status === 404) {
    return { kind: 'unavailable', message: failure.message, retryable: false };
  }
  const retryable = failure.retryable || failure.status === 429 || failure.status >= 500;
  return {
    kind: retryable ? 'retryable' : 'nonRetryable',
    message: failure.message,
    retryable,
  };
}

export interface PaymentConfirmDeps {
  readonly confirmReceived: (
    rideId: string,
    idempotencyKey: string,
    expectedVersion?: number,
  ) => Promise<unknown>;
  readonly isCurrent: () => boolean;
}

export interface PaymentConfirmAttempt {
  readonly rideId: string;
  readonly idempotencyKey: string;
  readonly expectedVersion?: number;
}

export type PaymentConfirmOutcome =
  | { readonly kind: 'ignored' }
  | {
    readonly kind: 'confirmed';
    readonly ride: NonNullable<ReturnType<typeof parseRideResponse>>;
    readonly payment: RidePaymentSnapshot;
  }
  | { readonly kind: 'conflict'; readonly message: string }
  | { readonly kind: 'unavailable'; readonly message: string }
  | { readonly kind: 'error'; readonly message: string; readonly retryable: boolean };

/**
 * One explicit POST per confirm press with the controller-issued key. No
 * automatic retry and no fake confirmed state: only a parseable authoritative
 * response for the same ride proving paid Cash succeeds.
 */
export async function submitPaymentConfirm(
  deps: PaymentConfirmDeps,
  attempt: PaymentConfirmAttempt,
): Promise<PaymentConfirmOutcome> {
  if (!deps.isCurrent()) return { kind: 'ignored' };
  try {
    const response = await deps.confirmReceived(
      attempt.rideId,
      attempt.idempotencyKey,
      attempt.expectedVersion,
    );
    if (!deps.isCurrent()) return { kind: 'ignored' };
    const ride = parseRideResponse(response);
    const payment = paymentStatusFromRide(response);
    if (
      !ride
      || ride.id !== attempt.rideId
      || payment.status !== 'paid'
      || payment.methodType !== 'cash'
    ) {
      return {
        kind: 'error',
        message: PAYMENT_CONFIRM_UNVERIFIED_MESSAGE,
        retryable: true,
      };
    }
    return { kind: 'confirmed', ride, payment };
  } catch (cause) {
    if (!deps.isCurrent()) return { kind: 'ignored' };
    const failure = classifyPaymentConfirmFailure(cause);
    if (failure.kind === 'conflict') {
      return { kind: 'conflict', message: failure.message };
    }
    if (failure.kind === 'unavailable') {
      return { kind: 'unavailable', message: failure.message };
    }
    return { kind: 'error', message: failure.message, retryable: failure.retryable };
  }
}

/**
 * Run post-confirm refreshes independently so a partial failure preserves the
 * authoritative paid snapshot (never reverts or duplicates the POST) and
 * surfaces the failed refresh message separately.
 */
export async function runPaymentConfirmRefreshes(
  refreshes: readonly (() => Promise<void>)[],
): Promise<readonly string[]> {
  const results = await Promise.allSettled(
    refreshes.map((refresh) => Promise.resolve().then(refresh)),
  );
  const failures: string[] = [];
  for (const result of results) {
    if (result.status === 'rejected') {
      failures.push(publicMessage(result.reason));
    }
  }
  return failures;
}
