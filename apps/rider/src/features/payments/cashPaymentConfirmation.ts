import { toApiFailure } from '@poc/core';
import {
  formatMinor,
  type HandlerRideReceiptResponse,
  type ModelRide,
  type ModelRideStop,
} from '@ride-hailing/api-client';
import {
  parseCashPaymentReportedAt,
  parsePaymentMethodType,
  paymentStatusFromRide,
} from './payments';

/** Locked rider Cash payment-confirmation copy. */
export const CASH_CONFIRM_TITLE = 'Did you already pay?';
export const CASH_CONFIRM_CONTEXT = 'Cash · Pay the driver directly.';
export const CASH_CONFIRM_ACTION_LABEL = 'Yes, I paid';
export const CASH_CONFIRM_BUSY_LABEL = 'Reporting…';
export const CASH_CONFIRM_NOT_NOW_LABEL = 'Not now';
export const CASH_CONFIRM_MANUAL_LABEL = 'Did you pay the driver?';
export const CASH_CONFIRM_REPORTED_LINE =
  'You reported paying the driver — waiting for driver confirmation.';
export const CASH_CONFIRM_TRIP_TOTAL_LABEL = 'Trip total';
export const CASH_CONFIRM_LOADING_TOTAL_LABEL = 'Loading total…';
export const CASH_CONFIRM_RETRY_LABEL = 'Retry';
export const CASH_CONFIRM_TOTAL_UNAVAILABLE_MESSAGE = 'Trip total unavailable.';
export const CASH_CONFIRM_UNVERIFIED_MESSAGE = 'Payment report could not be verified.';

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export interface CashConfirmationEligibility {
  /** Show the modal prompt for this authoritative snapshot. */
  readonly eligible: boolean;
  /** The server recorded the rider's advisory report. */
  readonly reported: boolean;
  /** The receipt keeps a manual `Did you pay the driver?` action. */
  readonly manualAction: boolean;
  /** The assigned driver confirmed Cash settlement. */
  readonly paid: boolean;
}

/**
 * Strict eligibility from an authoritative ride snapshot:
 * completed + Cash + pending + not already reported. Missing/invalid method
 * types, paid, card/wallet, active, cancelled and unknown rides never qualify.
 */
export function cashPaymentConfirmationEligibility(
  ride: unknown,
  statusOverride?: string,
): CashConfirmationEligibility {
  if (!isPlainRecord(ride)) {
    return { eligible: false, reported: false, manualAction: false, paid: false };
  }
  const rideId = nonEmptyString(ride.id);
  const status = nonEmptyString(statusOverride) ?? nonEmptyString(ride.status);
  const method = parsePaymentMethodType(ride.payment_method_type);
  const paymentStatus = ride.payment_status;
  const reported = parseCashPaymentReportedAt(ride.cash_payment_reported_at) !== undefined;
  const completed = status === 'completed';
  const cash = method === 'cash';
  const pending = paymentStatus === 'pending';
  const paid = completed && cash && paymentStatus === 'paid';
  const eligible = rideId !== undefined && completed && cash && pending && !reported;
  return {
    eligible,
    reported,
    manualAction: eligible,
    paid,
  };
}

export function isCashPaymentConfirmationEligible(
  ride: unknown,
  statusOverride?: string,
): boolean {
  return cashPaymentConfirmationEligibility(ride, statusOverride).eligible;
}

const RECEIPT_CURRENCY = /^[A-Za-z]{3}$/;

/**
 * Resolve the prompt total only from the already-loaded authoritative receipt.
 * Missing/invalid amounts never fabricate a total.
 */
