/**
 * Pure in-memory Payment Received prompt/confirm controller keyed by
 * `(accountKey, rideId)`. Owns prompt lifecycle (unseen/prompted/dismissed/
 * confirmed), window total loading states, single-flight confirm and the
 * per-attempt idempotency key lifecycle. No network/React dependencies.
 */

export type PaymentPromptStatus = 'unseen' | 'prompted' | 'dismissed' | 'confirmed';

export type PaymentTotalState =
  | { readonly status: 'loading' }
  | { readonly status: 'ready'; readonly total: string }
  | { readonly status: 'error'; readonly message: string };

export interface PaymentReceivedWindowState {
  readonly open: true;
  readonly accountKey: string;
  readonly rideId: string;
  readonly source: 'auto' | 'manual';
  readonly promptStatus: PaymentPromptStatus;
  readonly total: PaymentTotalState;
  readonly busy: boolean;
  readonly error?: string;
  readonly errorRetryable: boolean;
  readonly locked: boolean;
  readonly idempotencyKey?: string;
}

export interface PaymentConfirmIntent {
  readonly accountKey: string;
  readonly rideId: string;
  readonly idempotencyKey: string;
}

export interface PaymentReceivedNotice {
  readonly accountKey: string;
  readonly rideId: string;
  readonly kind: 'conflict' | 'unavailable';
  readonly message?: string;
}

export interface PaymentReceivedControllerOptions {
  /** Injectable key source for tests; defaults to a UUID-based key. */
  readonly newKey?: () => string;
}

interface PromptEntry {
  promptStatus: PaymentPromptStatus;
  window?: MutablePaymentReceivedWindowState;
}

