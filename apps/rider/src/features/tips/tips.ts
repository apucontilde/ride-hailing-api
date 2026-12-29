import {
  currencyMinorUnitExponent,
  formatMinor,
  type HandlerTipRequest,
  type HandlerTipResponse,
  type HandlerVersionResponse,
  type ModelRideTip,
} from '@ride-hailing/api-client';

/** Backend tip cap in major currency units (api_handlers tip.go). */
export const TIP_MAX_MAJOR = 10_000;
const TIP_PRESET_PERCENTS = [10, 15, 20] as const;
const VALID_CURRENCY = /^[A-Za-z]{3}$/;
const DEFAULT_EXPONENT = 2;

export interface TipPreset {
  readonly percent: number;
  /** Minor units for the API `amount_cents` field (also the selector suffix). */
  readonly cents: number;
  readonly label: string;
}

export type TipAmountParseResult =
  | { readonly ok: true; readonly cents: number }
  | { readonly ok: false; readonly error: string };

export interface TipReceiptView {
  readonly amountCents: number;
  readonly currency: string;
  readonly label: string;
}

export interface TipIdempotencyMemo {
  readonly rideId: string;
  readonly key: string;
}

export interface TipSubmitGate {
  tryLock: () => boolean;
  release: () => void;
}

export interface TipReceiptBreakdownLike {
  readonly currency?: string | undefined;
  readonly minor_unit_exponent?: number | undefined;
  readonly total_minor?: number | undefined;
  readonly tip_minor?: number | undefined;
}

export interface TipReceiptLike {
  readonly breakdown?: TipReceiptBreakdownLike | undefined;
}

export interface TipStoredLike {
  readonly amount_cents?: number | undefined;
  readonly currency?: string | undefined;
}

function usableCurrency(currency: string | undefined): string | undefined {
  if (typeof currency !== 'string') return undefined;
  const trimmed = currency.trim();
  return VALID_CURRENCY.test(trimmed) ? trimmed.toUpperCase() : undefined;
}

/** One tip submission lock so rapid taps can never issue two requests. */
export function createTipSubmitGate(): TipSubmitGate {
  let locked = false;
  return {
    tryLock: () => {
      if (locked) return false;
      locked = true;
      return true;
    },
    release: () => {
      locked = false;
    },
  };
}

/**
 * Reads the global GET /api/v1/version features.tips.enabled capability.
 * Flags are global-only; missing, malformed, or disabled capability fails
 * closed so the tip entry stays hidden.
 */
export function resolveTipsCapability(
  response: HandlerVersionResponse | undefined | null,
): boolean {
  const features = response?.features;
  if (typeof features !== 'object' || features === null) return false;
  const tips = features.tips;
  if (typeof tips !== 'object' || tips === null) return false;
  return tips.enabled === true;
}

function usableExponent(value: number | undefined): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : undefined;
}

function resolveExponent(
  currency: string | undefined,
  exponent: number | undefined,
): number | undefined {
  if (exponent !== undefined) return usableExponent(exponent);
  return currency === undefined ? undefined : currencyMinorUnitExponent(currency);
}

function maxTipMinor(exponent: number): number {
  return TIP_MAX_MAJOR * 10 ** exponent;
}

/**
 * Preset amounts are derived only from the receipt breakdown's integer
 * `total_minor`, currency and exponent (never client-side major floats).
 * Invalid totals/currencies yield no presets (custom entry still remains
 * available) and amounts above the backend cap are omitted rather than clamped.
 */
export function tipPresetAmounts(
  totalMinor: number | undefined,
  currency: string | undefined,
  minorUnitExponent?: number | undefined,
): readonly TipPreset[] {
  const code = usableCurrency(currency);
  const exponent = resolveExponent(code, minorUnitExponent);
  if (
    code === undefined
    || exponent === undefined
    || typeof totalMinor !== 'number'
    || !Number.isSafeInteger(totalMinor)
    || totalMinor <= 0
  ) {
    return [];
  }
  const cap = maxTipMinor(exponent);
  const seen = new Set<number>();
  const presets: TipPreset[] = [];
  for (const percent of TIP_PRESET_PERCENTS) {
    const cents = Math.round((totalMinor * percent) / 100);
    if (cents <= 0 || cents > cap || seen.has(cents)) continue;
    seen.add(cents);
    presets.push({
      percent,
      cents,
      label: `${percent}% · ${formatMinor(cents, code, exponent)}`,
    });
  }
  return presets;
}