export function cashConfirmationReceiptTotalLabel(
  receipt: HandlerRideReceiptResponse | null | undefined,
): string | undefined {
  if (!isPlainRecord(receipt)) return undefined;
  const payload = receipt.receipt;
  if (!isPlainRecord(payload)) return undefined;
  const breakdown = payload.breakdown;
  if (!isPlainRecord(breakdown)) return undefined;
  const minor = breakdown.grand_total_minor;
  const currencyRaw = typeof breakdown.currency === 'string' ? breakdown.currency.trim() : '';
  const exponent = breakdown.minor_unit_exponent;
  if (
    typeof minor !== 'number'
    || !Number.isSafeInteger(minor)
    || minor < 0
    || !RECEIPT_CURRENCY.test(currencyRaw)
    || typeof exponent !== 'number'
    || !Number.isInteger(exponent)
    || exponent < 0
  ) {
    return undefined;
  }
  try {
    return formatMinor(minor, currencyRaw, exponent);
  } catch {
    return undefined;
  }
}

export type CashReportFailureKind = 'conflict' | 'unavailable' | 'retryable' | 'nonRetryable';

export interface CashReportFailure {
  readonly kind: CashReportFailureKind;
  readonly message: string;
  readonly retryable: boolean;
}

/**
 * Report-error matrix: 409 conflict and 404 unavailable reconcile without
 * retry; network/429/5xx keep the exact idempotency key for inline Retry;
 * other failures are non-retryable public errors.
 */
