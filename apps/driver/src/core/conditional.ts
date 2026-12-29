/** Helpers for consuming the shared conditional GET result shape. */

export interface ConditionalRead<T> {
  readonly data: T;
  readonly notModified: boolean;
}

export function isConditionalRead<T = unknown>(value: unknown): value is ConditionalRead<T> {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  return typeof record.notModified === 'boolean' && 'data' in record;
}

/**
 * Accepts either a shared ConditionalResult or a plain response (so existing
 * flow mocks keep working) and normalizes the outcome.
 */
export function unwrapConditionalRead<T = unknown>(
  value: ConditionalRead<T> | T,
): ConditionalRead<T> {
  if (isConditionalRead<T>(value)) {
    return { data: value.data, notModified: value.notModified };
  }
  return { data: value as T, notModified: false };
}

/** A bodyless 304 keeps the currently rendered snapshot when one exists. */
export function retainOnNotModified<T>(current: T | null, incoming: T, notModified: boolean): T {
  return notModified && current !== null ? current : incoming;
}
