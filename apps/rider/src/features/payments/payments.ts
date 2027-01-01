import type {
  HandlerPaymentMethodRequest,
  ModelRide,
  RideUpdatedMessage,
} from '@ride-hailing/api-client';
import {
  expectationFromVersion,
  isConflictFailure,
  parseEntityVersion,
  type ConflictFailureLike,
} from '../consistency/version';

/** Only non-sensitive display metadata is ever kept or rendered. */
export interface RiderPaymentMethodView {
  readonly id: string;
  readonly methodType: string;
  readonly brand: string;
  readonly last4: string;
  readonly expMonth: number | null;
  readonly expYear: number | null;
  readonly createdAt: string;
  readonly isDefault: boolean;
}

export interface PaymentMethodDraft {
  readonly methodType: string;
  readonly brand: string;
  readonly last4: string;
  readonly expMonth: string;
  readonly expYear: string;
}

function cleanString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function optionalInteger(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) ? value : null;
}

/**
 * Project an API payment method onto the safe display fields. Unknown or
 * sensitive keys (PAN/CVV/provider tokens) are never copied into app state.
 */
export function paymentMethodFromApi(value: unknown): RiderPaymentMethodView | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const record = value as Record<string, unknown>;
  const id = cleanString(record.id);
  if (id.length === 0) return undefined;
  return {
    id,
    methodType: cleanString(record.method_type),
    brand: cleanString(record.brand),
    last4: cleanString(record.last4),
    expMonth: optionalInteger(record.exp_month),
    expYear: optionalInteger(record.exp_year),
    createdAt: cleanString(record.created_at),
    // Default is explicit server state: only a strict boolean true counts.
    isDefault: record.is_default === true,
  };
}

export function paymentMethodsFromResponse(response: unknown): RiderPaymentMethodView[] {
  if (typeof response !== 'object' || response === null) return [];
  const list = (response as { payment_methods?: unknown }).payment_methods;
  if (!Array.isArray(list)) return [];
  const methods: RiderPaymentMethodView[] = [];
  for (const item of list) {
    const method = paymentMethodFromApi(item);
    if (method) methods.push(method);
  }
  return methods;
}

function displayToken(value: string): string {
  if (value.length === 0) return value;
  return value.charAt(0).toUpperCase() + value.slice(1);
}

export function paymentMethodTypeLabel(methodType: string): string {
  const normalized = methodType.trim();
  if (normalized.length === 0) return 'Payment method';
  return displayToken(normalized.toLowerCase());
}

/** Formats only API-provided safe metadata into a display label. */
export function paymentMethodLabel(method: RiderPaymentMethodView): string {
  const base = method.brand.length > 0
    ? displayToken(method.brand)
    : paymentMethodTypeLabel(method.methodType);
  const last4 = /^\d{4}$/.test(method.last4) ? method.last4 : '';
  return last4.length > 0 ? `${base} ending in ${last4}` : base;
}

export function paymentMethodDetail(method: RiderPaymentMethodView): string | undefined {
  const parts: string[] = [];
  if (method.methodType.length > 0) parts.push(paymentMethodTypeLabel(method.methodType));
  if (method.expMonth !== null && method.expYear !== null) {
    const month = String(method.expMonth).padStart(2, '0');
    parts.push(`Expires ${month}/${method.expYear}`);
  } else if (method.expMonth !== null) {
    parts.push(`Expires month ${method.expMonth}`);
  } else if (method.expYear !== null) {
    parts.push(`Expires ${method.expYear}`);
  }
  return parts.length > 0 ? parts.join(' · ') : undefined;
}

function integerField(value: string): number | undefined {
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) return undefined;
  const parsed = Number(trimmed);
  return Number.isSafeInteger(parsed) ? parsed : undefined;
}

/**
 * Builds the create body from safe display metadata only. Full card numbers,
 * CVV, and provider secrets are never fields this app accepts or sends.
 */
export function paymentMethodRequestBody(draft: PaymentMethodDraft): HandlerPaymentMethodRequest {
  const body: HandlerPaymentMethodRequest = {
    method_type: draft.methodType.trim().toLowerCase(),
  };
  const brand = draft.brand.trim();
  if (brand.length > 0) body.brand = brand;
  const last4 = draft.last4.trim();
  if (last4.length > 0) body.last4 = last4;
  const expMonth = integerField(draft.expMonth);
  if (expMonth !== undefined) body.exp_month = expMonth;
  const expYear = integerField(draft.expYear);
  if (expYear !== undefined) body.exp_year = expYear;
  return body;
}

/** A selected method is sent only while it still exists in the loaded list. */
export function resolveSelectedPaymentMethodId(
  methods: readonly RiderPaymentMethodView[],
  selectedId: string | undefined,
): string | undefined {
  if (typeof selectedId !== 'string' || selectedId.length === 0) return undefined;
  return methods.some((method) => method.id === selectedId) ? selectedId : undefined;
}

/** Payment method types as reported by the API; missing/invalid is `unknown`. */
export type StoredPaymentMethodType = 'cash' | 'card' | 'wallet';
export type PaymentMethodType = StoredPaymentMethodType | 'unknown';

