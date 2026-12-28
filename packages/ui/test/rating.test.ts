import { describe, expect, it } from 'vitest';
import {
  RATING_COPY_DEFAULTS,
  RATING_SCORES,
  canSubmitRating,
  createRatingSubmitGate,
  isValidRatingScore,
  normalizeRatingComment,
  ratingRequestBody,
  ratingScoreTestID,
  ratingSubmitSucceeded,
  resolveRatingCopy,
  resolveRatingTestIDs,
} from '../src/components/rating';

describe('shared rating helpers', () => {
  it('accepts only integer scores from 1 through 5 and starts with no default score', () => {
    expect(RATING_SCORES).toEqual([1, 2, 3, 4, 5]);
    for (const score of RATING_SCORES) {
      expect(isValidRatingScore(score)).toBe(true);
    }
    for (const score of [0, 6, -1, 2.5, Number.NaN, Number.POSITIVE_INFINITY, '5', undefined, null]) {
      expect(isValidRatingScore(score)).toBe(false);
    }
    expect(canSubmitRating(undefined, false, false)).toBe(false);
  });

  it('omits empty or whitespace-only comments and trims provided ones', () => {
    expect(normalizeRatingComment(undefined)).toBeUndefined();
    expect(normalizeRatingComment('')).toBeUndefined();
    expect(normalizeRatingComment('   ')).toBeUndefined();
    expect(normalizeRatingComment('  Smooth trip  ')).toBe('Smooth trip');
    expect(ratingRequestBody(4)).toEqual({ score: 4 });
    expect(ratingRequestBody(4, '')).toEqual({ score: 4 });
    expect(ratingRequestBody(4, '  ')).toEqual({ score: 4 });
    expect(ratingRequestBody(4, '  Smooth trip  ')).toEqual({ score: 4, comment: 'Smooth trip' });
  });

  it('blocks submit without a valid score, while busy, or after submission', () => {
    expect(canSubmitRating(5, false, false)).toBe(true);
    expect(canSubmitRating(1, false, false)).toBe(true);
    expect(canSubmitRating(undefined, false, false)).toBe(false);
    expect(canSubmitRating(0, false, false)).toBe(false);
    expect(canSubmitRating(6, false, false)).toBe(false);
    expect(canSubmitRating(5, true, false)).toBe(false);
    expect(canSubmitRating(5, false, true)).toBe(false);
  });

  it('treats only false as an explicit failed submit result', () => {
    expect(ratingSubmitSucceeded(false)).toBe(false);
    expect(ratingSubmitSucceeded(true)).toBe(true);
    expect(ratingSubmitSucceeded(undefined)).toBe(true);
  });

  it('allows only one in-flight submit at a time', () => {
    const gate = createRatingSubmitGate();
    expect(gate.isLocked()).toBe(false);
    expect(gate.tryLock()).toBe(true);
    expect(gate.isLocked()).toBe(true);
    expect(gate.tryLock()).toBe(false);
    expect(gate.tryLock()).toBe(false);
    gate.release();
    expect(gate.isLocked()).toBe(false);
    expect(gate.tryLock()).toBe(true);
    gate.release();
  });
});

describe('shared rating selector props', () => {
  it('derives uniform selectors from a neutral caller prefix', () => {
    const ids = resolveRatingTestIDs('trip-rating', undefined);
    expect(ids).toEqual({
      root: 'trip-rating',
      scorePrefix: 'trip-rating',
      comment: 'trip-rating-comment',
      submit: 'trip-rating-submit',
      submitted: 'trip-rating-submitted',
      error: 'trip-rating-error',
    });
    expect(RATING_SCORES.map((score) => ratingScoreTestID(ids, score))).toEqual([
      'trip-rating-score-1',
      'trip-rating-score-2',
      'trip-rating-score-3',
      'trip-rating-score-4',
      'trip-rating-score-5',
    ]);
  });

  it('preserves explicit non-uniform selectors without inventing a root', () => {
    const ids = resolveRatingTestIDs(undefined, {
      scorePrefix: 'trip-rate',
      comment: 'trip-rate-comment',
      submit: 'trip-rate-submit',
      submitted: 'trip-rating-submitted',
      error: 'trip-rating-error',
    });
    expect(ids.root).toBeUndefined();
    expect(ids.comment).toBe('trip-rate-comment');
    expect(ids.submit).toBe('trip-rate-submit');
    expect(ids.submitted).toBe('trip-rating-submitted');
    expect(ids.error).toBe('trip-rating-error');
    expect(ratingScoreTestID(ids, 3)).toBe('trip-rate-score-3');
  });

  it('lets explicit overrides win over a prefix and leaves all ids undefined without either', () => {
    const overridden = resolveRatingTestIDs('trip-rating', {
      root: 'custom-root',
      scorePrefix: 'custom-rate',
      submitted: 'custom-done',
    });
    expect(overridden).toEqual({
      root: 'custom-root',
      scorePrefix: 'custom-rate',
      comment: 'trip-rating-comment',
      submit: 'trip-rating-submit',
      submitted: 'custom-done',
      error: 'trip-rating-error',
    });
    expect(ratingScoreTestID(overridden, 5)).toBe('custom-rate-score-5');

    const empty = resolveRatingTestIDs(undefined, undefined);
    expect(empty).toEqual({
      root: undefined,
      scorePrefix: undefined,
      comment: undefined,
      submit: undefined,
      submitted: undefined,
      error: undefined,
    });
    expect(ratingScoreTestID(empty, 1)).toBeUndefined();
  });
});

describe('shared rating copy props', () => {
  it('supplies neutral defaults including the Trip Rating eyebrow and submitted copy', () => {
    expect(resolveRatingCopy({ title: 'Rate this trip' })).toEqual({
      title: 'Rate this trip',
      eyebrow: 'TRIP RATING',
      commentLabel: 'Optional comment',
      commentPlaceholder: 'What should we know?',
      submitLabel: 'Submit rating',
      busyLabel: 'Submitting…',
      submittedLabel: 'Rating submitted',
      scoreAccessibilityLabel: RATING_COPY_DEFAULTS.scoreAccessibilityLabel,
    });
    expect(RATING_COPY_DEFAULTS.scoreAccessibilityLabel(4)).toBe('4 of 5 stars');
  });

  it('uses every caller-supplied copy prop over the defaults', () => {
    const copy = resolveRatingCopy({
      title: 'Rate the host',
      eyebrow: 'YOUR RATING',
      commentLabel: 'Leave a note',
      commentPlaceholder: 'Anything to add?',
      submitLabel: 'Send rating',
      busyLabel: 'Sending…',
      submittedLabel: 'Thanks for rating',
      scoreAccessibilityLabel: (score) => `Select ${String(score)} stars`,
    });
    expect(copy).toEqual({
      title: 'Rate the host',
      eyebrow: 'YOUR RATING',
      commentLabel: 'Leave a note',
      commentPlaceholder: 'Anything to add?',
      submitLabel: 'Send rating',
      busyLabel: 'Sending…',
      submittedLabel: 'Thanks for rating',
      scoreAccessibilityLabel: expect.any(Function),
    });
    expect(copy.scoreAccessibilityLabel(2)).toBe('Select 2 stars');
  });
});
