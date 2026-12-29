import {
  currencyMinorUnitExponent,
  formatMinor,
  type HandlerRideResponse,
  type ModelRide,
  type ModelRideStop,
} from '@ride-hailing/api-client';
import {
  cancellationDeadlineHint,
  cancellationFaultLabel,
  cancellationRequestBody,
  cancellationWaiverLabel,
  normalizeCancellationNote,
  parseCancellationPreview,
  type CancellationOptionView,
  type CancellationPreviewView,
  type CancellationRequestBody,
} from '@poc/ui';

const VALID_CURRENCY = /^[A-Za-z]{3}$/;

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function nonNegativeInteger(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
    ? value
    : undefined;
}

function usableCurrency(value: string | undefined): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return VALID_CURRENCY.test(trimmed) ? trimmed.toUpperCase() : undefined;
}

/** Parse the owner-rider preview defensively and never invent options or fees. */
export function parseRiderCancellationPreview(
  response: unknown,
  fallbackRideId?: string,
): CancellationPreviewView {
  const preview = parseCancellationPreview(response);
  if (preview.rideId.length > 0 || typeof fallbackRideId !== 'string' || fallbackRideId.length === 0) {
    return preview;
  }
  return { ...preview, rideId: fallbackRideId };
}

/** Only a server-cancellable preview exposes selectable reasons. */
export function previewOptionsForSheet(
  preview: CancellationPreviewView | undefined,
): readonly CancellationOptionView[] {
  return preview?.cancellable === true ? preview.options : [];
}

/** Keep an existing selection only while the fresh preview still offers it. */
export function selectCancellationReason(
  options: readonly CancellationOptionView[],
  selectedReasonCode: string | undefined,
): string | undefined {
  if (typeof selectedReasonCode !== 'string' || selectedReasonCode.length === 0) return undefined;
  return options.some((option) => option.reasonCode === selectedReasonCode)
    ? selectedReasonCode
    : undefined;
}

/** Guards stale preview responses by ride id and request generation. */
export function isCancellationPreviewCurrent(input: {
  readonly requestGeneration: number;
  readonly currentGeneration: number;
  readonly requestRideId: string;
  readonly currentRideId: string | undefined;
  readonly previewRideId?: string;
}): boolean {
  if (input.requestGeneration !== input.currentGeneration) return false;
  if (input.currentRideId === undefined || input.requestRideId !== input.currentRideId) return false;
  if (
    typeof input.previewRideId === 'string'
    && input.previewRideId.length > 0
    && input.previewRideId !== input.requestRideId
  ) {
    return false;
  }
  return true;
}

/** Integer-minor money formatting only; invalid/missing currency stays unavailable. */
export function formatCancellationMinor(
  feeCents: number | undefined,
  currency: string | undefined,
): string {
  const code = usableCurrency(currency);
  if (
    code === undefined
    || typeof feeCents !== 'number'
    || !Number.isSafeInteger(feeCents)
    || feeCents < 0
  ) {
    return 'Fee unavailable';
  }
  const exponent = currencyMinorUnitExponent(code);
  if (exponent === undefined) return 'Fee unavailable';
  return formatMinor(feeCents, code, exponent);
}

export interface CancellationOptionCost {
  readonly primary: string;
  readonly detail?: string;
}

/** UI cost copy for one server-provided option; fees are formatted, never computed. */
export function cancellationOptionCost(
  option: CancellationOptionView,
  previewCurrency?: string,
): CancellationOptionCost {
  const fault = cancellationFaultLabel(option.faultParty);
  if (option.chargeable) {
    const currency = text(option.currency) || text(previewCurrency);
    return {
      primary: formatCancellationMinor(option.feeCents, currency),
      ...(fault !== undefined ? { detail: `Fault: ${fault}` } : {}),
    };
  }
  return {
    primary: cancellationWaiverLabel(option.waiverReason),
    ...(fault !== undefined ? { detail: `Fault: ${fault}` } : {}),
  };
}

export function cancellationOptionDeadlineHint(
  option: Pick<CancellationOptionView, 'freeCancelUntil' | 'waitThresholdUntil'>,
  nowMs: number,
): string | undefined {
  return cancellationDeadlineHint(option, nowMs);
}

function parseTime(value: string | null | undefined): number | undefined {
  const raw = text(value);
  if (raw.length === 0) return undefined;
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : undefined;
}

/** True once a server-provided deadline hint has elapsed; never used to compute a fee. */
export function cancellationDeadlineExpired(
  option: Pick<CancellationOptionView, 'freeCancelUntil' | 'waitThresholdUntil'>,
  nowMs: number,
): boolean {
  if (!Number.isFinite(nowMs)) return false;
  const freeUntil = parseTime(option.freeCancelUntil);
  if (freeUntil !== undefined) return nowMs >= freeUntil;
  const waitUntil = parseTime(option.waitThresholdUntil);
  if (waitUntil !== undefined) return nowMs >= waitUntil;
  return false;
}