/** Custom tip entry is a positive currency amount up to the backend cap. */
export function parseTipAmountInput(
  input: string,
  minorUnitExponent: number = DEFAULT_EXPONENT,
): TipAmountParseResult {
  const exponent = usableExponent(minorUnitExponent);
  if (exponent === undefined) {
    return { ok: false, error: 'Enter a valid amount.' };
  }
  const trimmed = input.trim();
  if (trimmed.length === 0) {
    return { ok: false, error: 'Enter a tip amount.' };
  }
  const fraction = exponent === 0 ? '' : exponent === 1 ? '(?:\\.\\d{1})?' : `(?:\\.\\d{1,${String(exponent)}})?`;
  const moneyInput = new RegExp(`^(?:\\d+${fraction}|\\.\\d{1,${String(Math.max(exponent, 1))}})$`);
  if (exponent === 0) {
    if (!/^\d+$/.test(trimmed)) return { ok: false, error: 'Enter a valid amount.' };
  } else if (!moneyInput.test(trimmed)) {
    return { ok: false, error: 'Enter a valid amount.' };
  }
  const amount = Number(trimmed);
  if (!Number.isFinite(amount) || amount <= 0) {
    return { ok: false, error: 'Enter a tip amount greater than 0.' };
  }
  if (amount > TIP_MAX_MAJOR) {
    return { ok: false, error: `Amount must not exceed ${TIP_MAX_MAJOR}` };
  }
  const cents = Math.round(amount * 10 ** exponent);
  if (!Number.isSafeInteger(cents) || cents <= 0) {
    return { ok: false, error: 'Enter a tip amount greater than 0.' };
  }
  if (cents > maxTipMinor(exponent)) {
    return { ok: false, error: `Amount must not exceed ${TIP_MAX_MAJOR}` };
  }
  return { ok: true, cents };
}

export function tipRequestBodyForCents(cents: number): HandlerTipRequest {
  return { amount_cents: cents };
}

/** Retries for the same ride reuse one key so a timed-out call cannot double-charge. */
export function tipIdempotencyKey(
  current: TipIdempotencyMemo | undefined,
  rideId: string,
  generate: () => string,
): TipIdempotencyMemo {
  if (current !== undefined && current.rideId === rideId && current.key.length > 0) {
    return current;
  }
  return { rideId, key: generate() };
}

function tipReceiptView(
  amountCents: number | undefined | null,
  currency: string | undefined,
  minorUnitExponent?: number | undefined,
): TipReceiptView | undefined {
  const code = usableCurrency(currency);
  const exponent = resolveExponent(code, minorUnitExponent);
  if (
    code === undefined
    || exponent === undefined
    || typeof amountCents !== 'number'
    || !Number.isSafeInteger(amountCents)
    || amountCents <= 0
  ) {
    return undefined;
  }
  return { amountCents, currency: code, label: formatMinor(amountCents, code, exponent) };
}

/** receipt.breakdown.tip_minor is API-confirmed persisted state, not a client guess. */
export function storedTipFromReceipt(
  receipt: TipReceiptLike | undefined,
): TipReceiptView | undefined {
  const breakdown = receipt?.breakdown;
  if (breakdown === undefined) return undefined;
  return tipReceiptView(
    breakdown.tip_minor,
    breakdown.currency,
    breakdown.minor_unit_exponent,
  );
}

/** Only a parsed API tip response may produce the "tip sent" state. */
export function storedTipFromResponse(
  response: HandlerTipResponse | undefined | null,
): TipReceiptView | undefined {
  const tip: ModelRideTip | undefined = response?.tip;
  if (tip === undefined || tip === null) return undefined;
  return tipReceiptView(tip.amount_cents, tip.currency);
}

export function storedTipFromApiTip(
  tip: TipStoredLike | undefined | null,
): TipReceiptView | undefined {
  if (tip === undefined || tip === null) return undefined;
  return tipReceiptView(tip.amount_cents, tip.currency);
}
