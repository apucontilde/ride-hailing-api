import {
  ApiClient,
  ApiClientBase,
  ApiError,
  createApiClient,
  type ApiClientConfig,
  type CallArgs,
  type OperationDescriptor,
} from '@ride-hailing/api-client';
import { isNetworkFailure } from './retry.js';

/**
 * Public fallback for failures with no HTTP envelope (offline, aborted fetch).
 * Exception text, causes and stacks are never copied into a user-facing message.
 */
export const NETWORK_FAILURE_MESSAGE = 'The service is unavailable. Please try again.';

export interface ApiFailureInfo {
  readonly status: number;
  readonly code: string;
  readonly message: string;
  readonly retryable: boolean;
}

/** The only error shape shared packages hand to screens. */
export class ApiFailure extends Error {
  readonly status: number;
  readonly code: string;
  readonly retryable: boolean;

  constructor(info: ApiFailureInfo) {
    super(info.message);
    this.name = 'ApiFailure';
    this.status = info.status;
    this.code = info.code;
    this.retryable = info.retryable;
  }
}

/**
 * ApiError already holds the parsed `error.code` / `error.message` from the
 * envelope. We copy only those public fields; the original error is discarded,
 * so no internal exception text can reach the UI.
 */
export function toApiFailure(error: unknown): ApiFailure {
  if (error instanceof ApiFailure) return error;
  if (error instanceof ApiError) {
    return new ApiFailure({
      status: error.status,
      code: error.code,
      message: error.message,
      retryable: error.isRetryable,
    });
  }
  return new ApiFailure({
    status: 0,
    code: 'INTERNAL',
    message: NETWORK_FAILURE_MESSAGE,
    retryable: isNetworkFailure(error),
  });
}

/** The same {"error":{"code","message"}} envelope the API sends. */
export function toErrorEnvelope(failure: ApiFailure): {
  error: { code: string; message: string };
} {
  return { error: { code: failure.code, message: failure.message } };
}

/**
 * One canonical invalid-credentials message shared by the rider and driver
 * apps, so a bad sign-in reads identically in both. Every other failure keeps
 * the API's public message verbatim.
 */
export const INVALID_CREDENTIALS_MESSAGE = 'Invalid email or password.';

/** Public login-failure copy: the shared text for bad credentials, else the API's message. */
export function loginFailureMessage(error: unknown): string {
  const failure = toApiFailure(error);
  return failure.code === 'UNAUTHORIZED' ? INVALID_CREDENTIALS_MESSAGE : failure.message;
}

export type CoreApiClientConfig = ApiClientConfig;

/** Thin error-contract layer over the generated client. */
export class CoreApiClient {
  /** Generated typed methods, for callers that wrap them with `use()`. */
  readonly api: ApiClient;
  private readonly base: ApiClientBase;

  constructor(config: CoreApiClientConfig) {
    this.api = createApiClient(config);
    this.base = new ApiClientBase(config);
  }

  async call<T>(
    operation: OperationDescriptor<T>,
    args: CallArgs = {},
    init: RequestInit = {},
  ): Promise<T> {
    try {
      return await this.base.call(operation, args, init);
    } catch (error) {
      throw toApiFailure(error);
    }
  }

  /** Map errors from a generated method call to the public failure contract. */
  async use<T>(operation: () => Promise<T>): Promise<T> {
    try {
      return await operation();
    } catch (error) {
      throw toApiFailure(error);
    }
  }
}

export function createCoreApiClient(config: CoreApiClientConfig): CoreApiClient {
  return new CoreApiClient(config);
}
