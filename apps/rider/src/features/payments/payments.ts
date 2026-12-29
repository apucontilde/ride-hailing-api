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

/** The request picker's explicit choice; only `auto` follows the default. */
export type RequestPaymentSelection =
  | { readonly kind: 'auto' }
  | { readonly kind: 'none' }
  | { readonly kind: 'method'; readonly id: string };

export const AUTO_REQUEST_PAYMENT_SELECTION: RequestPaymentSelection = { kind: 'auto' };

/** The single server-confirmed default, or undefined when the API reports none. */
export function defaultPaymentMethodId(
  methods: readonly RiderPaymentMethodView[],
): string | undefined {
  for (const method of methods) {
    if (method.isDefault === true && method.id.length > 0) return method.id;
  }
  return undefined;
}

/**
 * Resolve what the request screen should send/select:
 * - auto: default when present, else no method;
 * - none: stay none even when a default exists;
 * - method(id): keep it while it exists, else fall back to auto (default/none).
 */
export function resolveRequestPaymentPaymentMethod(
  methods: readonly RiderPaymentMethodView[],
  selection: RequestPaymentSelection = AUTO_REQUEST_PAYMENT_SELECTION,
): string | undefined {
  if (selection.kind === 'none') return undefined;
  if (selection.kind === 'method') {
    const id = selection.id.length > 0
      && methods.some((method) => method.id === selection.id)
      ? selection.id
      : undefined;
    if (id !== undefined) return id;
  }
  return defaultPaymentMethodId(methods);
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
  /** Only a fixed public failure code, never raw server/provider text. */
  readonly failureCode?: string;
}

export interface RidePaymentCopy {
  readonly statusLabel: string;
  readonly failed: boolean;
  readonly failureLabel?: string;
}

const PAYMENT_STATUS_LABELS: Readonly<Record<RidePaymentStatus, string>> = {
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

export function validPaymentStatus(value: unknown): value is RidePaymentStatusValue {
  return value === 'pending' || value === 'paid' || value === 'failed';
}

/** Payment state comes only from ride API data; missing/malformed is unknown. */
export function paymentStatusFromRide(ride: ModelRide | null | undefined): RidePaymentSnapshot {
  const raw = ride?.payment_status;
  const methodRaw = ride?.payment_method_id;
  const methodId = typeof methodRaw === 'string' && methodRaw.trim().length > 0
    ? methodRaw.trim()
    : undefined;
  const base = methodId !== undefined ? { methodId } : {};
  if (!validPaymentStatus(raw)) return { status: 'unknown', ...base };
  const failureCode = raw === 'failed'
    ? publicPaymentFailureCode(ride?.payment_failure_reason)
    : undefined;
  return failureCode !== undefined
    ? { status: raw, ...base, failureCode }
    : { status: raw, ...base };
}

export function ridePaymentCopy(snapshot: RidePaymentSnapshot | null | undefined): RidePaymentCopy {
  const status = snapshot?.status ?? 'unknown';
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
 * Mirrors the server window: open rides, plus completed rides that are not
 * already paid. Closed/cancelled rides stay read-only.
 */
export function canChangeRidePayment(
  status: string | undefined,
  paymentStatus: RidePaymentStatus,
): boolean {
  if (status !== undefined && OPEN_PAYMENT_CHANGE_STATUSES.has(status)) return true;
  return status === 'completed' && paymentStatus !== 'paid';
}

export function canRetryRidePayment(
  status: string | undefined,
  snapshot: RidePaymentSnapshot,
): boolean {
  return status === 'completed'
    && snapshot.status !== 'paid'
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
  | 'version'
>>;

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
  if (typeof method === 'string' || method === null) patch.payment_method_id = method;
  if (typeof record.payment_paid_at === 'string' || record.payment_paid_at === null) {
    patch.payment_paid_at = record.payment_paid_at;
  }
  if (typeof record.payment_failed_at === 'string' || record.payment_failed_at === null) {
    patch.payment_failed_at = record.payment_failed_at;
  }
  if (typeof record.payment_failure_reason === 'string') {
    patch.payment_failure_reason = record.payment_failure_reason;
  }
  return patch;
}

/** Completion ride.updated events may additively carry payment_status. */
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
  const next: ModelRide = { ...current };
  if ('payment_method_id' in response) next.payment_method_id = response.payment_method_id;
  if (validPaymentStatus(response.payment_status)) next.payment_status = response.payment_status;
  if ('payment_paid_at' in response) next.payment_paid_at = response.payment_paid_at;
  if ('payment_failed_at' in response) next.payment_failed_at = response.payment_failed_at;
  if ('payment_failure_reason' in response) {
    next.payment_failure_reason = response.payment_failure_reason;
  }
  const version = parseEntityVersion(response.version);
  if (version !== undefined) next.version = version;
  return next;
}
