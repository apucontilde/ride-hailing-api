export const RATING_SCORES = [1, 2, 3, 4, 5] as const;

export type RatingScore = (typeof RATING_SCORES)[number];

/** Scores are integers 1..5; the API remains the final validator. */
export function isValidRatingScore(score: unknown): score is RatingScore {
  return typeof score === 'number' && Number.isInteger(score) && score >= 1 && score <= 5;
}

/** Trim comment copy; an empty or whitespace-only comment is omitted entirely. */
export function normalizeRatingComment(comment: string | undefined): string | undefined {
  if (comment === undefined) return undefined;
  const trimmed = comment.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export interface RatingRequestBody {
  readonly score: number;
  readonly comment?: string;
}

/** The wire shape keeps `score` and omits an empty comment. */
export function ratingRequestBody(score: number, comment?: string): RatingRequestBody {
  const normalized = normalizeRatingComment(comment);
  return normalized === undefined ? { score } : { score, comment: normalized };
}

/** Guards submit against invalid selection, an in-flight write, and duplicates. */
export function canSubmitRating(
  score: number | undefined,
  busy: boolean,
  submitted: boolean,
): boolean {
  return !busy && !submitted && isValidRatingScore(score);
}

/**
 * `false` is the only explicit failure result. `true` and a void/no-result
 * handler both complete successfully; thrown errors are handled by the caller.
 */
export function ratingSubmitSucceeded(result: boolean | void): boolean {
  return result !== false;
}

export interface RatingSubmitGate {
  /** Acquires the single-flight lock; returns false when a submit is pending. */
  tryLock(): boolean;
  release(): void;
  isLocked(): boolean;
}

/** One mutable single-flight gate owned by a mounted rating form. */
export function createRatingSubmitGate(): RatingSubmitGate {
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
    isLocked: () => locked,
  };
}

export interface RatingTestIDs {
  /** Root mounted container selector. */
  readonly root?: string;
  /**
   * Prefix for the five star buttons: `${scorePrefix}-score-1` ...
   * `${scorePrefix}-score-5`. Defaults to the shared `testIDPrefix`.
   */
  readonly scorePrefix?: string;
  readonly comment?: string;
  readonly submit?: string;
  readonly submitted?: string;
  readonly error?: string;
}

export interface ResolvedRatingTestIDs {
  readonly root?: string;
  readonly scorePrefix?: string;
  readonly comment?: string;
  readonly submit?: string;
  readonly submitted?: string;
  readonly error?: string;
}

/**
 * Resolves caller-owned selector contracts without hardcoding any app name.
 * A uniform prefix generates every selector; explicit overrides preserve
 * non-uniform contracts while leaving omitted keys undefined without a prefix.
 */
export function resolveRatingTestIDs(
  testIDPrefix: string | undefined,
  testIDs: RatingTestIDs | undefined,
): ResolvedRatingTestIDs {
  const scorePrefix = testIDs?.scorePrefix ?? testIDPrefix;
  return {
    root: testIDs?.root ?? testIDPrefix,
    scorePrefix,
    comment: testIDs?.comment ?? (testIDPrefix === undefined ? undefined : `${testIDPrefix}-comment`),
    submit: testIDs?.submit ?? (testIDPrefix === undefined ? undefined : `${testIDPrefix}-submit`),
    submitted:
      testIDs?.submitted ?? (testIDPrefix === undefined ? undefined : `${testIDPrefix}-submitted`),
    error: testIDs?.error ?? (testIDPrefix === undefined ? undefined : `${testIDPrefix}-error`),
  };
}

export function ratingScoreTestID(
  testIDs: ResolvedRatingTestIDs,
  score: RatingScore,
): string | undefined {
  if (testIDs.scorePrefix === undefined) return undefined;
  return `${testIDs.scorePrefix}-score-${String(score)}`;
}

export const RATING_COPY_DEFAULTS = {
  eyebrow: 'TRIP RATING',
  commentLabel: 'Optional comment',
  commentPlaceholder: 'What should we know?',
  submitLabel: 'Submit rating',
  busyLabel: 'Submitting…',
  submittedLabel: 'Rating submitted',
  scoreAccessibilityLabel: (score: RatingScore): string => `${String(score)} of 5 stars`,
} as const;

export interface RatingCopyProps {
  /** Caller-owned subject copy, e.g. who or what is being rated. */
  readonly title: string;
  readonly eyebrow?: string;
  readonly commentLabel?: string;
  readonly commentPlaceholder?: string;
  readonly submitLabel?: string;
  readonly busyLabel?: string;
  readonly submittedLabel?: string;
  readonly scoreAccessibilityLabel?: (score: RatingScore) => string;
}

export interface ResolvedRatingCopy {
  readonly title: string;
  readonly eyebrow: string;
  readonly commentLabel: string;
  readonly commentPlaceholder: string;
  readonly submitLabel: string;
  readonly busyLabel: string;
  readonly submittedLabel: string;
  readonly scoreAccessibilityLabel: (score: RatingScore) => string;
}

export function resolveRatingCopy(copy: RatingCopyProps): ResolvedRatingCopy {
  return {
    title: copy.title,
    eyebrow: copy.eyebrow ?? RATING_COPY_DEFAULTS.eyebrow,
    commentLabel: copy.commentLabel ?? RATING_COPY_DEFAULTS.commentLabel,
    commentPlaceholder: copy.commentPlaceholder ?? RATING_COPY_DEFAULTS.commentPlaceholder,
    submitLabel: copy.submitLabel ?? RATING_COPY_DEFAULTS.submitLabel,
    busyLabel: copy.busyLabel ?? RATING_COPY_DEFAULTS.busyLabel,
    submittedLabel: copy.submittedLabel ?? RATING_COPY_DEFAULTS.submittedLabel,
    scoreAccessibilityLabel:
      copy.scoreAccessibilityLabel ?? RATING_COPY_DEFAULTS.scoreAccessibilityLabel,
  };
}