export function cancellationDeadlineKey(
  option: Pick<CancellationOptionView, 'reasonCode' | 'freeCancelUntil' | 'waitThresholdUntil'>,
): string | undefined {
  const deadline = text(option.freeCancelUntil) || text(option.waitThresholdUntil);
  return deadline.length > 0 ? `${option.reasonCode}:${deadline}` : undefined;
}

/**
 * When an informational deadline elapses, refetch the preview once per deadline
 * value instead of locally recalculating the fee.
 */
export function shouldRefetchPreviewOnDeadline(
  option: Pick<CancellationOptionView, 'reasonCode' | 'freeCancelUntil' | 'waitThresholdUntil'> | undefined,
  nowMs: number,
  lastRefetchedKey: string | undefined,
): boolean {
  if (option === undefined) return false;
  if (!cancellationDeadlineExpired(option, nowMs)) return false;
  const key = cancellationDeadlineKey(option);
  return key !== undefined && key !== lastRefetchedKey;
}

export interface CancellationRequestPlan {
  readonly rideId: string;
  readonly reasonCode: string;
  readonly note?: string;
  readonly idempotencyKey: string;
  readonly body: CancellationRequestBody;
}

/**
 * One confirm attempt payload: trimmed optional note, explicit reason code, no
 * `detail` field, and the caller's single-attempt idempotency key.
 */
export function buildCancellationRequest(input: {
  readonly rideId: string;
  readonly reasonCode: string;
  readonly note?: string;
  readonly idempotencyKey: string;
}): CancellationRequestPlan {
  const reasonCode = input.reasonCode.trim();
  const note = normalizeCancellationNote(input.note);
  const body = cancellationRequestBody(reasonCode, input.note);
  return {
    rideId: input.rideId,
    reasonCode,
    ...(note !== undefined ? { note } : {}),
    idempotencyKey: input.idempotencyKey,
    body,
  };
}

export interface CancellationFailureLike {
  readonly status: number;
  readonly code: string;
  readonly message: string;
  readonly retryable?: boolean;
}

export type CancellationFailureKind =
  | 'conflict'
  | 'not_found'
  | 'validation'
  | 'server'
  | 'network'
  | 'unknown';

export interface CancellationFailurePlan {
  readonly kind: CancellationFailureKind;
  readonly status: number;
  readonly code: string;
  readonly message: string;
  /** Refetch current ride/detail to converge on authoritative server state. */
  readonly reconcile: boolean;
  /** Outcome was ambiguous (e.g. network) so the cancel may or may not have committed. */
  readonly ambiguous: boolean;
  readonly closeSheetOnTerminal: boolean;
  readonly retryable: boolean;
}

export function classifyCancellationFailure(
  failure: CancellationFailureLike,
): CancellationFailurePlan {
  const status = Number.isFinite(failure.status) ? failure.status : 0;
  const code = text(failure.code);
  const message = typeof failure.message === 'string' ? failure.message : '';
  if (status === 0 || code === 'NETWORK_ERROR') {
    return {
      kind: 'network',
      status,
      code,
      message,
      reconcile: true,
      ambiguous: true,
      closeSheetOnTerminal: true,
      retryable: true,
    };
  }
  if (status === 409 || status === 400 || code === 'CONFLICT' || code === 'NOT_CANCELLABLE') {
    return {
      kind: 'conflict',
      status,
      code,
      message,
      reconcile: true,
      ambiguous: false,
      closeSheetOnTerminal: true,
      retryable: false,
    };
  }
  if (status === 404 || code === 'NOT_FOUND') {
    return {
      kind: 'not_found',
      status,
      code,
      message,
      reconcile: true,
      ambiguous: false,
      closeSheetOnTerminal: true,
      retryable: false,
    };
  }
  if (status === 422 || code === 'VALIDATION_ERROR') {
    return {
      kind: 'validation',
      status,
      code,
      message,
      reconcile: false,
      ambiguous: false,
      closeSheetOnTerminal: false,
      retryable: false,
    };
  }
  if (status >= 500) {
    return {
      kind: 'server',
      status,
      code,
      message,
      reconcile: false,
      ambiguous: false,
      closeSheetOnTerminal: false,
      retryable: failure.retryable === true,
    };
  }
  return {
    kind: 'unknown',
    status,
    code,
    message,
    reconcile: false,
    ambiguous: false,
    closeSheetOnTerminal: false,
    retryable: failure.retryable === true,
  };
}

