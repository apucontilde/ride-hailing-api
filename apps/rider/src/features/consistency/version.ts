/**
 * Pure optimistic-concurrency helpers shared by rider features.
 *
 * The server treats `version` as a non-negative integer starting at 1 (or
 * omitted/0 for preferences before the first save). Expectation headers/body
 * fields are only built from a loaded version, and the local version only
 * advances from a confirmed response — never from an optimistic guess.
 */
export interface ConflictFailureLike {
  readonly status: number;
  readonly code: string;
  readonly message: string;
}

export function parseEntityVersion(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) return undefined;
  return value;
}

/**
 * Builds a wire expectation from a loaded version. Missing/zero versions
 * (e.g. preferences before the first save) omit the expectation entirely.
 */
export function expectationFromVersion(value: unknown): number | undefined {
  const parsed = parseEntityVersion(value);
  return parsed !== undefined && parsed > 0 ? parsed : undefined;
}

/** Applies a response version only when the confirmed response carries a valid one. */
export function nextEntityVersion(
  previous: number | undefined,
  responseValue: unknown,
): number | undefined {
  const parsed = parseEntityVersion(responseValue);
  return parsed !== undefined ? parsed : previous;
}

export function isConflictFailure(value: unknown): value is ConflictFailureLike {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  return record.status === 409
    && record.code === 'CONFLICT'
    && typeof record.message === 'string';
}
