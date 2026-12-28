export type OfferCountdownState = '100' | '50' | '0';

/**
 * Fixed user-facing copy when the API supplies no valid offer expiry. Keep
 * internal/protocol wording out of the offer card: this phrase must never
 * contain "waiting", "server", "API", or "countdown".
 */
export const OFFER_EXPIRY_UNAVAILABLE_TEXT = 'Offer expiry unavailable';
/** Matching screen-reader announcement for the no-expiry state. */
export const OFFER_EXPIRY_UNAVAILABLE_ANNOUNCEMENT = 'Offer expiry unavailable. Accept or pass.';

export interface OfferCountdownCopy {
  readonly stateLabel: string;
  readonly countdownText: string;
  readonly liveLabel: string;
}

export function countdownStateFrom(
  secondsRemaining: number | undefined,
  totalSeconds: number | undefined,
): OfferCountdownState | undefined {
  if (secondsRemaining === undefined || totalSeconds === undefined || totalSeconds <= 0) return undefined;
  if (secondsRemaining <= 0) return '0';
  const ratio = secondsRemaining / totalSeconds;
  return ratio <= 0.5 ? '50' : '100';
}

/**
 * Centralized offer-expiry copy. A missing/undefined state means no valid API
 * expiry: ignore any caller label (which may be stale or protocol-facing) and
 * show the one fixed honest phrase plus its matching announcement. A real
 * expiry keeps the existing percentage / formatted clock / expired copy.
 */
export function offerCountdownCopy(
  state: OfferCountdownState | undefined,
  countdownLabel: string | undefined,
): OfferCountdownCopy {
  if (state === undefined) {
    return {
      stateLabel: OFFER_EXPIRY_UNAVAILABLE_TEXT,
      countdownText: OFFER_EXPIRY_UNAVAILABLE_TEXT,
      liveLabel: OFFER_EXPIRY_UNAVAILABLE_ANNOUNCEMENT,
    };
  }
  const liveLabel = state === '0'
    ? 'Ride offer expired.'
    : state === '50'
      ? 'Ride offer: 50 percent of response time remaining.'
      : 'Ride offer: 100 percent of response time remaining.';
  return {
    stateLabel: `${state}%`,
    countdownText: state === '0' ? 'Offer expired' : countdownLabel ?? '--:--',
    liveLabel,
  };
}
