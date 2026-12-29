import { currencyMinorUnitExponent, formatMinor } from '@ride-hailing/api-client';
import type {
  CancellationOptionView,
  CancellationPreviewView,
  CancellationRequestBody,
} from '@poc/ui';
import { asRecord, type DriverStage } from './model';

/**
 * Driver-safe cancellation view models. Every reason label, fee, waiver, fault,
 * and deadline comes from the server; the client never invents a fee or reads
 * rider payment/tip fields. Shared copy mapping lives in the UI-facing
 * `features/cancel/cancellationShared.ts` so these core parsers stay free of
 * React Native imports for pure unit tests.
 */
export interface DriverCancellationSnapshot {
  readonly cancelledBy?: string;
  readonly reasonCode?: string;
  readonly reasonLabel?: string;
  readonly note?: string;
  readonly feeCents?: number;
  readonly currency?: string;
  readonly waiverReason?: string;
  readonly faultParty?: string;
  readonly assessedAt?: string;
}

export interface DriverCancellationSuccess {
  readonly rideId: string;
  readonly reasonCode?: string;
  readonly reasonLabel: string;
  readonly note?: string;
  readonly feeCents?: number;
  readonly currency?: string;
  readonly waiverReason?: string;
  readonly faultParty?: string;
}

function textField(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

function minorField(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
    ? value
    : undefined;
}

function hasCancellationEvidence(snapshot: DriverCancellationSnapshot): boolean {
  return snapshot.cancelledBy !== undefined
    || snapshot.reasonCode !== undefined
    || snapshot.reasonLabel !== undefined
    || snapshot.note !== undefined
    || snapshot.waiverReason !== undefined
    || snapshot.faultParty !== undefined
    || snapshot.assessedAt !== undefined
    || (snapshot.feeCents !== undefined && snapshot.feeCents > 0);
}

/**
 * Parse the additive driver-safe cancellation fields on a ride response/current
 * ride/history row. Non-cancelled rides carry zero/empty snapshot columns, so
 * an all-empty snapshot is omitted rather than rendered.
 */
export function parseDriverCancellationRide(value: unknown): DriverCancellationSnapshot | undefined {
  const root = asRecord(value);
  const ride = asRecord(root?.ride) ?? root;
  if (!ride) return undefined;
  const snapshot: DriverCancellationSnapshot = {
    cancelledBy: textField(ride.cancelled_by),
    reasonCode: textField(ride.cancellation_reason_code),
    reasonLabel: textField(ride.cancellation_reason_label),
    note: textField(ride.cancellation_note),
    feeCents: minorField(ride.cancellation_fee_cents),
    currency: textField(ride.cancellation_currency),
    waiverReason: textField(ride.cancellation_fee_waiver_reason),
    faultParty: textField(ride.cancellation_fault_party) ?? textField(ride.fault_party),
    assessedAt: textField(ride.cancellation_assessed_at),
  };
  return hasCancellationEvidence(snapshot) ? snapshot : undefined;
}

/**
 * Parse `receipt.cancellation` using a strict driver-safe whitelist. Any
 * unexpected `payment` (or rider payment/tip) sub-object is ignored and never
 * copied into the view model.
 */
export function parseDriverCancellationReceipt(value: unknown): DriverCancellationSnapshot | undefined {
  const record = asRecord(value);
  if (!record) return undefined;
  const snapshot: DriverCancellationSnapshot = {
    cancelledBy: textField(record.cancelled_by),
    reasonCode: textField(record.reason_code),
    reasonLabel: textField(record.reason_label),
    note: textField(record.note),
    feeCents: minorField(record.fee_cents),
    currency: textField(record.currency),
    waiverReason: textField(record.waiver_reason),
    faultParty: textField(record.fault_party) ?? textField(record.cancellation_fault_party),
    assessedAt: textField(record.cancellation_assessed_at),
  };
  return hasCancellationEvidence(snapshot) ? snapshot : undefined;
}

/** Server preview permits opening the sheet only while cancellable with options. */
export function driverCancellationPreviewUsable(
  preview: CancellationPreviewView | null | undefined,
): boolean {
  return preview !== null && preview !== undefined && preview.cancellable && preview.options.length > 0;
}

/** Entry action exists only for accepted/enroute and driver-arrived trip states. */
export function driverCancellationEntryAllowed(
  stage: DriverStage,
  rideStatus?: string,
): boolean {
  if (stage !== 'enroute' && stage !== 'arrived') return false;
  if (rideStatus !== undefined && rideStatus.length > 0) {
    return rideStatus === 'accepted' || rideStatus === 'driver_arrived';
  }
  return true;
}

export function driverCancellationOpenVisible(
  stage: DriverStage,
  rideStatus: string | undefined,
  preview: CancellationPreviewView | null | undefined,
): boolean {
  if (!driverCancellationEntryAllowed(stage, rideStatus)) return false;
  if (preview !== null && preview !== undefined && !driverCancellationPreviewUsable(preview)) {
    return false;
  }
  return true;
}

export function selectDriverCancellationOption(
  preview: CancellationPreviewView | null | undefined,
  reasonCode: string | undefined,
): CancellationOptionView | undefined {
  if (!preview || !reasonCode) return undefined;
  return preview.options.find((option) => option.reasonCode === reasonCode);
}

/** Build the strict `{reason_code, note?}` body; never emits `detail`. */
export function driverCancellationSubmitBody(
  reasonCode: string,
  note?: string,
): CancellationRequestBody {
  const trimmed = typeof note === 'string' ? note.trim() : '';
  return trimmed.length > 0
    ? { reason_code: reasonCode, note: trimmed }
    : { reason_code: reasonCode };
}

/** Format integer-minor cancellation fees with the server currency/exponent. */
export function formatDriverCancellationAmount(
  feeCents: number | undefined,
  currency: string | undefined,
  exponent?: number,
  locale?: string,
): string {
  if (feeCents === undefined || !Number.isSafeInteger(feeCents) || feeCents < 0 || !currency) {
    return 'Amount unavailable';
  }
  const resolvedExponent = exponent ?? currencyMinorUnitExponent(currency);
  if (resolvedExponent === undefined) return 'Amount unavailable';
  return formatMinor(feeCents, currency, resolvedExponent, locale);
}

export function driverCancellationSuccessFrom(
  rideId: string,
  snapshot: DriverCancellationSnapshot | undefined,
): DriverCancellationSuccess {
  const reasonLabel = snapshot?.reasonLabel
    ?? snapshot?.reasonCode
    ?? 'Cancellation confirmed';
  return {
    rideId,
    ...(snapshot?.reasonCode !== undefined ? { reasonCode: snapshot.reasonCode } : {}),
    reasonLabel,
    ...(snapshot?.note !== undefined ? { note: snapshot.note } : {}),
    ...(snapshot?.feeCents !== undefined ? { feeCents: snapshot.feeCents } : {}),
    ...(snapshot?.currency !== undefined ? { currency: snapshot.currency } : {}),
    ...(snapshot?.waiverReason !== undefined ? { waiverReason: snapshot.waiverReason } : {}),
    ...(snapshot?.faultParty !== undefined ? { faultParty: snapshot.faultParty } : {}),
  };
}

export interface CancelledTripResetState {
  readonly stage: Extract<DriverStage, 'none'>;
  readonly section: 'home';
  readonly menuOpen: false;
  readonly ride: null;
  readonly offer: null;
  readonly receipt: null;
  readonly earnings: null;
  readonly paymentStatus: null;
  readonly completionError: undefined;
  readonly ratingError: undefined;
  readonly messageEta: undefined;
  readonly nearPickup: false;
  readonly appError: undefined;
  readonly busy: false;
  readonly ratingBusy: false;
  readonly offerAnnouncement: string;
}

export const CANCELLED_TRIP_ANNOUNCEMENT = 'Ride cancelled. Back to online and offers.';

/**
 * Trip/offer-local reset after a confirmed cancellation. Online status, socket
 * connection, location publishing, and any driver fix are intentionally absent
 * so the shell preserves them and the online screen becomes available again.
 */
export function cancelledTripResetState(): CancelledTripResetState {
  return {
    stage: 'none',
    section: 'home',
    menuOpen: false,
    ride: null,
    offer: null,
    receipt: null,
    earnings: null,
    paymentStatus: null,
    completionError: undefined,
    ratingError: undefined,
    messageEta: undefined,
    nearPickup: false,
    appError: undefined,
    busy: false,
    ratingBusy: false,
    offerAnnouncement: CANCELLED_TRIP_ANNOUNCEMENT,
  };
}