const CANCELLED_BY_LABELS: Readonly<Record<string, string>> = {
  rider: 'Cancelled by rider',
  driver: 'Cancelled by driver',
  system: 'Cancelled by system',
  admin: 'Cancelled by support',
  support: 'Cancelled by support',
};

export function cancelledByLabel(actor: string | undefined): string | undefined {
  const normalized = text(actor).toLowerCase();
  if (normalized.length === 0) return undefined;
  const known = CANCELLED_BY_LABELS[normalized];
  if (known !== undefined) return known;
  return `Cancelled by ${normalized}`;
}

export interface CancellationSnapshotView {
  readonly reasonCode?: string;
  readonly reasonLabel?: string;
  readonly note?: string;
  readonly cancelledBy?: string;
  readonly cancelledByLabel?: string;
  readonly feeCents?: number;
  readonly currency?: string;
  readonly feeLabel: string;
  readonly free: boolean;
  readonly waiverReason?: string;
  readonly waiverLabel?: string;
}

/**
 * Maps server cancellation snapshot fields (ride/receipt/history) onto display
 * values. Money is only formatted from the server's integer minor units.
 */
export function cancellationSnapshotView(
  source: {
    readonly cancelledBy?: unknown;
    readonly reasonCode?: unknown;
    readonly reasonLabel?: unknown;
    readonly note?: unknown;
    readonly feeCents?: unknown;
    readonly currency?: unknown;
    readonly waiverReason?: unknown;
  },
): CancellationSnapshotView {
  const reasonCode = text(source.reasonCode) || undefined;
  const reasonLabel = text(source.reasonLabel) || reasonCode || undefined;
  const note = text(source.note) || undefined;
  const cancelledBy = text(source.cancelledBy) || undefined;
  const feeCents = nonNegativeInteger(source.feeCents);
  const currency = text(source.currency) || undefined;
  const waiverReason = text(source.waiverReason) || undefined;
  const free = feeCents !== undefined ? feeCents === 0 : false;
  const feeLabel = feeCents !== undefined && feeCents > 0
    ? formatCancellationMinor(feeCents, currency)
    : free
      ? cancellationWaiverLabel(waiverReason)
      : 'Fee unavailable';
  const waiverLabel = free ? cancellationWaiverLabel(waiverReason) : undefined;
  const cancelledByContextLabel = cancelledByLabel(cancelledBy);

  return {
    ...(reasonCode !== undefined ? { reasonCode } : {}),
    ...(reasonLabel !== undefined ? { reasonLabel } : {}),
    ...(note !== undefined ? { note } : {}),
    ...(cancelledBy !== undefined ? { cancelledBy } : {}),
    ...(cancelledByContextLabel !== undefined
      ? { cancelledByLabel: cancelledByContextLabel }
      : {}),
    ...(feeCents !== undefined ? { feeCents } : {}),
    ...(currency !== undefined ? { currency } : {}),
    feeLabel,
    free,
    ...(waiverReason !== undefined ? { waiverReason } : {}),
    ...(waiverLabel !== undefined ? { waiverLabel } : {}),
  };
}

export interface CancellationResultView extends CancellationSnapshotView {
  readonly rideId: string;
  readonly status: string;
}

/** Authoritative cancel-commit result built only from the returned ride snapshot. */
export function cancellationResultFromRide(ride: ModelRide): CancellationResultView {
  const snapshot = cancellationSnapshotView({
    cancelledBy: ride.cancelled_by,
    reasonCode: ride.cancellation_reason_code,
    reasonLabel: ride.cancellation_reason_label,
    note: ride.cancellation_note,
    feeCents: ride.cancellation_fee_cents,
    currency: ride.cancellation_currency,
    waiverReason: ride.cancellation_fee_waiver_reason,
  });
  return {
    rideId: text(ride.id),
    status: text(ride.status) || 'cancelled',
    ...snapshot,
    reasonLabel: snapshot.reasonLabel ?? (text(ride.cancellation_reason_label) || 'Ride cancelled'),
  };
}

export interface CancellationReconcileResult {
  readonly ride: ModelRide | null;
  readonly stops?: readonly ModelRideStop[];
}

export type CancellationSubmitOutcome =
  | {
      readonly kind: 'cancelled';
      readonly rideId: string;
      readonly ride: ModelRide;
      readonly result: CancellationResultView;
    }
  | {
      readonly kind: 'conflict';
      readonly rideId: string;
      readonly message: string;
      readonly plan: CancellationFailurePlan;
      readonly reconciled?: CancellationReconcileResult;
      readonly result?: CancellationResultView;
    }
  | {
      readonly kind: 'ambiguous';
      readonly rideId: string;
      readonly message: string;
      readonly plan: CancellationFailurePlan;
      readonly reconciled?: CancellationReconcileResult;
      readonly result?: CancellationResultView;
    }
  | {
      readonly kind: 'failed';
      readonly message: string;
      readonly plan: CancellationFailurePlan;
    }
  | { readonly kind: 'stale' };