export function classifyCashReportFailure(error: unknown): CashReportFailure {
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

export interface CashReportDeps {
  readonly reportCashPayment: (
    rideId: string,
    idempotencyKey: string,
    expectedVersion?: number,
  ) => Promise<unknown>;
  readonly isCurrent: () => boolean;
}

export interface CashReportAttempt {
  readonly rideId: string;
  readonly idempotencyKey: string;
  readonly expectedVersion?: number;
}

export type CashReportOutcome =
  | { readonly kind: 'ignored' }
  | {
    readonly kind: 'reported';
    readonly ride: ModelRide;
    readonly stops?: readonly ModelRideStop[];
    readonly reportedAt: string;
  }
  | { readonly kind: 'conflict'; readonly message: string }
  | { readonly kind: 'unavailable'; readonly message: string }
  | { readonly kind: 'error'; readonly message: string; readonly retryable: boolean };

function reportedRideFromResponse(
  response: unknown,
): { readonly ride: ModelRide; readonly stops?: readonly ModelRideStop[]; readonly reportedAt: string } | undefined {
  if (!isPlainRecord(response)) return undefined;
  const ride = response.ride;
  if (!isPlainRecord(ride)) return undefined;
  const reportedAt = parseCashPaymentReportedAt(ride.cash_payment_reported_at);
  if (reportedAt === undefined) return undefined;
  const stops = Array.isArray(response.stops)
    ? response.stops as readonly ModelRideStop[]
    : undefined;
  return {
    ride: ride as unknown as ModelRide,
    reportedAt,
    ...(stops !== undefined ? { stops } : {}),
  };
}

/**
 * One explicit POST per report press with the controller-issued key. No
 * automatic retry and no fake paid/reported state: only a parseable
 * authoritative response for the same ride carrying `cash_payment_reported_at`
 * succeeds. Payment status stays whatever the API reports (pending stays
 * pending until the driver confirms receipt).
 */
export async function submitCashPaymentReport(
  deps: CashReportDeps,
  attempt: CashReportAttempt,
): Promise<CashReportOutcome> {
  if (!deps.isCurrent()) return { kind: 'ignored' };
  try {
    const response = await deps.reportCashPayment(
      attempt.rideId,
      attempt.idempotencyKey,
      attempt.expectedVersion,
    );
    if (!deps.isCurrent()) return { kind: 'ignored' };
    const parsed = reportedRideFromResponse(response);
    if (
      parsed === undefined
      || parsed.ride.id !== attempt.rideId
      || parsePaymentMethodType(parsed.ride.payment_method_type) !== 'cash'
    ) {
      return {
        kind: 'error',
        message: CASH_CONFIRM_UNVERIFIED_MESSAGE,
        retryable: true,
      };
    }
    return {
      kind: 'reported',
      ride: parsed.ride,
      reportedAt: parsed.reportedAt,
      ...(parsed.stops !== undefined ? { stops: parsed.stops } : {}),
    };
  } catch (cause) {
    if (!deps.isCurrent()) return { kind: 'ignored' };
    const failure = classifyCashReportFailure(cause);
    if (failure.kind === 'conflict') {
      return { kind: 'conflict', message: failure.message };
    }
    if (failure.kind === 'unavailable') {
      return { kind: 'unavailable', message: failure.message };
    }
    return { kind: 'error', message: failure.message, retryable: failure.retryable };
  }
}

export type CashConfirmPromptStatus = 'unseen' | 'prompted' | 'dismissed' | 'reported' | 'paid';

export type CashConfirmTotalState =
  | { readonly status: 'loading' }
  | { readonly status: 'ready'; readonly total: string }
  | { readonly status: 'error'; readonly message: string };

export interface CashPaymentConfirmationWindowState {
  readonly open: true;
  readonly accountKey: string;
  readonly rideId: string;
  readonly source: 'auto' | 'manual';
  readonly promptStatus: CashConfirmPromptStatus;
  readonly total: CashConfirmTotalState;
  readonly busy: boolean;
  readonly error?: string;
  readonly errorRetryable: boolean;
  readonly locked: boolean;
  readonly idempotencyKey?: string;
  readonly expectedVersion?: number;
}

export interface CashReportIntent {
  readonly accountKey: string;
  readonly rideId: string;
  readonly idempotencyKey: string;
  readonly expectedVersion?: number;
}

export interface CashPaymentConfirmationControllerOptions {
  /** Injectable key source for tests; defaults to a unique generated key. */
  readonly newKey?: () => string;
}

interface PromptEntry {
  promptStatus: CashConfirmPromptStatus;
  window?: MutableCashWindowState;
}

type MutableCashWindowState = {
  -readonly [K in keyof CashPaymentConfirmationWindowState]: CashPaymentConfirmationWindowState[K];
};

function keyFor(accountKey: string, rideId: string): string {
  return `${accountKey}\u0000${rideId}`;
}

function validKeyPart(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function normalizeTotal(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function cloneTotal(total: CashConfirmTotalState): CashConfirmTotalState {
  return total.status === 'error'
    ? { status: 'error', message: total.message }
    : total.status === 'ready'
      ? { status: 'ready', total: total.total }
      : { status: 'loading' };
}

function cloneWindow(
  window: MutableCashWindowState | undefined,
): CashPaymentConfirmationWindowState | undefined {
  if (!window) return undefined;
  return {
    ...window,
    total: cloneTotal(window.total),
  };
}

export function createCashConfirmationKey(): string {
  const maybeCrypto = globalThis.crypto as { randomUUID?: () => string } | undefined;
  if (maybeCrypto && typeof maybeCrypto.randomUUID === 'function') {
    return `cash-payment-report-${maybeCrypto.randomUUID()}`;
  }
  return `cash-payment-report-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

function initialStateFor(total: string | undefined): CashConfirmTotalState {
  const normalized = normalizeTotal(total);
  return normalized !== undefined
    ? { status: 'ready', total: normalized }
    : { status: 'loading' };
}

export class CashPaymentConfirmationController {
  private readonly entries = new Map<string, PromptEntry>();
  private activeKey: string | undefined;
  private readonly newKey: () => string;

  constructor(options: CashPaymentConfirmationControllerOptions = {}) {
    this.newKey = options.newKey ?? createCashConfirmationKey;
  }

  getPromptStatus(accountKey: string, rideId: string): CashConfirmPromptStatus {
    if (!validKeyPart(accountKey) || !validKeyPart(rideId)) return 'unseen';
    return this.entries.get(keyFor(accountKey, rideId))?.promptStatus ?? 'unseen';
  }

  getWindowFor(
    accountKey: string,
    rideId: string,
  ): CashPaymentConfirmationWindowState | undefined {
    if (!validKeyPart(accountKey) || !validKeyPart(rideId)) return undefined;
    const key = keyFor(accountKey, rideId);
    if (this.activeKey !== key) return undefined;
    return cloneWindow(this.entries.get(key)?.window);
  }

  getActiveWindow(): CashPaymentConfirmationWindowState | undefined {
    if (this.activeKey === undefined) return undefined;
    return cloneWindow(this.entries.get(this.activeKey)?.window);
  }

  /**
   * Automatic prompt: only once per completed ride per authenticated session,
   * only for an eligible completed Cash pending ride, and never while another
   * window is open. An unavailable total starts in the shared loading state
   * and is resolved from the already-loaded receipt.
   */
  autoPrompt(input: {
    readonly accountKey: string;
    readonly rideId: string;
    readonly eligible: boolean;
    readonly total?: string | undefined;
    readonly expectedVersion?: number;
  }): boolean {
    const { accountKey, rideId } = input;
    if (!validKeyPart(accountKey) || !validKeyPart(rideId)) return false;
    if (this.activeKey !== undefined) return false;
    if (!input.eligible) return false;
    const key = keyFor(accountKey, rideId);
    const entry = this.entryFor(key);
    if (entry.promptStatus !== 'unseen') return false;
    entry.promptStatus = 'prompted';
    entry.window = {
      open: true,
      accountKey,
      rideId,
      source: 'auto',
      promptStatus: 'prompted',
      total: initialStateFor(input.total),
      busy: false,
      errorRetryable: false,
      locked: false,
      ...(input.expectedVersion !== undefined ? { expectedVersion: input.expectedVersion } : {}),
    };
    this.activeKey = key;
    return true;
  }

  /**
   * Manual reopen from the receipt: allowed while pending/unreported in any
   * session; blocked after reported or paid. Duplicate opens stay on the
   * current window so an in-flight/errored window is not reset.
   */
  openManual(input: {
    readonly accountKey: string;
    readonly rideId: string;
    readonly total?: string | undefined;
    readonly expectedVersion?: number;
  }): boolean {
    const { accountKey, rideId } = input;
    if (!validKeyPart(accountKey) || !validKeyPart(rideId)) return false;
    if (this.activeKey !== undefined) return false;
    const key = keyFor(accountKey, rideId);
    const entry = this.entryFor(key);
    if (entry.promptStatus === 'reported' || entry.promptStatus === 'paid') return false;
    entry.promptStatus = 'prompted';
    entry.window = {
      open: true,
      accountKey,
      rideId,
      source: 'manual',
      promptStatus: 'prompted',
      total: initialStateFor(input.total),
      busy: false,
      errorRetryable: false,
      locked: false,
      ...(input.expectedVersion !== undefined ? { expectedVersion: input.expectedVersion } : {}),
    };
    this.activeKey = key;
    return true;
  }

  beginTotalLoad(accountKey: string, rideId: string): boolean {
    const window = this.activeFor(accountKey, rideId);
    if (!window) return false;
    window.total = { status: 'loading' };
    return true;
  }

  totalResolved(accountKey: string, rideId: string, total: string | undefined): boolean {
    const window = this.activeFor(accountKey, rideId);
    if (!window) return false;
    const normalized = normalizeTotal(total);
    if (normalized === undefined) return false;
    window.total = { status: 'ready', total: normalized };
    return true;
  }

  totalFailed(accountKey: string, rideId: string, message: string): boolean {
    const window = this.activeFor(accountKey, rideId);
    if (!window) return false;
    window.total = { status: 'error', message };
    return true;
  }

  /** First explicit report press (and primary repeat after a retryable failure). */
  beginReport(accountKey: string, rideId: string): CashReportIntent | undefined {
    const window = this.activeFor(accountKey, rideId);
    if (!window) return undefined;
    if (window.busy || window.locked) return undefined;
    if (window.promptStatus === 'reported' || window.promptStatus === 'paid') return undefined;
    if (!this.totalReady(window)) return undefined;
    let key = window.idempotencyKey;
    if (key === undefined || key.trim().length === 0) {
      const generated = typeof this.newKey === 'function' ? this.newKey() : '';
      key = typeof generated === 'string' ? generated.trim() : '';
      if (key.length === 0) return undefined;
      window.idempotencyKey = key;
    }
    window.busy = true;
    window.error = undefined;
    window.errorRetryable = false;
    return {
      accountKey,
      rideId,
      idempotencyKey: key,
      ...(window.expectedVersion !== undefined ? { expectedVersion: window.expectedVersion } : {}),
    };
  }

  /** Inline Retry after a retryable failure reuses the exact same key. */
  retryReport(accountKey: string, rideId: string): CashReportIntent | undefined {
    const window = this.activeFor(accountKey, rideId);
    if (!window) return undefined;
    if (window.busy || window.locked) return undefined;
    if (!this.totalReady(window)) return undefined;
    if (window.error === undefined || !window.errorRetryable) return undefined;
    const key = window.idempotencyKey;
    if (key === undefined || key.trim().length === 0) return undefined;
    window.busy = true;
    window.error = undefined;
    window.errorRetryable = false;
    return {
      accountKey,
      rideId,
      idempotencyKey: key,
      ...(window.expectedVersion !== undefined ? { expectedVersion: window.expectedVersion } : {}),
    };
  }

  reportFailed(
    accountKey: string,
    rideId: string,
    failure: { readonly message: string; readonly retryable: boolean },
  ): boolean {
    const window = this.activeFor(accountKey, rideId);
    if (!window) return false;
    window.busy = false;
    window.error = failure.message;
    window.errorRetryable = failure.retryable;
    if (!failure.retryable) {
      // Non-retryable generic failures cannot be retried inline; keep the
      // public error visible and allow Not now/close.
      window.idempotencyKey = undefined;
      window.locked = true;
    }
    return true;
  }

  reportSucceeded(accountKey: string, rideId: string): boolean {
    const key = keyFor(accountKey, rideId);
    if (this.activeKey !== key) return false;
    const entry = this.entries.get(key);
    if (!entry) return false;
    entry.promptStatus = 'reported';
    entry.window = undefined;
    this.activeKey = undefined;
    return true;
  }

  /**
   * Authoritative payment settled/reported outside this window: close any open
   * window and permanently block reopening for this session.
   */
  markReported(accountKey: string, rideId: string): boolean {
    return this.markTerminal(accountKey, rideId, 'reported', true);
  }

  markPaid(accountKey: string, rideId: string): boolean {
    return this.markTerminal(accountKey, rideId, 'paid', true);
  }

  /** 409 conflict: reconcile authoritative state, close, stop action. */
  reconcileConflict(accountKey: string, rideId: string): boolean {
    return this.reconcile(accountKey, rideId);
  }

  /** 404 ride unavailable: close and stop action without retry. */
  reconcileUnavailable(accountKey: string, rideId: string): boolean {
    return this.reconcile(accountKey, rideId);
  }

  /** Not now / close / Escape / backdrop / back; blocked while busy. */
  dismiss(accountKey: string, rideId: string): boolean {
    const key = keyFor(accountKey, rideId);
    const entry = this.entries.get(key);
    if (this.activeKey !== key || !entry?.window) return false;
    if (entry.window.busy) return false;
    entry.window = undefined;
    if (entry.promptStatus === 'prompted') entry.promptStatus = 'dismissed';
    this.activeKey = undefined;
    return true;
  }

  /** Close an active window whose ride is no longer eligible (e.g. cancelled). */
  closeIneligible(accountKey: string, rideId: string): boolean {
    const key = keyFor(accountKey, rideId);
    const entry = this.entries.get(key);
    if (this.activeKey !== key || !entry?.window) return false;
    entry.window = undefined;
    if (entry.promptStatus === 'prompted') entry.promptStatus = 'dismissed';
    this.activeKey = undefined;
    return true;
  }

  /** Done on the completed receipt retires the ride so reconnect cannot re-prompt. */
  retireRide(accountKey: string, rideId: string): void {
    if (!validKeyPart(accountKey) || !validKeyPart(rideId)) return;
    const key = keyFor(accountKey, rideId);
    const entry = this.entries.get(key);
    if (this.activeKey === key) this.activeKey = undefined;
    if (!entry) {
      this.entries.set(key, { promptStatus: 'dismissed' });
      return;
    }
    entry.window = undefined;
    if (entry.promptStatus === 'unseen' || entry.promptStatus === 'prompted') {
      entry.promptStatus = 'dismissed';
    }
  }

  /** Local reset removing a ride's prompt state entirely. */
  resetRide(accountKey: string, rideId: string): void {
    if (!validKeyPart(accountKey) || !validKeyPart(rideId)) return;
    const key = keyFor(accountKey, rideId);
    if (this.activeKey === key) this.activeKey = undefined;
    this.entries.delete(key);
  }

  /** Sign-out / session expiry / account switch reset. */
  resetSession(): void {
    this.entries.clear();
    this.activeKey = undefined;
  }

  resetAccount(accountKey: string): void {
    for (const key of [...this.entries.keys()]) {
      if (key.startsWith(`${accountKey}\u0000`)) {
        this.entries.delete(key);
        if (this.activeKey === key) this.activeKey = undefined;
      }
    }
  }

  private entryFor(key: string): PromptEntry {
    let entry = this.entries.get(key);
    if (!entry) {
      entry = { promptStatus: 'unseen' };
      this.entries.set(key, entry);
    }
    return entry;
  }

  private activeFor(
    accountKey: string,
    rideId: string,
  ): MutableCashWindowState | undefined {
    if (!validKeyPart(accountKey) || !validKeyPart(rideId)) return undefined;
    const key = keyFor(accountKey, rideId);
    if (this.activeKey !== key) return undefined;
    return this.entries.get(key)?.window;
  }

  private totalReady(window: CashPaymentConfirmationWindowState): boolean {
    return window.total.status === 'ready' && window.total.total.trim().length > 0;
  }

  private reconcile(accountKey: string, rideId: string): boolean {
    const key = keyFor(accountKey, rideId);
    if (!validKeyPart(accountKey) || !validKeyPart(rideId)) return false;
    const entry = this.entries.get(key);
    if (!entry?.window || this.activeKey !== key) return false;
    entry.window = undefined;
    if (entry.promptStatus === 'prompted') entry.promptStatus = 'dismissed';
    this.activeKey = undefined;
    return true;
  }

  private markTerminal(
    accountKey: string,
    rideId: string,
    status: 'reported' | 'paid',
    changed: boolean,
  ): boolean {
    if (!validKeyPart(accountKey) || !validKeyPart(rideId)) return false;
    const key = keyFor(accountKey, rideId);
    const entry = this.entryFor(key);
    let didChange = false;
    if (entry.promptStatus !== status) {
      entry.promptStatus = status;
      didChange = true;
    }
    if (entry.window !== undefined) {
      entry.window = undefined;
      didChange = true;
    }
    if (this.activeKey === key) {
      this.activeKey = undefined;
      didChange = true;
    }
    return changed && didChange;
  }
}

export function createCashPaymentConfirmationController(
  options: CashPaymentConfirmationControllerOptions = {},
): CashPaymentConfirmationController {
  return new CashPaymentConfirmationController(options);
}

/** Re-exported helper so the UI never parses the report flag itself. */
export function cashPaymentReportedAt(ride: unknown): string | undefined {
  if (!isPlainRecord(ride)) return undefined;
  return parseCashPaymentReportedAt(ride.cash_payment_reported_at);
}

/** Payment snapshot helper used by the report mutation (keeps API status). */
export function cashReportPaymentSnapshot(response: unknown) {
  return paymentStatusFromRide(response);
}
