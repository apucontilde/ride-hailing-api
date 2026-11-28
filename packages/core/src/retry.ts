import { ApiError } from '@ride-hailing/api-client';

/** 5xx is an outage and 429 is throttling; 4xx is caller-fixable. */
export function isRetryableStatus(status: number): boolean {
  return status >= 500 || status === 429;
}

/** A thrown TypeError is a fetch/network failure, not a user error. */
export function isNetworkFailure(error: unknown): boolean {
  return error instanceof TypeError;
}

export function isRetryable(error: unknown): boolean {
  if (error instanceof ApiError) return error.isRetryable;
  if (typeof error === 'object' && error !== null && 'retryable' in error) {
    const retryable = (error as { readonly retryable?: unknown }).retryable;
    if (typeof retryable === 'boolean') return retryable;
  }
  return isNetworkFailure(error);
}

export interface BackoffOptions {
  readonly baseDelayMs: number;
  readonly maxDelayMs: number;
  readonly factor?: number;
}

/** attempt is 1-based: the first failure waits baseDelayMs. */
export function retryDelay(attempt: number, options: BackoffOptions): number {
  const factor = options.factor ?? 2;
  const raw = options.baseDelayMs * Math.pow(factor, Math.max(0, attempt - 1));
  return Math.min(raw, options.maxDelayMs);
}

export interface RetryOptions extends BackoffOptions {
  readonly maxAttempts: number;
  readonly shouldRetry?: (error: unknown, attempt: number) => boolean;
  /** Injectable for deterministic tests. */
  readonly delay?: (ms: number) => Promise<void>;
}

export const DEFAULT_RETRY_OPTIONS: Readonly<Omit<RetryOptions, 'baseDelayMs' | 'maxDelayMs'> & BackoffOptions> = {
  maxAttempts: 3,
  baseDelayMs: 300,
  maxDelayMs: 5_000,
  factor: 2,
};

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => {
    globalThis.setTimeout(resolve, ms);
  });
}

/** Never retries a 4xx unless the caller explicitly overrides shouldRetry. */
export async function withRetry<T>(
  operation: () => Promise<T>,
  options: RetryOptions = DEFAULT_RETRY_OPTIONS,
): Promise<T> {
  if (options.maxAttempts < 1) throw new RangeError('maxAttempts must be at least 1.');
  const delay = options.delay ?? wait;

  for (let attempt = 1; ; attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      const canRetry = attempt < options.maxAttempts
        && (options.shouldRetry?.(error, attempt) ?? isRetryable(error));
      if (!canRetry) throw error;
      await delay(retryDelay(attempt, options));
    }
  }
}
