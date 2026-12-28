import type { RatingTestIDs } from '@poc/ui';

/**
 * Driver selector contract for the shared rating sheet. The score prefix plus
 * the explicit keys preserve every committed `driver-*` selector.
 */
export const DRIVER_RATING_TEST_IDS: RatingTestIDs = {
  scorePrefix: 'driver-rate',
  comment: 'driver-rate-comment',
  submit: 'driver-rate-submit',
  submitted: 'driver-rating-submitted',
  error: 'driver-rating-error',
};

export const DRIVER_RATING_COPY = {
  title: 'Rate rider',
  commentPlaceholder: 'What should the rider know?',
} as const;

export function driverRatingEntryLabel(submitted: boolean, open: boolean): string {
  if (submitted) return 'Rating submitted';
  return open ? 'Close rating' : 'Rate rider';
}

export function driverRatingEntryIcon(
  submitted: boolean,
  open: boolean,
): 'check' | 'x' | 'star' {
  if (submitted) return 'check';
  return open ? 'x' : 'star';
}

export function isDriverRatingEntryDisabled(busy: boolean, submitted: boolean): boolean {
  return busy || submitted;
}

export function driverRatingEntryHint(submitted: boolean): string {
  return submitted
    ? 'The rider rating was submitted'
    : 'Opens a 1 to 5 star rating';
}
