import {
  canConfirmCancellation,
  cancellationDeadlineHint,
  cancellationFaultLabel,
  cancellationRequestBody,
  cancellationWaiverLabel,
  parseCancellationPreview,
  type CancellationOptionView,
  type CancellationPreviewView,
  type CancellationRequestBody,
} from '@poc/ui';
import {
  driverCancellationPreviewUsable,
  formatDriverCancellationAmount,
  type DriverCancellationSnapshot,
} from '../../core/cancellation';

export const DRIVER_FAULT_FEE_DISCLOSURE =
  'Driver-fault fee may be assessed to your account.';

export function parseDriverCancellationPreview(value: unknown): CancellationPreviewView {
  return parseCancellationPreview(value);
}

export function canConfirmDriverCancellation(input: {
  readonly preview: CancellationPreviewView | null | undefined;
  readonly selectedReasonCode: string | undefined;
  readonly loading: boolean;
  readonly busy: boolean;
}): boolean {
  return canConfirmCancellation({
    loading: input.loading,
    busy: input.busy,
    cancellable: driverCancellationPreviewUsable(input.preview),
    optionCount: input.preview?.options.length ?? 0,
    selectedReasonCode: input.selectedReasonCode,
  });
}

export function driverCancellationSubmitBody(
  reasonCode: string,
  note?: string,
): CancellationRequestBody {
  return cancellationRequestBody(reasonCode, note);
}

export interface DriverCancellationOptionCopy {
  readonly primary: string;
  readonly detail?: string;
}

/**
 * Disclosure copy from a single server preview option. Free/waived options use
 * the shared waiver copy; chargeable driver-fault options show the server fee
 * and state only that it may be assessed to the driver.
 */
export function driverCancellationOptionCost(
  option: CancellationOptionView,
  locale?: string,
): DriverCancellationOptionCopy {
  const chargeable = option.chargeable && option.feeCents > 0;
  if (!chargeable) {
    return { primary: cancellationWaiverLabel(option.waiverReason) };
  }
  const primary = formatDriverCancellationAmount(option.feeCents, option.currency, undefined, locale);
  const fault = cancellationFaultLabel(option.faultParty);
  const detailParts: string[] = [];
  if (fault) detailParts.push(`Fault: ${fault}`);
  if (option.faultParty.trim().toLowerCase() === 'driver') {
    detailParts.push(DRIVER_FAULT_FEE_DISCLOSURE);
  }
  return detailParts.length > 0
    ? { primary, detail: detailParts.join(' · ') }
    : { primary };
}

export function driverCancellationOptionDeadline(
  option: Pick<CancellationOptionView, 'freeCancelUntil' | 'waitThresholdUntil'>,
  nowMs: number,
): string | undefined {
  return cancellationDeadlineHint(option, nowMs);
}

/** Human summary of a stored server cancellation snapshot (fee/waiver/fault). */
export function driverCancellationSnapshotCopy(
  snapshot: DriverCancellationSnapshot,
  options: { readonly currency?: string; readonly exponent?: number; readonly locale?: string } = {},
): {
  readonly reason: string;
  readonly fee: string;
  readonly fault?: string;
  readonly waiver?: string;
  readonly note?: string;
  readonly cancelledBy?: string;
} {
  const currency = snapshot.currency ?? options.currency;
  const hasFee = snapshot.feeCents !== undefined && snapshot.feeCents > 0;
  const fee = hasFee
    ? formatDriverCancellationAmount(snapshot.feeCents, currency, options.exponent, options.locale)
    : snapshot.feeCents === undefined && snapshot.waiverReason === undefined
      ? 'Fee not reported'
      : cancellationWaiverLabel(snapshot.waiverReason);
  const fault = cancellationFaultLabel(snapshot.faultParty);
  const waiver = snapshot.waiverReason ? cancellationWaiverLabel(snapshot.waiverReason) : undefined;
  return {
    reason: snapshot.reasonLabel ?? snapshot.reasonCode ?? 'Cancellation reason not provided',
    fee,
    ...(fault !== undefined ? { fault } : {}),
    ...(waiver !== undefined ? { waiver } : {}),
    ...(snapshot.note !== undefined ? { note: snapshot.note } : {}),
    ...(snapshot.cancelledBy !== undefined ? { cancelledBy: snapshot.cancelledBy } : {}),
  };
}
