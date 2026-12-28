export const RATING_SCORES = [1, 2, 3, 4, 5] as const;

export type RatingScore = (typeof RATING_SCORES)[number];

/** Scores are integers 1..5; the API remains the final validator. */
export function isValidRatingScore(score: unknown): score is RatingScore {
  return typeof score === 'number' && Number.isInteger(score) && score >= 1 && score <= 5;
}

export function normalizeRatingComment(comment: string | undefined): string | undefined {
  if (comment === undefined) return undefined;
  const trimmed = comment.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export interface RatingRequestBody {
  readonly score: number;
  readonly comment?: string;
}

/** The rate request keeps the wire field name `score` and omits an empty comment. */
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
