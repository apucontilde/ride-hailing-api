import { toApiFailure } from '@poc/core';

/** Only the API's public message may reach the UI. */
export function publicMessage(error: unknown): string {
  return toApiFailure(error).message;
}

export function isRetryable(error: unknown): boolean {
  return toApiFailure(error).retryable;
}
