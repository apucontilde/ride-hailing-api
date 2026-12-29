import type { Density, TokenMode } from '../theme/types';

/** Role-agnostic cancellation preview/options helpers (server-authoritative money only). */

export interface CancellationOptionView {
  readonly reasonCode: string;
  readonly label: string;
  readonly faultParty: string;
  readonly chargeable: boolean;
  readonly feeCents: number;
  readonly currency: string;
  readonly waiverReason: string;
  readonly freeCancelUntil?: string | null;
  readonly waitThresholdUntil?: string | null;
  readonly policyCode?: string;
}

export interface CancellationPreviewView {
  readonly rideId: string;
  readonly status: string;
  readonly actor: string;
  readonly asOf?: string;
  readonly currency?: string;
  readonly cancellable: boolean;
  readonly options: readonly CancellationOptionView[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function nullableText(value: unknown): string | null | undefined {
  if (value === null) return null;
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function integer(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

export function parseCancellationOption(value: unknown): CancellationOptionView | undefined {
  if (!isRecord(value)) return undefined;
  const reasonCode = text(value.reason_code);
  const label = text(value.label);
  if (reasonCode.length === 0 || label.length === 0) return undefined;
  const feeCents = integer(value.fee_cents);
  if (feeCents === undefined) return undefined;
  return {
    reasonCode,
    label,
    faultParty: text(value.fault_party),
    chargeable: value.chargeable === true,
    feeCents,
    currency: text(value.currency),
    waiverReason: text(value.waiver_reason),
    freeCancelUntil: nullableText(value.free_cancel_until),
    waitThresholdUntil: nullableText(value.wait_threshold_until),
    ...(text(value.policy_code).length > 0 ? { policyCode: text(value.policy_code) } : {}),
  };
}

export function parseCancellationPreview(value: unknown): CancellationPreviewView {
  const root = isRecord(value) ? value : {};
  const rawOptions = Array.isArray(root.options) ? root.options : [];
  const options: CancellationOptionView[] = [];
  for (const item of rawOptions) {
    const option = parseCancellationOption(item);
    if (option !== undefined) options.push(option);
  }
  return {
    rideId: text(root.ride_id),
    status: text(root.status),
    actor: text(root.actor),
    asOf: nullableText(root.as_of) ?? undefined,
    currency: text(root.currency) || undefined,
    cancellable: root.cancellable === true,
    options,
  };
}

const WAIVER_COPY: Readonly<Record<string, string>> = {
  no_policy: 'No cancellation fee',
  free_window: 'Free cancellation window',
  driver_arrived_wait: 'No fee until the driver wait time elapses',
  status_not_chargeable: 'No fee for this ride state',
  not_liable: 'No cancellation fee for you',
  below_min_fare: 'No fee for fares below the minimum',
  zero_fee: 'No cancellation fee',
};

/** Stable public waiver copy; unknown/missing falls back to the no-fee statement. */
export function cancellationWaiverLabel(waiverReason: string | undefined): string {
  const normalized = text(waiverReason).toLowerCase();
  return WAIVER_COPY[normalized] ?? 'No cancellation fee';
}

const FAULT_PARTY_COPY: Readonly<Record<string, string>> = {
  rider: 'Rider',
  driver: 'Driver',
  system: 'System',
  any: 'Shared',
  none: 'No fault',
};

export function cancellationFaultLabel(faultParty: string | undefined): string | undefined {
  const normalized = text(faultParty).toLowerCase();
  if (normalized.length === 0) return undefined;
  return FAULT_PARTY_COPY[normalized] ?? normalized;
}

function parseTime(value: string | null | undefined): number | undefined {
  const raw = text(value);
  if (raw.length === 0) return undefined;
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function remainingCopy(ms: number): string {
  if (ms <= 0) return '0s';
  if (ms < 60_000) return `${String(Math.ceil(ms / 1000))}s`;
  const minutes = Math.ceil(ms / 60_000);
  return `${String(minutes)} min`;
}

/**
 * Informational server-clock deadline hint. The client never recomputes the fee
 * when a deadline passes; the server re-evaluates policy at confirm time.
 */
export function cancellationDeadlineHint(
  option: Pick<CancellationOptionView, 'freeCancelUntil' | 'waitThresholdUntil'>,
  nowMs: number,
): string | undefined {
  if (!Number.isFinite(nowMs)) return undefined;
  const freeUntil = parseTime(option.freeCancelUntil);
  if (freeUntil !== undefined) {
    if (nowMs < freeUntil) return `Free cancellation for ${remainingCopy(freeUntil - nowMs)}`;
    return 'Free cancellation window ended — fee is re-checked by the server on confirm';
  }
  const waitUntil = parseTime(option.waitThresholdUntil);
  if (waitUntil !== undefined) {
    if (nowMs < waitUntil) return `Driver wait fee starts in ${remainingCopy(waitUntil - nowMs)}`;
    return 'Driver wait threshold reached — fee is re-checked by the server on confirm';
  }
  return undefined;
}

export interface CancellationRequestBody {
  readonly reason_code: string;
  readonly note?: string;
}

export function normalizeCancellationNote(note: string | undefined): string | undefined {
  if (typeof note !== 'string') return undefined;
  const trimmed = note.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function cancellationRequestBody(
  reasonCode: string,
  note?: string,
): CancellationRequestBody {
  const normalizedNote = normalizeCancellationNote(note);
  return normalizedNote === undefined
    ? { reason_code: reasonCode }
    : { reason_code: reasonCode, note: normalizedNote };
}

export function canConfirmCancellation(input: {
  readonly loading: boolean;
  readonly busy: boolean;
  readonly cancellable: boolean;
  readonly optionCount: number;
  readonly selectedReasonCode: string | undefined;
}): boolean {
  if (input.loading || input.busy || !input.cancellable) return false;
  if (input.optionCount <= 0) return false;
  return typeof input.selectedReasonCode === 'string' && input.selectedReasonCode.length > 0;
}

export interface CancellationTestIDs {
  readonly root?: string;
  readonly loading?: string;
  readonly reasonPrefix?: string;
  readonly note?: string;
  readonly fee?: string;
  readonly confirm?: string;
  readonly dismiss?: string;
  readonly error?: string;
}

export interface ResolvedCancellationTestIDs {
  readonly root?: string;
  readonly loading?: string;
  readonly reasonPrefix?: string;
  readonly note?: string;
  readonly fee?: string;
  readonly confirm?: string;
  readonly dismiss?: string;
  readonly error?: string;
}

export function resolveCancellationTestIDs(
  prefix: string | undefined,
  overrides: CancellationTestIDs | undefined,
): ResolvedCancellationTestIDs {
  const make = (suffix: string, override: string | undefined): string | undefined =>
    override ?? (prefix === undefined ? undefined : `${prefix}-${suffix}`);
  return {
    root: make('sheet', overrides?.root),
    loading: make('loading', overrides?.loading),
    reasonPrefix: overrides?.reasonPrefix ?? (prefix === undefined ? undefined : `${prefix}-reason`),
    note: make('note', overrides?.note),
    fee: make('fee', overrides?.fee),
    confirm: make('confirm', overrides?.confirm),
    dismiss: make('dismiss', overrides?.dismiss),
    error: make('error', overrides?.error),
  };
}

export function cancellationReasonTestID(
  testIDs: ResolvedCancellationTestIDs,
  reasonCode: string,
): string | undefined {
  if (testIDs.reasonPrefix === undefined) return undefined;
  return `${testIDs.reasonPrefix}-${reasonCode}`;
}

export interface CancellationSheetProps {
  readonly title: string;
  readonly eyebrow?: string;
  readonly description?: string;
  readonly loading?: boolean;
  readonly loadingLabel?: string;
  readonly previewError?: string | undefined;
  readonly onRetryPreview?: (() => void) | undefined;
  readonly retryLabel?: string;
  readonly options: readonly CancellationOptionView[];
  readonly selectedReasonCode: string | undefined;
  readonly onSelectReason: (reasonCode: string) => void;
  readonly note: string;
  readonly onNoteChange: (note: string) => void;
  readonly noteLabel?: string;
  readonly notePlaceholder?: string;
  readonly noteMaxLength?: number;
  readonly optionCost: (option: CancellationOptionView) => { readonly primary: string; readonly detail?: string };
  readonly deadlineHint?: (option: CancellationOptionView) => string | undefined;
  readonly submitError?: string | undefined;
  readonly busy?: boolean;
  readonly confirmLabel?: string;
  readonly busyLabel?: string;
  readonly dismissLabel?: string;
  readonly onConfirm: () => void;
  readonly onDismiss: () => void;
  readonly dismissDisabled?: boolean;
  readonly emptyLabel?: string;
  readonly textScale?: number;
  readonly density?: Density;
  readonly mode?: TokenMode;
  readonly testIDPrefix?: string;
  readonly testIDs?: CancellationTestIDs;
}