export interface CancellationSubmitDeps {
  readonly rideId: string;
  readonly reasonCode: string;
  readonly note?: string;
  readonly idempotencyKey: string;
  readonly cancel: (
    rideId: string,
    input: { readonly reasonCode: string; readonly note?: string },
    idempotencyKey: string,
  ) => Promise<HandlerRideResponse>;
  readonly reconcile: () => Promise<CancellationReconcileResult>;
  readonly isCurrent: () => boolean;
  readonly failureFrom: (error: unknown) => CancellationFailureLike;
}

/**
 * One explicit cancel attempt. Uses the provided key exactly once, never
 * retries automatically, and reconciles conflicts/ambiguous network failures
 * through the authoritative current-ride/detail read.
 */
export async function submitCancellation(
  deps: CancellationSubmitDeps,
): Promise<CancellationSubmitOutcome> {
  if (!deps.isCurrent()) return { kind: 'stale' };
  const request = buildCancellationRequest({
    rideId: deps.rideId,
    reasonCode: deps.reasonCode,
    ...(deps.note !== undefined ? { note: deps.note } : {}),
    idempotencyKey: deps.idempotencyKey,
  });
  try {
    const response = await deps.cancel(
      request.rideId,
      {
        reasonCode: request.reasonCode,
        ...(request.note !== undefined ? { note: request.note } : {}),
      },
      request.idempotencyKey,
    );
    if (!deps.isCurrent()) return { kind: 'stale' };
    const ride = response?.ride;
    if (ride && text(ride.id).length > 0 && text(ride.id) !== deps.rideId) {
      return { kind: 'stale' };
    }
    if (ride && ride.status !== 'cancelled') {
      // A 200 that did not confirm cancellation is not trusted as success;
      // converge on the authoritative ride instead of closing the sheet.
      let reconciled: CancellationReconcileResult | undefined;
      try {
        reconciled = await deps.reconcile();
        if (!deps.isCurrent()) return { kind: 'stale' };
      } catch {
        if (!deps.isCurrent()) return { kind: 'stale' };
      }
      const reconciledRide = reconciled?.ride;
      if (reconciledRide && reconciledRide.status === 'cancelled') {
        return {
          kind: 'cancelled',
          rideId: deps.rideId,
          ride: reconciledRide,
          result: cancellationResultFromRide(reconciledRide),
        };
      }
      const message = 'The server did not confirm the cancellation.';
      return {
        kind: 'conflict',
        rideId: deps.rideId,
        message,
        plan: classifyCancellationFailure({
          status: 409,
          code: 'CONFLICT',
          message,
          retryable: false,
        }),
        ...(reconciled !== undefined ? { reconciled } : {}),
      };
    }
    if (!ride) {
      const message = 'The server did not return the updated ride.';
      return {
        kind: 'failed',
        message,
        plan: classifyCancellationFailure({
          status: 500,
          code: 'INTERNAL',
          message,
          retryable: false,
        }),
      };
    }
    return {
      kind: 'cancelled',
      rideId: deps.rideId,
      ride,
      result: cancellationResultFromRide(ride),
    };
  } catch (error) {
    if (!deps.isCurrent()) return { kind: 'stale' };
    const failure = deps.failureFrom(error);
    const plan = classifyCancellationFailure(failure);
    if (!plan.reconcile) {
      return { kind: 'failed', message: failure.message, plan };
    }
    let reconciled: CancellationReconcileResult | undefined;
    try {
      reconciled = await deps.reconcile();
      if (!deps.isCurrent()) return { kind: 'stale' };
    } catch {
      if (!deps.isCurrent()) return { kind: 'stale' };
      reconciled = undefined;
    }
    const reconciledRide = reconciled?.ride;
    const result = reconciledRide !== undefined && reconciledRide !== null
      && (reconciledRide.status === 'cancelled' || text(reconciledRide.cancellation_reason_code).length > 0)
      ? cancellationResultFromRide(reconciledRide)
      : undefined;
    if (plan.ambiguous) {
      return {
        kind: 'ambiguous',
        rideId: deps.rideId,
        message: failure.message,
        plan,
        ...(reconciled !== undefined ? { reconciled } : {}),
        ...(result !== undefined ? { result } : {}),
      };
    }
    return {
      kind: 'conflict',
      rideId: deps.rideId,
      message: failure.message,
      plan,
      ...(reconciled !== undefined ? { reconciled } : {}),
      ...(result !== undefined ? { result } : {}),
    };
  }
}
