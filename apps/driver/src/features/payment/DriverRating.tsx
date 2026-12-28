import React from 'react';
import { RatingSheet } from '@poc/ui';
import { DRIVER_RATING_COPY, DRIVER_RATING_TEST_IDS } from './rating';

export interface DriverRatingProps {
  readonly busy: boolean;
  readonly error?: string;
  readonly submitted: boolean;
  readonly onSubmit: (score: number, comment?: string) => Promise<boolean>;
  readonly textScale?: number;
}

/** Driver receipt rating: role copy + stable driver selectors over the shared sheet. */
export function DriverRating({
  busy,
  error,
  submitted,
  onSubmit,
  textScale,
}: DriverRatingProps) {
  return (
    <RatingSheet
      {...DRIVER_RATING_COPY}
      testIDs={DRIVER_RATING_TEST_IDS}
      busy={busy}
      error={error}
      submitted={submitted}
      onSubmit={onSubmit}
      textScale={textScale}
    />
  );
}
