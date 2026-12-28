export type OfferCountdownState = '100' | '50' | '0';

export function countdownStateFrom(
  secondsRemaining: number | undefined,
  totalSeconds: number | undefined,
): OfferCountdownState | undefined {
  if (secondsRemaining === undefined || totalSeconds === undefined || totalSeconds <= 0) return undefined;
  if (secondsRemaining <= 0) return '0';
  const ratio = secondsRemaining / totalSeconds;
  return ratio <= 0.5 ? '50' : '100';
}