type MutablePaymentReceivedWindowState = {
  -readonly [K in keyof PaymentReceivedWindowState]: PaymentReceivedWindowState[K];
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

function cloneTotal(total: PaymentTotalState): PaymentTotalState {
  return total.status === 'error'
    ? { status: 'error', message: total.message }
    : total.status === 'ready'
      ? { status: 'ready', total: total.total }
      : { status: 'loading' };
}

function cloneWindow(window: MutablePaymentReceivedWindowState | undefined): PaymentReceivedWindowState | undefined {
  if (!window) return undefined;
  return {
    ...window,
    total: cloneTotal(window.total),
  };
}

export function createPaymentReceivedKey(): string {
  const maybeCrypto = globalThis.crypto as { randomUUID?: () => string } | undefined;
  if (maybeCrypto && typeof maybeCrypto.randomUUID === 'function') {
    return `payment-received-${maybeCrypto.randomUUID()}`;
  }
  return `payment-received-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

export class PaymentReceivedController {
  private readonly entries = new Map<string, PromptEntry>();
  private activeKey: string | undefined;
  private notice: PaymentReceivedNotice | undefined;
  private readonly newKey: () => string;

  constructor(options: PaymentReceivedControllerOptions = {}) {
    this.newKey = options.newKey ?? createPaymentReceivedKey;
  }

  getPromptStatus(accountKey: string, rideId: string): PaymentPromptStatus {
    if (!validKeyPart(accountKey) || !validKeyPart(rideId)) return 'unseen';
    return this.entries.get(keyFor(accountKey, rideId))?.promptStatus ?? 'unseen';
  }

  getWindowFor(accountKey: string, rideId: string): PaymentReceivedWindowState | undefined {
    if (!validKeyPart(accountKey) || !validKeyPart(rideId)) return undefined;
    const key = keyFor(accountKey, rideId);
    if (this.activeKey !== key) return undefined;
    return cloneWindow(this.entries.get(key)?.window);
  }

  getActiveWindow(): PaymentReceivedWindowState | undefined {
    if (this.activeKey === undefined) return undefined;
    return cloneWindow(this.entries.get(this.activeKey)?.window);
  }

  getNotice(): PaymentReceivedNotice | undefined {
    return this.notice;
  }

  clearNotice(): void {
    this.notice = undefined;
  }

  /**
   * Automatic prompt: only once (unseen), only for eligible completed pending
   * Cash with a resolved total, and never while another window is open or an
   * in-flight/errored window exists.
   */
  autoPrompt(input: {
    readonly accountKey: string;
    readonly rideId: string;
    readonly eligible: boolean;
    readonly total?: string | undefined;
  }): boolean {
    const accountKey = input.accountKey;
    const rideId = input.rideId;
    if (!validKeyPart(accountKey) || !validKeyPart(rideId)) return false;
    if (this.activeKey !== undefined) return false;
    if (!input.eligible) return false;
    const total = normalizeTotal(input.total);
    if (total === undefined) return false;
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
      total: { status: 'ready', total },
      busy: false,
      errorRetryable: false,
      locked: false,
    };
    this.activeKey = key;
    this.notice = undefined;
    return true;
  }

  /**
   * Manual reopen from receipt/history: allowed after Not now/dismissed (and
   * unseen); never for confirmed payments; duplicate opens stay on the current
   * window so an in-flight/errored window is not reset.
   */
  openManual(input: {
    readonly accountKey: string;
    readonly rideId: string;
    readonly total?: string | undefined;
  }): boolean {
    const accountKey = input.accountKey;
    const rideId = input.rideId;
    if (!validKeyPart(accountKey) || !validKeyPart(rideId)) return false;
    if (this.activeKey !== undefined) return false;
    const key = keyFor(accountKey, rideId);
    const entry = this.entryFor(key);
    if (entry.promptStatus === 'confirmed') return false;
    const total = normalizeTotal(input.total);
    entry.promptStatus = 'prompted';
    entry.window = {
      open: true,
      accountKey,
      rideId,
      source: 'manual',
      promptStatus: 'prompted',
      total: total !== undefined ? { status: 'ready', total } : { status: 'loading' },
      busy: false,
      errorRetryable: false,
      locked: false,
    };
    this.activeKey = key;
    this.notice = undefined;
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

  /** First explicit confirm press (and primary repeat after a retryable failure). */
  beginConfirm(accountKey: string, rideId: string): PaymentConfirmIntent | undefined {
    const window = this.activeFor(accountKey, rideId);
    if (!window) return undefined;
    if (window.busy || window.locked || window.promptStatus === 'confirmed') return undefined;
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
    return { accountKey, rideId, idempotencyKey: key };
  }

  /** Inline Retry after a retryable failure reuses the exact same key. */
  retryConfirm(accountKey: string, rideId: string): PaymentConfirmIntent | undefined {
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
    return { accountKey, rideId, idempotencyKey: key };
  }

  confirmFailed(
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

  confirmSucceeded(accountKey: string, rideId: string): boolean {
    const key = keyFor(accountKey, rideId);
    if (this.activeKey !== key) return false;
    const entry = this.entries.get(key);
    if (!entry) return false;
    entry.promptStatus = 'confirmed';
    entry.window = undefined;
    this.activeKey = undefined;
    this.notice = undefined;
    return true;
  }

  /** 409 non-cash/non-completed: reconcile authoritative state, close, stop action. */
  reconcileConflict(accountKey: string, rideId: string, message?: string): boolean {
    return this.reconcile(accountKey, rideId, 'conflict', message);
  }

  /** 404 ride unavailable: close and stop action without retry. */
  reconcileUnavailable(accountKey: string, rideId: string, message?: string): boolean {
    return this.reconcile(accountKey, rideId, 'unavailable', message);
  }

  /** Not now / close / Escape / backdrop / back; blocked while busy. */
  dismiss(accountKey: string, rideId: string): boolean {
    const key = keyFor(accountKey, rideId);
    const entry = this.entries.get(key);
    if (this.activeKey !== key || !entry?.window) return false;
    if (entry.window.busy) return false;
    entry.window = undefined;
    if (entry.promptStatus !== 'confirmed') entry.promptStatus = 'dismissed';
    this.activeKey = undefined;
    return true;
  }

  /** Done on the completed receipt retires the ride so reconnect cannot re-prompt it. */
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
    if (entry.promptStatus !== 'confirmed') entry.promptStatus = 'dismissed';
  }

  /** Local reset removing a ride's prompt/confirm state entirely. */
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
    this.notice = undefined;
  }

  resetAccount(accountKey: string): void {
    for (const [key, entry] of this.entries) {
      if (entry.window?.accountKey === accountKey || key.startsWith(`${accountKey}\u0000`)) {
        this.entries.delete(key);
        if (this.activeKey === key) this.activeKey = undefined;
      }
    }
    if (this.notice?.accountKey === accountKey) this.notice = undefined;
  }

  private entryFor(key: string): PromptEntry {
    let entry = this.entries.get(key);
    if (!entry) {
      entry = { promptStatus: 'unseen' };
      this.entries.set(key, entry);
    }
    return entry;
  }

  private activeFor(accountKey: string, rideId: string): MutablePaymentReceivedWindowState | undefined {
    if (!validKeyPart(accountKey) || !validKeyPart(rideId)) return undefined;
    const key = keyFor(accountKey, rideId);
    if (this.activeKey !== key) return undefined;
    return this.entries.get(key)?.window;
  }

  private totalReady(window: PaymentReceivedWindowState): boolean {
    return window.total.status === 'ready' && window.total.total.trim().length > 0;
  }

  private reconcile(
    accountKey: string,
    rideId: string,
    kind: 'conflict' | 'unavailable',
    message?: string,
  ): boolean {
    if (!validKeyPart(accountKey) || !validKeyPart(rideId)) return false;
    const key = keyFor(accountKey, rideId);
    const entry = this.entries.get(key);
    if (!entry?.window || this.activeKey !== key) return false;
    entry.window = undefined;
    if (entry.promptStatus !== 'confirmed') entry.promptStatus = 'dismissed';
    this.activeKey = undefined;
    this.notice = {
      accountKey,
      rideId,
      kind,
      ...(message !== undefined ? { message } : {}),
    };
    return true;
  }
}

export function createPaymentReceivedController(
  options: PaymentReceivedControllerOptions = {},
): PaymentReceivedController {
  return new PaymentReceivedController(options);
}
