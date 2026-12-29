export type OfferCountdownState = '100' | '50' | '0';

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
 * Centralized offer-expiry copy for a server-backed countdown. A missing
 * expiry is hidden by the card (state undefined) rather than replaced with a
 * permanent unavailable label.
 */
export function offerCountdownCopy(
  state: OfferCountdownState,
  countdownLabel: string | undefined,
): OfferCountdownCopy {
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
