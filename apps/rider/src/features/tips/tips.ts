import {
  formatMoney,
  majorToCents,
  type HandlerTipRequest,
  type HandlerTipResponse,
  type HandlerVersionResponse,
  type ModelRideTip,
} from '@ride-hailing/api-client';

/** Backend tip cap in major currency units (api_handlers tip.go). */
export const TIP_MAX_MAJOR = 10_000;
export const TIP_MAX_CENTS = TIP_MAX_MAJOR * 100;
const TIP_PRESET_PERCENTS = [10, 15, 20] as const;
const VALID_CURRENCY = /^[A-Za-z]{3}$/;
const MONEY_INPUT = /^(?:\d+(?:\.\d{1,2})?|\.\d{1,2})$/;

export interface TipPreset {
  readonly percent: number;
  readonly cents: number;
  readonly amountMajor: number;
  readonly label: string;
}

export type TipAmountParseResult =
  | { readonly ok: true; readonly cents: number; readonly amountMajor: number }
  | { readonly ok: false; readonly error: string };

export interface TipReceiptView {
  readonly amount: number;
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

export interface TipReceiptLike {
  readonly currency?: string | undefined;
  readonly region_id?: string | undefined;
  readonly tip_amount?: number | null | undefined;
  readonly total?: number | undefined;
}

export interface TipStoredLike {
  readonly amount?: number | undefined;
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
 * Reads GET /api/v1/version features.tips for the ride's fare region. Missing,
 * malformed, or disabled capability fails closed so the tip entry stays hidden.
 */
export function resolveTipsCapability(
  response: HandlerVersionResponse | undefined | null,
  regionId?: string,
): boolean {
  const features = response?.features;
  if (typeof features !== 'object' || features === null) return false;
  const tips = features.tips;
  if (typeof tips !== 'object' || tips === null) return false;
  const region = typeof regionId === 'string' ? regionId.trim() : '';
  if (region.length > 0) {
    const stateRegion = typeof tips.region_id === 'string' ? tips.region_id.trim() : '';
    if (
      typeof tips.region_enabled === 'boolean'
      && (stateRegion.length === 0 || stateRegion === region)
    ) {
      return tips.region_enabled;
    }
    const regions = tips.regions;
    if (typeof regions === 'object' && regions !== null) {
      const regionValue = regions[region];
      if (typeof regionValue === 'boolean') return regionValue;
    }
  }
  return tips.enabled === true;
}

/**
 * Preset amounts are derived only from the API total and currency. Invalid
 * totals/currencies yield no presets (custom entry still remains available) and
 * amounts above the backend cap are omitted rather than clamped.
 */
export function tipPresetAmounts(
  totalMajor: number | undefined,
  currency: string | undefined,
): readonly TipPreset[] {
  const code = usableCurrency(currency);
  if (
    code === undefined
    || typeof totalMajor !== 'number'
    || !Number.isFinite(totalMajor)
    || totalMajor <= 0
  ) {
    return [];
  }
  const totalCents = majorToCents(totalMajor);
  if (!Number.isSafeInteger(totalCents) || totalCents <= 0) return [];
  const seen = new Set<number>();
  const presets: TipPreset[] = [];
  for (const percent of TIP_PRESET_PERCENTS) {
    const cents = Math.round((totalCents * percent) / 100);
    if (cents <= 0 || cents > TIP_MAX_CENTS || seen.has(cents)) continue;
    seen.add(cents);
    const amountMajor = cents / 100;
    presets.push({
      percent,
      cents,
      amountMajor,
      label: `${percent}% · ${formatMoney(amountMajor, code)}`,
    });
  }
  return presets;
}

/** Custom tip entry is a positive currency amount up to the backend cap. */
export function parseTipAmountInput(input: string): TipAmountParseResult {
  const trimmed = input.trim();
  if (trimmed.length === 0) {
    return { ok: false, error: 'Enter a tip amount.' };
  }
  if (!MONEY_INPUT.test(trimmed)) {
    return { ok: false, error: 'Enter a valid amount.' };
  }
  const amount = Number(trimmed);
  if (!Number.isFinite(amount) || amount <= 0) {
    return { ok: false, error: 'Enter a tip amount greater than 0.' };
  }
  if (amount > TIP_MAX_MAJOR) {
    return { ok: false, error: `Amount must not exceed ${TIP_MAX_MAJOR}` };
  }
  const cents = majorToCents(amount);
  if (!Number.isSafeInteger(cents) || cents <= 0) {
    return { ok: false, error: 'Enter a tip amount greater than 0.' };
  }
  return { ok: true, cents, amountMajor: cents / 100 };
}

export function tipRequestBodyForCents(cents: number): HandlerTipRequest {
  return { amount: cents / 100 };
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
  amount: number | undefined | null,
  currency: string | undefined,
): TipReceiptView | undefined {
  const code = usableCurrency(currency);
  if (
    code === undefined
    || typeof amount !== 'number'
    || !Number.isFinite(amount)
    || amount <= 0
  ) {
    return undefined;
  }
  return { amount, currency: code, label: formatMoney(amount, code) };
}

/** receipt.tip_amount is API-confirmed persisted state, not a client guess. */
export function storedTipFromReceipt(
  receipt: TipReceiptLike | undefined,
): TipReceiptView | undefined {
  if (receipt === undefined) return undefined;
  return tipReceiptView(receipt.tip_amount, receipt.currency);
}

/** Only a parsed API tip response may produce the "tip sent" state. */
export function storedTipFromResponse(
  response: HandlerTipResponse | undefined | null,
): TipReceiptView | undefined {
  const tip: ModelRideTip | undefined = response?.tip;
  if (tip === undefined || tip === null) return undefined;
  return tipReceiptView(tip.amount, tip.currency);
}

export function storedTipFromApiTip(
  tip: TipStoredLike | undefined | null,
): TipReceiptView | undefined {
  if (tip === undefined || tip === null) return undefined;
  return tipReceiptView(tip.amount, tip.currency);
}
