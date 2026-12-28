import { describe, expect, it } from 'vitest';
import {
  RATING_SCORES,
  canSubmitRating,
  isValidRatingScore,
  normalizeRatingComment,
  ratingRequestBody,
} from '../src/features/ride/rating';

describe('ride rating helpers', () => {
  it('accepts only integer scores from 1 through 5', () => {
    expect(RATING_SCORES).toEqual([1, 2, 3, 4, 5]);
    for (const score of RATING_SCORES) {
      expect(isValidRatingScore(score)).toBe(true);
    }
    for (const score of [0, 6, -1, 2.5, Number.NaN, Number.POSITIVE_INFINITY, '5', undefined, null]) {
      expect(isValidRatingScore(score)).toBe(false);
    }
  });

  it('omits empty or whitespace-only comments and trims provided ones', () => {
    expect(normalizeRatingComment(undefined)).toBeUndefined();
    expect(normalizeRatingComment('')).toBeUndefined();
    expect(normalizeRatingComment('   ')).toBeUndefined();
    expect(normalizeRatingComment('  Great ride  ')).toBe('Great ride');
    expect(ratingRequestBody(4)).toEqual({ score: 4 });
    expect(ratingRequestBody(4, '')).toEqual({ score: 4 });
    expect(ratingRequestBody(4, '  ')).toEqual({ score: 4 });
    expect(ratingRequestBody(4, '  Great ride  ')).toEqual({ score: 4, comment: 'Great ride' });
  });

  it('blocks submit while in flight, after submission, or without a valid score', () => {
    expect(canSubmitRating(5, false, false)).toBe(true);
    expect(canSubmitRating(undefined, false, false)).toBe(false);
    expect(canSubmitRating(0, false, false)).toBe(false);
    expect(canSubmitRating(6, false, false)).toBe(false);
    expect(canSubmitRating(5, true, false)).toBe(false);
    expect(canSubmitRating(5, false, true)).toBe(false);
  });
});