export function validPaymentMethodType(value: unknown): value is StoredPaymentMethodType {
  return value === 'cash' || value === 'card' || value === 'wallet';
}

/** Strict lowercase parsing only: malformed/unknown values never become Cash. */
export function parsePaymentMethodType(value: unknown): PaymentMethodType {
  return validPaymentMethodType(value) ? value : 'unknown';
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function paymentMethodTypeFromRide(ride: unknown): PaymentMethodType {
  return isPlainRecord(ride) ? parsePaymentMethodType(ride.payment_method_type) : 'unknown';
}

export function paymentMethodTypeFromReceiptPayment(payment: unknown): PaymentMethodType {
  return isPlainRecord(payment)
    ? parsePaymentMethodType(payment.payment_method_type)
    : 'unknown';
}

/** Owner-approved rider Cash copy (2026-12-29/30). */
export const CASH_PAYMENT_LABEL = 'Cash';
export const CASH_PAYMENT_SUPPORTING_COPY =
  'Pay the driver directly. The app only records that payment was received.';
export const CASH_PAYMENT_COMPLETED_PENDING_COPY =
  'Pay the driver directly. The driver confirms receipt in their app.';
export const SAVED_PAYMENT_METHOD_FALLBACK_LABEL = 'Saved payment method';
export const PAYMENT_DEFAULT_BADGE_LABEL = 'Default';
export const PAYMENT_RECEIVED_LABEL = 'Payment received';
export const PAID_PAYMENT_LABEL = 'Paid';
export const PENDING_PAYMENT_LABEL = 'Payment pending';
export const FAILED_PAYMENT_LABEL = 'Payment failed';
export const UNKNOWN_PAYMENT_METHOD_LABEL = 'Payment method';
export const UNKNOWN_PAYMENT_STATUS_LABEL = 'Not reported';

export const RIDER_PAYMENT_COPY = {
  cash: {
    label: CASH_PAYMENT_LABEL,
    supporting: CASH_PAYMENT_SUPPORTING_COPY,
    completedPending: CASH_PAYMENT_COMPLETED_PENDING_COPY,
    paidStatus: PAYMENT_RECEIVED_LABEL,
    pendingStatus: PENDING_PAYMENT_LABEL,
    defaultBadge: PAYMENT_DEFAULT_BADGE_LABEL,
  },
  saved: {
    fallbackLabel: SAVED_PAYMENT_METHOD_FALLBACK_LABEL,
    defaultBadge: PAYMENT_DEFAULT_BADGE_LABEL,
  },
  unknown: {
    methodLabel: UNKNOWN_PAYMENT_METHOD_LABEL,
    statusLabel: UNKNOWN_PAYMENT_STATUS_LABEL,
  },
} as const;

const PAYMENT_METHOD_TYPE_LABELS: Readonly<Record<PaymentMethodType, string>> = {
  cash: CASH_PAYMENT_LABEL,
  card: 'Card',
  wallet: 'Wallet',
  unknown: UNKNOWN_PAYMENT_METHOD_LABEL,
};

export function paymentMethodTypeDisplayLabel(methodType: PaymentMethodType): string {
  return PAYMENT_METHOD_TYPE_LABELS[methodType] ?? UNKNOWN_PAYMENT_METHOD_LABEL;
}

/** Display label for a saved/deleted method row (never Cash). */
export function savedPaymentMethodLabel(method: RiderPaymentMethodView | undefined): string {
  return method === undefined ? SAVED_PAYMENT_METHOD_FALLBACK_LABEL : paymentMethodLabel(method);
}

/** The request picker's explicit choice; only `auto` follows the default. */
export type RequestPaymentSelection =
  | { readonly kind: 'auto' }
  | { readonly kind: 'cash' }
  | { readonly kind: 'method'; readonly id: string };

/** @deprecated Transitional union for legacy callers/tests still using `none`. */
export type LegacyRequestPaymentSelection =
  | RequestPaymentSelection
  | { readonly kind: 'none' };

export const AUTO_REQUEST_PAYMENT_SELECTION: RequestPaymentSelection = { kind: 'auto' };
export const CASH_REQUEST_PAYMENT_SELECTION: RequestPaymentSelection = { kind: 'cash' };

/** Explicit payload carried by the confirmation snapshot (exactly one field). */
export type RequestPaymentSubmitPayload =
  | { readonly paymentMethodType: 'cash' }
  | { readonly paymentMethodId: string };

export type ResolvedRequestPayment =
  | {
    readonly kind: 'cash';
    readonly label: typeof CASH_PAYMENT_LABEL;
    readonly detail: string;
    readonly isDefault: boolean;
    readonly submit: { readonly paymentMethodType: 'cash' };
  }
  | {
    readonly kind: 'method';
    readonly id: string;
    readonly label: string;
    readonly detail?: string;
    readonly isDefault: boolean;
    readonly submit: { readonly paymentMethodId: string };
  };

/** The single server-confirmed default, or undefined when the API reports none. */
export function defaultPaymentMethodId(
  methods: readonly RiderPaymentMethodView[],
): string | undefined {
  for (const method of methods) {
    if (method.isDefault === true && method.id.length > 0) return method.id;
  }
  return undefined;
}

export interface RequestPaymentMethodsState {
  readonly methods: readonly RiderPaymentMethodView[];
  readonly loading?: boolean;
  readonly error?: string | undefined;
  readonly status?: 'loading' | 'error' | 'loaded';
}

export interface RequestPaymentResolutionOptions {
  readonly status?: 'loading' | 'error' | 'loaded';
  readonly loading?: boolean;
  readonly error?: string | undefined;
}

function hasSettlementError(error: string | undefined): boolean {
  return typeof error === 'string' && error.trim().length > 0;
}

function requestPaymentMethodsInput(
  methods: readonly RiderPaymentMethodView[] | RequestPaymentMethodsState | null | undefined,
  options?: RequestPaymentResolutionOptions | 'loading' | 'error' | 'loaded',
): { readonly methods: readonly RiderPaymentMethodView[]; readonly settled: boolean } {
  if (methods === null || methods === undefined) return { methods: [], settled: false };
  if (Array.isArray(methods)) {
    const status = typeof options === 'string' ? options : options?.status;
    if (status === 'loading' || status === 'error') return { methods, settled: false };
    if (status === 'loaded') return { methods, settled: true };
    const loading = typeof options === 'object' && options !== null && options.loading === true;
    const error = typeof options === 'object' && options !== null ? options.error : undefined;
    return { methods, settled: !loading && !hasSettlementError(error) };
  }
  const state = methods as RequestPaymentMethodsState;
  if (!Array.isArray(state.methods)) return { methods: [], settled: false };
  if (state.status === 'loading' || state.status === 'error') {
    return { methods: state.methods, settled: false };
  }
  if (state.loading === true || hasSettlementError(state.error)) {
    return { methods: state.methods, settled: false };
  }
  return { methods: state.methods, settled: true };
}

function cashResolution(isDefault: boolean): ResolvedRequestPayment {
  return {
    kind: 'cash',
    label: CASH_PAYMENT_LABEL,
    detail: CASH_PAYMENT_SUPPORTING_COPY,
    isDefault,
    submit: { paymentMethodType: 'cash' },
  };
}

function methodResolution(
  method: RiderPaymentMethodView,
  isDefault: boolean,
): ResolvedRequestPayment {
  const detail = paymentMethodDetail(method);
  return {
    kind: 'method',
    id: method.id,
    label: paymentMethodLabel(method),
    ...(detail !== undefined ? { detail } : {}),
    isDefault,
    submit: { paymentMethodId: method.id },
  };
}

/** Collapses a deleted explicit saved method back to `auto` (explicit Cash persists). */
export function normalizeRequestPaymentSelection(
  selection: RequestPaymentSelection = AUTO_REQUEST_PAYMENT_SELECTION,
  methods: readonly RiderPaymentMethodView[] = [],
): RequestPaymentSelection {
  if (selection.kind !== 'method') return selection;
  const exists = selection.id.length > 0 && methods.some((method) => method.id === selection.id);
  return exists ? selection : AUTO_REQUEST_PAYMENT_SELECTION;
}

/**
 * Resolve the request-screen selection once saved methods have settled:
 * - loading/error/unsettled methods -> undefined (never auto-resolve Cash);
 * - auto: saved default card else Cash;
 * - cash: Cash persists even when a saved default exists;
 * - method(id): kept while it exists, else falls back to auto.
 *
 * Cash's derived `Default` marker only applies when no saved default exists;
 * saved methods carry it only when the server set `is_default === true`.
 */
export function resolveRequestPayment(
  selection: RequestPaymentSelection = AUTO_REQUEST_PAYMENT_SELECTION,
  methods?: readonly RiderPaymentMethodView[] | RequestPaymentMethodsState | null,
  options?: RequestPaymentResolutionOptions | 'loading' | 'error' | 'loaded',
): ResolvedRequestPayment | undefined {
  const input = requestPaymentMethodsInput(methods, options);
  if (!input.settled) return undefined;
  const defaultId = defaultPaymentMethodId(input.methods);
  const hasSavedDefault = defaultId !== undefined;
  const kind = (selection as { readonly kind?: unknown }).kind;
  if (kind === 'none') return undefined;
  if (kind === 'cash') return cashResolution(!hasSavedDefault);
  if (kind === 'method') {
    const id = (selection as { readonly id?: unknown }).id;
    if (typeof id === 'string' && id.length > 0) {
      const method = input.methods.find((candidate) => candidate.id === id);
      if (method !== undefined) {
        return methodResolution(method, method.isDefault === true);
      }
    }
  }
  if (hasSavedDefault) {
    const method = input.methods.find((candidate) => candidate.id === defaultId);
    if (method !== undefined) return methodResolution(method, true);
  }
  return cashResolution(true);
}

/**
 * @deprecated Legacy method-id resolver retained for existing callers/tests;
 * use `resolveRequestPayment` for the explicit Cash-capable selection.
 */
export function resolveRequestPaymentPaymentMethod(
  methods: readonly RiderPaymentMethodView[],
  selection: LegacyRequestPaymentSelection = AUTO_REQUEST_PAYMENT_SELECTION,
): string | undefined {
  if (selection.kind === 'none' || selection.kind === 'cash') return undefined;
  if (selection.kind === 'method') {
    const id = selection.id.length > 0
      && methods.some((method) => method.id === selection.id)
      ? selection.id
      : undefined;
    if (id !== undefined) return id;
  }
  return defaultPaymentMethodId(methods);
}

export type RequestPaymentCreateBody =
  | { readonly payment_method_type: 'cash' }
  | { readonly payment_method_id: string };

/** Explicit create body: Cash has no method id, saved has no method type. */
export function requestPaymentCreateBody(
  resolved: ResolvedRequestPayment,
): RequestPaymentCreateBody {
  if (resolved.kind === 'cash') return { payment_method_type: 'cash' };
  return { payment_method_id: resolved.id };
}

export function requestPaymentCreateBodyFromSubmit(
  submit: RequestPaymentSubmitPayload,
): RequestPaymentCreateBody | undefined {
  if ('paymentMethodType' in submit) {
    return submit.paymentMethodType === 'cash' ? { payment_method_type: 'cash' } : undefined;
  }
  const id = submit.paymentMethodId.trim();
  return id.length > 0 ? { payment_method_id: id } : undefined;
}

/** Conflict retry target for ride payment changes (Cash or saved method id). */
export type RidePaymentChangeTarget =
  | { readonly kind: 'cash' }
  | { readonly kind: 'method'; readonly id: string };

export function paymentChangeTargetFromResolved(
  resolved: ResolvedRequestPayment,
): RidePaymentChangeTarget {
  return resolved.kind === 'cash'
    ? { kind: 'cash' }
    : { kind: 'method', id: resolved.id };
}

export type RidePaymentChangeBody =
  | { readonly payment_method_type: 'cash'; readonly expected_version?: number }
  | { readonly payment_method_id: string; readonly expected_version?: number };

/** Explicit update body with optional guarded expected_version only on the chosen field. */
export function ridePaymentChangeBody(
  target: RidePaymentChangeTarget,
  expectedVersion?: number,
): RidePaymentChangeBody | undefined {
  const expected = expectationFromVersion(expectedVersion);
  if (target.kind === 'cash') {
    return expected !== undefined
      ? { payment_method_type: 'cash', expected_version: expected }
      : { payment_method_type: 'cash' };
  }
  const id = target.id.trim();
  if (id.length === 0) return undefined;
  return expected !== undefined
    ? { payment_method_id: id, expected_version: expected }
    : { payment_method_id: id };
}

export interface RequestPaymentMenuOption {
  readonly kind: 'cash' | 'method';
  readonly id?: string;
  readonly testID: string;
  readonly label: string;
  readonly detail?: string;
  readonly isDefault: boolean;
  readonly selected: boolean;
}

/** Loaded picker rows in order: Cash first, then server-ordered saved methods. */
export function requestPaymentMenuOptions(
  methods: readonly RiderPaymentMethodView[],
  selection: RequestPaymentSelection = AUTO_REQUEST_PAYMENT_SELECTION,
): readonly RequestPaymentMenuOption[] {
  const resolved = resolveRequestPayment(selection, methods);
  const hasSavedDefault = defaultPaymentMethodId(methods) !== undefined;
  const options: RequestPaymentMenuOption[] = [{
    kind: 'cash',
    testID: 'rider-request-payment-option-cash',
    label: CASH_PAYMENT_LABEL,
    detail: CASH_PAYMENT_SUPPORTING_COPY,
    isDefault: !hasSavedDefault,
    selected: resolved?.kind === 'cash',
  }];
  for (const method of methods) {
    const detail = paymentMethodDetail(method);
    options.push({
      kind: 'method',
      id: method.id,
      testID: `rider-request-payment-option-${method.id}`,
      label: paymentMethodLabel(method),
      ...(detail !== undefined ? { detail } : {}),
      isDefault: method.isDefault === true,
      selected: resolved?.kind === 'method' && resolved.id === method.id,
    });
  }
  return options;
}

export interface RequestPaymentMenuState {
  readonly open: boolean;
  readonly selection: RequestPaymentSelection;
  readonly returnFocusToSelected: boolean;
}

export type RequestPaymentMenuAction =
  | { readonly type: 'open' }
  | { readonly type: 'close' }
  | { readonly type: 'toggle' }
  | { readonly type: 'dismiss'; readonly reason?: 'escape' | 'outside' | 'back' }
  | { readonly type: 'select'; readonly selection: RequestPaymentSelection }
  | { readonly type: 'reset' };

export function initialRequestPaymentMenuState(
  selection: RequestPaymentSelection = AUTO_REQUEST_PAYMENT_SELECTION,
): RequestPaymentMenuState {
  return { open: false, selection, returnFocusToSelected: false };
}

/** Pure controlled-menu state: open/close/dismiss/select/reset. */
export function requestPaymentMenuReducer(
  state: RequestPaymentMenuState,
  action: RequestPaymentMenuAction,
): RequestPaymentMenuState {
  switch (action.type) {
    case 'open':
      if (state.open && !state.returnFocusToSelected) return state;
      return { ...state, open: true, returnFocusToSelected: false };
    case 'close':
      if (!state.open && !state.returnFocusToSelected) return state;
      return { ...state, open: false, returnFocusToSelected: false };
    case 'toggle':
      if (state.open) return { ...state, open: false, returnFocusToSelected: false };
      return { ...state, open: true, returnFocusToSelected: false };
    case 'dismiss':
      if (!state.open) return state;
      return { ...state, open: false, returnFocusToSelected: true };
    case 'select':
      return {
        open: false,
        selection: action.selection,
        returnFocusToSelected: true,
      };
    case 'reset':
      return initialRequestPaymentMenuState(AUTO_REQUEST_PAYMENT_SELECTION);
    default:
      return state;
  }
}

/**
 * Apply only the server-returned method after a default change: the returned
 * method becomes the single marker source and every other row's marker clears.
 * Never call this with a target id alone — wait for the API response.
 */
export function applyDefaultPaymentMethod(
  methods: readonly RiderPaymentMethodView[],
  returned: RiderPaymentMethodView,
): RiderPaymentMethodView[] {
  const makesDefault = returned.isDefault === true;
  return methods.map((method) => {
    if (method.id === returned.id) return returned;
    if (makesDefault && method.isDefault) return { ...method, isDefault: false };
    return method;
  });
}

/** A 404/409 on the default action means the loaded list is stale. */
export function paymentMethodErrorReloadsList(failure: unknown): boolean {
  if (typeof failure !== 'object' || failure === null) return false;
  const status = (failure as { status?: unknown }).status;
  return status === 404 || status === 409;
}

export type RidePaymentStatusValue = 'pending' | 'paid' | 'failed';
export type RidePaymentStatus = RidePaymentStatusValue | 'unknown';

export interface RidePaymentSnapshot {
  readonly status: RidePaymentStatus;
  readonly methodId?: string;
  /**
   * Parsed `payment_method_type`. Present only when the payload carries the
   * field (invalid values parse to `unknown`); absent legacy payloads use
   * `paymentMethodTypeFromSnapshot`. Never inferred as Cash.
   */
  readonly methodType?: PaymentMethodType;
  /** Only a fixed public failure code, never raw server/provider text. */
  readonly failureCode?: string;
  /** Authoritative advisory rider cash-report timestamp when present. */
  readonly cashPaymentReportedAt?: string;
}

export interface RidePaymentCopy {
  readonly statusLabel: string;
  readonly failed: boolean;
  readonly failureLabel?: string;
  readonly detail?: string;
}

const PAYMENT_STATUS_LABELS: Readonly<Record<RidePaymentStatus, string>> = {
  pending: PENDING_PAYMENT_LABEL,
  paid: PAID_PAYMENT_LABEL,
  failed: FAILED_PAYMENT_LABEL,
  unknown: UNKNOWN_PAYMENT_STATUS_LABEL,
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

export function validPaymentStatus(value: unknown): value is RidePaymentStatusValue {
  return value === 'pending' || value === 'paid' || value === 'failed';
}

export function parsePaymentStatus(value: unknown): RidePaymentStatus {
  return validPaymentStatus(value) ? value : 'unknown';
}

/** Strict nullable timestamp parsing: only non-empty strings or null survive. */
export function parsePaymentPaidAt(value: unknown): string | null | undefined {
  if (value === null) return null;
  if (typeof value !== 'string') return undefined;
  return value.trim().length > 0 ? value : undefined;
}

export function parsePaymentFailedAt(value: unknown): string | null | undefined {
  if (value === null) return null;
  if (typeof value !== 'string') return undefined;
  return value.trim().length > 0 ? value : undefined;
}

/**
 * Strict advisory rider cash-report timestamp parsing: only a non-empty
 * string counts as reported (`null`/absent/malformed never report payment).
 */
export function parseCashPaymentReportedAt(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/** True when the authoritative ride carries a valid reported-at timestamp. */
export function isCashPaymentReported(ride: unknown): boolean {
  if (!isPlainRecord(ride)) return false;
  return parseCashPaymentReportedAt(ride.cash_payment_reported_at) !== undefined;
}

/** Ride version from unknown API data: only non-negative safe integers. */
export function parsePaymentVersion(value: unknown): number | undefined {
  return parseEntityVersion(value);
}

/** Payment state comes only from ride API data; missing/malformed is unknown. */
export function paymentStatusFromRide(ride: unknown): RidePaymentSnapshot {
  const record = isPlainRecord(ride) ? ride : {};
  const raw = record.payment_status;
  const methodRaw = record.payment_method_id;
  const methodId = typeof methodRaw === 'string' && methodRaw.trim().length > 0
    ? methodRaw.trim()
    : undefined;
  const typePresent = Object.prototype.hasOwnProperty.call(record, 'payment_method_type');
  const methodType = typePresent
    ? parsePaymentMethodType(record.payment_method_type)
    : undefined;
  const reportedAt = parseCashPaymentReportedAt(record.cash_payment_reported_at);
  const base = {
    ...(methodId !== undefined ? { methodId } : {}),
    ...(methodType !== undefined ? { methodType } : {}),
    ...(reportedAt !== undefined ? { cashPaymentReportedAt: reportedAt } : {}),
  };
  if (!validPaymentStatus(raw)) return { status: 'unknown', ...base };
  const failureCode = raw === 'failed'
    ? publicPaymentFailureCode(record.payment_failure_reason)
    : undefined;
  return failureCode !== undefined
    ? { status: raw, ...base, failureCode }
    : { status: raw, ...base };
}

export function paymentMethodTypeFromSnapshot(
  snapshot: RidePaymentSnapshot | null | undefined,
): PaymentMethodType {
  return snapshot?.methodType ?? 'unknown';
}

export function ridePaymentCopy(
  snapshot: RidePaymentSnapshot | null | undefined,
  rideStatus?: string,
): RidePaymentCopy {
  const status = snapshot?.status ?? 'unknown';
  const methodType = paymentMethodTypeFromSnapshot(snapshot);
  if (status === 'failed') {
    const failure = snapshot?.failureCode !== undefined
      ? PAYMENT_FAILURE_MESSAGES.get(snapshot.failureCode)
      : undefined;
    return {
      statusLabel: PAYMENT_STATUS_LABELS.failed,
      failed: true,
      failureLabel: failure ?? PAYMENT_FAILURE_FALLBACK,
    };
  }
  if (status === 'paid') {
    return {
      statusLabel: methodType === 'cash' ? PAYMENT_RECEIVED_LABEL : PAYMENT_STATUS_LABELS.paid,
      failed: false,
    };
  }
  if (status === 'pending' && methodType === 'cash') {
    return {
      statusLabel: PAYMENT_STATUS_LABELS.pending,
      failed: false,
      detail: rideStatus === 'completed'
        ? CASH_PAYMENT_COMPLETED_PENDING_COPY
        : CASH_PAYMENT_SUPPORTING_COPY,
    };
  }
  return {
    statusLabel: PAYMENT_STATUS_LABELS[status] ?? PAYMENT_STATUS_LABELS.unknown,
    failed: false,
  };
}

const OPEN_PAYMENT_CHANGE_STATUSES = new Set([
  'pending',
  'accepted',
  'driver_arrived',
  'in_progress',
]);

/**
 * Mirrors the server window: only open rides may change payment method.
 * Completed rides cannot switch at all (resolved API rule); closed/cancelled
 * rides stay read-only.
 */
export function canChangeRidePayment(
  status: string | undefined,
  paymentStatus: RidePaymentStatus,
): boolean {
  void paymentStatus;
  return status !== undefined && OPEN_PAYMENT_CHANGE_STATUSES.has(status);
}

export function canRetryRidePayment(
  status: string | undefined,
  snapshot: RidePaymentSnapshot,
): boolean {
  return status === 'completed'
    && snapshot.status !== 'paid'
    && snapshot.methodType !== 'cash'
    && snapshot.methodId !== undefined;
}

export interface PaymentRetryFailureLike {
  readonly code: string;
  readonly message: string;
}

export interface PaymentRetryErrorState {
  readonly message: string;
  readonly nonRetryable: boolean;
}

/**
 * A decline is returned on the ride (not as an error). HTTP failures keep the
 * API message verbatim; only PAYMENT_UNAVAILABLE is non-retryable despite 503.
 */
export function paymentRetryErrorState(failure: PaymentRetryFailureLike): PaymentRetryErrorState {
  return {
    message: failure.message,
    nonRetryable: failure.code === 'PAYMENT_UNAVAILABLE',
  };
}

export type RidePaymentPatch = Partial<Pick<
  ModelRide,
  | 'payment_method_id'
  | 'payment_status'
  | 'payment_paid_at'
  | 'payment_failed_at'
  | 'payment_failure_reason'
  | 'cash_payment_reported_at'
  | 'version'
>> & {
  payment_method_type?: StoredPaymentMethodType | null;
};

export function ridePaymentExpectedVersion(ride: ModelRide | null | undefined): number | undefined {
  return expectationFromVersion(parseEntityVersion(ride?.version));
}

export function ridePaymentVersion(ride: ModelRide | null | undefined): number | undefined {
  return parseEntityVersion(ride?.version);
}

/**
 * A 409 on the ride payment-method endpoint is either a stale ride version or
 * a locked/closed ride. Both are the operation's conflict (refresh + explicit
 * retry); unrelated 409 codes/messages stay ordinary errors.
 */
export function isRidePaymentConflict(failure: ConflictFailureLike | unknown): boolean {
  return isConflictFailure(failure)
    && /(?:ride )?payment method (?:can no longer be changed|was modified)/i.test(failure.message.trim());
}

function paymentPatchFromRecord(record: Record<string, unknown>): RidePaymentPatch {
  const patch: RidePaymentPatch = {};
  if (validPaymentStatus(record.payment_status)) patch.payment_status = record.payment_status;
  const version = parseEntityVersion(record.version);
  if (version !== undefined) patch.version = version;
  const method = record.payment_method_id;
  if (method === null) patch.payment_method_id = null;
  else if (typeof method === 'string' && method.trim().length > 0) {
    patch.payment_method_id = method.trim();
  }
  const methodType = record.payment_method_type;
  if (methodType === null) patch.payment_method_type = null;
  else if (validPaymentMethodType(methodType)) patch.payment_method_type = methodType;
  const paidAt = parsePaymentPaidAt(record.payment_paid_at);
  if (paidAt !== undefined) patch.payment_paid_at = paidAt;
  const failedAt = parsePaymentFailedAt(record.payment_failed_at);
  if (failedAt !== undefined) patch.payment_failed_at = failedAt;
  if (typeof record.payment_failure_reason === 'string'
    && record.payment_failure_reason.trim().length > 0) {
    patch.payment_failure_reason = record.payment_failure_reason;
  }
  const reportedAt = parseCashPaymentReportedAt(record.cash_payment_reported_at);
  if (reportedAt !== undefined) patch.cash_payment_reported_at = reportedAt;
  return patch;
}

/** Completion ride.updated events may additively carry payment fields/type. */
export function paymentPatchFromRideMessage(message: RideUpdatedMessage): RidePaymentPatch | undefined {
  const root = message as Record<string, unknown>;
  const patch = paymentPatchFromRecord(root);
  const nested = typeof root.ride === 'object' && root.ride !== null
    ? (root.ride as Record<string, unknown>)
    : undefined;
  if (nested) {
    const nestedPatch = paymentPatchFromRecord(nested);
    for (const key of Object.keys(nestedPatch) as Array<keyof RidePaymentPatch>) {
      if (patch[key] === undefined) {
        (patch as Record<string, unknown>)[key] = nestedPatch[key];
      }
    }
  }
  return Object.keys(patch).length > 0 ? patch : undefined;
}

function recordHas(record: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, key);
}

/** True when a ride carries the terminal confirmed Cash payment state. */
export function isConfirmedPaidCashPayment(ride: ModelRide | null | undefined): boolean {
  if (!isPlainRecord(ride)) return false;
  const record = ride as Record<string, unknown>;
  return record.payment_status === 'paid' && record.payment_method_type === 'cash';
}

/**
 * Shared monotonic Cash payment guard for response merges and full ride
 * replacements (rideSynced/refreshed snapshots): once a ride is confirmed
 * `paid` + `cash`, stale responses (pending/failed/unknown/missing status,
 * missing/unknown method type, missing timestamp or missing/older version)
 * never regress its payment fields. Other ride fields still come from `next`.
 */
export function preserveConfirmedCashPaymentFields(
  current: ModelRide | null | undefined,
  next: ModelRide,
): ModelRide {
  const reportedAt = current !== null && current !== undefined
    ? parseCashPaymentReportedAt((current as Record<string, unknown>).cash_payment_reported_at)
    : undefined;
  const nextReportedAt = parseCashPaymentReportedAt(
    (next as Record<string, unknown>).cash_payment_reported_at,
  );
  const withReported: ModelRide = reportedAt !== undefined && nextReportedAt === undefined
    ? { ...next, cash_payment_reported_at: reportedAt }
    : { ...next };
  if (!isConfirmedPaidCashPayment(current) || current === null || current === undefined) {
    return withReported;
  }
  const currentRecord = current as Record<string, unknown>;
  const nextRecord = withReported as Record<string, unknown>;
  const incomingPaidCash = nextRecord.payment_status === 'paid'
    && nextRecord.payment_method_type === 'cash';
  const guarded: ModelRide = withReported;
  const guardedRecord = guarded as Record<string, unknown>;
  guardedRecord.payment_status = 'paid';
  guardedRecord.payment_method_type = 'cash';
  const currentVersion = parseEntityVersion(currentRecord.version);
  const nextVersion = parseEntityVersion(nextRecord.version);
  if (
    currentVersion !== undefined
    && (nextVersion === undefined || nextVersion < currentVersion)
  ) {
    guardedRecord.version = currentVersion;
  }
  if (recordHas(currentRecord, 'payment_method_id')) {
    guardedRecord.payment_method_id = currentRecord.payment_method_id ?? null;
  } else if (recordHas(guardedRecord, 'payment_method_id')) {
    delete guardedRecord.payment_method_id;
  }
  const incomingPaidAt = parsePaymentPaidAt(nextRecord.payment_paid_at);
  if (incomingPaidCash && typeof incomingPaidAt === 'string') {
    guardedRecord.payment_paid_at = incomingPaidAt;
  } else if (recordHas(currentRecord, 'payment_paid_at')) {
    guardedRecord.payment_paid_at = currentRecord.payment_paid_at ?? null;
  } else if (recordHas(guardedRecord, 'payment_paid_at')) {
    delete guardedRecord.payment_paid_at;
  }
  if (recordHas(currentRecord, 'payment_failed_at')) {
    guardedRecord.payment_failed_at = currentRecord.payment_failed_at ?? null;
  } else if (recordHas(guardedRecord, 'payment_failed_at')) {
    delete guardedRecord.payment_failed_at;
  }
  if (recordHas(currentRecord, 'payment_failure_reason')) {
    guardedRecord.payment_failure_reason = currentRecord.payment_failure_reason ?? '';
  } else if (recordHas(guardedRecord, 'payment_failure_reason')) {
    delete guardedRecord.payment_failure_reason;
  }
  return guarded;
}

/** Copies payment lifecycle fields only, leaving newer ride status/route fields intact. */
export function mergeRidePaymentFields(current: ModelRide, response: ModelRide): ModelRide {
  if (
    typeof current.id === 'string'
    && typeof response.id === 'string'
    && current.id !== response.id
  ) {
    return current;
  }
  const currentVersion = parseEntityVersion(current.version);
  const responseVersion = parseEntityVersion(response.version);
  if (
    currentVersion !== undefined
    && responseVersion !== undefined
    && responseVersion < currentVersion
  ) {
    return current;
  }
  const responseRecord = response as Record<string, unknown>;
  const next: ModelRide = { ...current };
  const nextRecord = next as Record<string, unknown>;
  if (Object.prototype.hasOwnProperty.call(responseRecord, 'payment_method_id')) {
    const method = responseRecord.payment_method_id;
    if (method === null) next.payment_method_id = null;
    else if (typeof method === 'string' && method.trim().length > 0) {
      next.payment_method_id = method.trim();
    }
  }
  if (validPaymentStatus(response.payment_status)) next.payment_status = response.payment_status;
  if (Object.prototype.hasOwnProperty.call(responseRecord, 'payment_method_type')) {
    const methodType = responseRecord.payment_method_type;
    if (methodType === null) nextRecord.payment_method_type = null;
    else if (validPaymentMethodType(methodType)) nextRecord.payment_method_type = methodType;
  }
  const paidAt = parsePaymentPaidAt(responseRecord.payment_paid_at);
  if (paidAt !== undefined) next.payment_paid_at = paidAt;
  const failedAt = parsePaymentFailedAt(responseRecord.payment_failed_at);
  if (failedAt !== undefined) next.payment_failed_at = failedAt;
  if (typeof responseRecord.payment_failure_reason === 'string'
    && responseRecord.payment_failure_reason.trim().length > 0) {
    next.payment_failure_reason = responseRecord.payment_failure_reason;
  }
  const reportedAt = parseCashPaymentReportedAt(responseRecord.cash_payment_reported_at);
  if (reportedAt !== undefined) nextRecord.cash_payment_reported_at = reportedAt;
  const version = parseEntityVersion(response.version);
  if (version !== undefined) next.version = version;
  return preserveConfirmedCashPaymentFields(current, next);
}

const RECEIPT_PAYMENT_STATUS_LABELS: Readonly<Record<string, string>> = {
  pending: PENDING_PAYMENT_LABEL,
  processing: 'Payment processing',
  authorized: 'Payment authorized',
  paid: PAID_PAYMENT_LABEL,
  failed: FAILED_PAYMENT_LABEL,
  partially_refunded: 'Partially refunded',
  refunded: 'Refunded',
  disputed: 'Payment disputed',
  chargeback: 'Chargeback',
  cancelled: 'Payment cancelled',
};

export interface ReceiptPaymentStatusCopy {
  readonly key: string;
  readonly label: string;
}

/**
 * Method-aware receipt payment status copy: Cash paid is "Payment received",
 * card/wallet paid keeps "Paid"; malformed status stays unreported.
 */
export function receiptPaymentStatusCopyWithMethod(
  status: unknown,
  methodType: PaymentMethodType,
): ReceiptPaymentStatusCopy {
  if (typeof status !== 'string') {
    return { key: 'unknown', label: UNKNOWN_PAYMENT_STATUS_LABEL };
  }
  const normalized = status.trim().toLowerCase();
  const label = RECEIPT_PAYMENT_STATUS_LABELS[normalized];
  if (label === undefined) {
    return { key: 'unknown', label: UNKNOWN_PAYMENT_STATUS_LABEL };
  }
  if (normalized === 'paid' && methodType === 'cash') {
    return { key: normalized, label: PAYMENT_RECEIVED_LABEL };
  }
  return { key: normalized, label };
}

export interface ReceiptPaymentMethodSummary {
  readonly methodType: PaymentMethodType;
  readonly methodLabel: string;
  readonly statusKey: string;
  readonly statusLabel: string;
}

/**
 * Pure `receipt.payment` method/status projection. The additive
 * `payment_method_type` is parsed strictly; missing/invalid is `unknown`
 * (never inferred as Cash). No screen wiring lives here.
 */
export function receiptPaymentMethodSummary(
  payment: unknown,
): ReceiptPaymentMethodSummary | undefined {
  if (!isPlainRecord(payment)) return undefined;
  const methodType = paymentMethodTypeFromReceiptPayment(payment);
  const status = receiptPaymentStatusCopyWithMethod(payment.status, methodType);
  return {
    methodType,
    methodLabel: paymentMethodTypeDisplayLabel(methodType),
    statusKey: status.key,
    statusLabel: status.label,
  };
}
