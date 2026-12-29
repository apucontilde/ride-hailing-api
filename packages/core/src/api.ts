import {
  ApiClient,
  ApiClientBase,
  ApiError,
  ConditionalResponseError,
  OPERATIONS,
  createApiClient,
  type ApiClientConfig,
  type CallArgs,
  type ConditionalCacheStore,
  type ConditionalCallArgs,
  type ConditionalResult,
  type OperationDescriptor,
} from '@ride-hailing/api-client';
import { createSessionConditionalCache, buildConditionalCacheKey } from './conditionalCache.js';
import { isNetworkFailure } from './retry.js';
import { sessionAccountKey, type SessionStore } from './session.js';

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
  if (error instanceof ConditionalResponseError) {
    return new ApiFailure({
      status: 500,
      code: 'INTERNAL',
      message: error.message,
      retryable: true,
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

export interface CoreApiClientConfig extends ApiClientConfig {
  /**
   * Session used to scope the default conditional cache per authenticated
   * account and (unless `refreshSession` is given) to refresh/rotate tokens
   * after a 401. When `token` is omitted the session's token provider is used.
   */
  readonly session?: SessionStore;
  /**
   * Conditional cache override; defaults to an in-memory session-scoped cache
   * when `session` is supplied. Entries are never persisted to disk.
   */
  readonly conditionalCache?: ConditionalCacheStore;
  /**
   * Custom single-flight refresh hook for a 401 retry. Returns true when the
   * caller may retry once with the same request/conditional headers.
   */
  readonly refreshSession?: () => Promise<boolean>;
}

/** Thin error-contract + conditional-runtime layer over the generated client. */
export class CoreApiClient {
  /** Generated typed methods, for callers that wrap them with `use()`. */
  readonly api: ApiClient;
  private readonly base: ApiClientBase;
  private readonly session: SessionStore | undefined;
  private readonly conditionalCache: ConditionalCacheStore | undefined;
  private readonly refreshHook: (() => Promise<boolean>) | undefined;
  private refreshInFlight: Promise<boolean> | null = null;
  private refreshSuspended = false;
  private lastConditionalScope: string | null | undefined;

  constructor(config: CoreApiClientConfig) {
    const baseConfig: ApiClientConfig = {
      ...config,
      token: config.token ?? config.session?.tokenProvider(),
    };
    this.api = createApiClient(baseConfig);
    this.base = new ApiClientBase(baseConfig);
    this.session = config.session;
    this.conditionalCache = config.conditionalCache
      ?? (config.session ? createSessionConditionalCache({ session: config.session }) : undefined);
    this.refreshHook = config.refreshSession;
    if (config.session?.subscribe) {
      let observedScope = this.currentConditionalScope();
      config.session.subscribe(() => {
        const nextScope = this.currentConditionalScope();
        if (nextScope === observedScope) return;
        observedScope = nextScope;
        this.lastConditionalScope = undefined;
        try {
          this.conditionalCache?.clear();
        } catch {
          // Cache clearing is best effort.
        }
      });
    }
  }

  async call<T>(
    operation: OperationDescriptor<T>,
    args: CallArgs = {},
    init: RequestInit = {},
  ): Promise<T> {
    try {
      return await this.executeWithRefresh(operation, () => this.base.call(operation, args, init));
    } catch (error) {
      throw toApiFailure(error);
    }
  }

  /**
   * Conditional GET scoped to the active authenticated account. The cache key
   * is `(account/session, operation id, concrete URL/query)`, so pagination
   * cursors and ride ids never collide; a 304 returns the validated cached
   * payload with `notModified: true` (never ApiError). A 401 refresh re-runs
   * the same conditional request key/headers and resolves a post-retry 304.
   */
  async callConditional<T>(
    operation: OperationDescriptor<T>,
    args: CallArgs = {},
    init: RequestInit = {},
  ): Promise<ConditionalResult<T>> {
    if (operation.method.toUpperCase() !== 'GET') {
      throw new TypeError(`conditional requests require a GET operation (${operation.id} is ${operation.method})`);
    }
    const baseArgs: CallArgs = {
      ...(args.body === undefined ? {} : { body: args.body }),
      ...(args.path === undefined ? {} : { path: args.path }),
      ...(args.query === undefined ? {} : { query: args.query }),
      ...(args.headers === undefined ? {} : { headers: args.headers }),
    };
    const scope = this.currentConditionalScope();
    this.syncConditionalScope(scope);
    const cache = this.conditionalCache;

    if (!cache || scope === null) {
      try {
        const data = await this.executeWithRefresh(operation, () => this.base.call(operation, baseArgs, init));
        return { data, notModified: false, status: 200 };
      } catch (error) {
        throw toApiFailure(error);
      }
    }

    // Pin the key for this logical call so a 401 refresh/retry (which may
    // rotate opaque tokens) sends the exact same If-None-Match/cache key.
    let fixedKey: string | undefined;
    const conditionalArgs: ConditionalCallArgs = {
      ...baseArgs,
      conditional: {
        store: cache,
        key: (context) => {
          if (fixedKey === undefined) {
            fixedKey = buildConditionalCacheKey(scope, context.operationId, context.url);
          }
          return fixedKey;
        },
      },
    };

    try {
      return await this.executeWithRefresh(operation, () =>
        this.base.callConditional(operation, conditionalArgs, init));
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

  /** Run teardown calls without letting a 401 rotate tokens mid-sign-out. */
  async withoutRefresh<T>(work: () => Promise<T>): Promise<T> {
    const previous = this.refreshSuspended;
    this.refreshSuspended = true;
    try {
      return await work();
    } finally {
      this.refreshSuspended = previous;
    }
  }

  private currentConditionalScope(): string | null {
    if (!this.session) return null;
    const key = this.session.accountKey?.() ?? sessionAccountKey(this.session.accessToken());
    return key && key.trim().length > 0 ? key : null;
  }

  private syncConditionalScope(scope: string | null): void {
    if (scope === this.lastConditionalScope) return;
    this.lastConditionalScope = scope;
    try {
      this.conditionalCache?.clear();
    } catch {
      // Cache clearing is best effort; session-scoped caches also self-sync.
    }
  }

  private async executeWithRefresh<R>(
    operation: OperationDescriptor<unknown>,
    run: () => Promise<R>,
  ): Promise<R> {
    const tokenBefore = this.session?.accessToken();
    const accountBefore = this.currentConditionalScope();
    try {
      return await run();
    } catch (error) {
      const failure = toApiFailure(error);
      if (failure.status !== 401 || !this.shouldRefresh(operation)) throw error;

      const currentToken = this.session?.accessToken();
      const accountNow = this.currentConditionalScope();
      if (
        this.session !== undefined
        && accountBefore !== null
        && accountNow !== accountBefore
      ) {
        // The logical caller's session was signed out or replaced by another
        // account while the request was in flight: never replay it with a
        // different identity.
        throw error;
      }
      const rotatedByAnotherRequest = this.session !== undefined
        && tokenBefore !== undefined
        && currentToken !== undefined
        && currentToken !== tokenBefore
        && accountNow === accountBefore;
      const refreshed = rotatedByAnotherRequest ? true : await this.refreshCredentials();
      if (!refreshed) throw error;
      if (
        this.session !== undefined
        && accountBefore !== null
        && this.currentConditionalScope() !== accountBefore
      ) {
        throw error;
      }

      const retryAccessToken = this.session?.accessToken();
      try {
        return await run();
      } catch (retryError) {
        const retryFailure = toApiFailure(retryError);
        if (
          retryFailure.status === 401
          && this.session !== undefined
          && retryAccessToken !== undefined
          && this.session.accessToken() === retryAccessToken
          && (accountBefore === null || this.currentConditionalScope() === accountBefore)
        ) {
          // The refresh succeeded but the retried request is still unauthorized:
          // the stored session is invalid and callers must return to login.
          await this.clearSession();
        }
        throw retryError;
      }
    }
  }

  private shouldRefresh(operation: OperationDescriptor<unknown>): boolean {
    if (this.refreshSuspended) return false;
    if (!operation.auth) return false;
    if (this.session === undefined && this.refreshHook === undefined) return false;
    return operation.id !== OPERATIONS.postAuthRefresh.id
      && operation.id !== OPERATIONS.postAuthLogout.id;
  }

  private refreshCredentials(): Promise<boolean> {
    if (this.refreshInFlight !== null) return this.refreshInFlight;
    const hook = this.refreshHook;
    if (hook) {
      this.refreshInFlight = Promise.resolve()
        .then(() => hook())
        .catch(() => false)
        .finally(() => {
          this.refreshInFlight = null;
        });
      return this.refreshInFlight;
    }
    if (!this.session) return Promise.resolve(false);
    this.refreshInFlight = this.performRefresh().finally(() => {
      this.refreshInFlight = null;
    });
    return this.refreshInFlight;
  }

  private sessionStillMatches(refreshToken: string, accountBefore: string | null): boolean {
    const session = this.session;
    if (!session) return false;
    if (session.refreshToken() !== refreshToken) return false;
    return this.currentConditionalScope() === accountBefore;
  }

  private async performRefresh(): Promise<boolean> {
    const session = this.session;
    if (!session) return false;
    const refreshToken = session.refreshToken();
    const accountBefore = this.currentConditionalScope();
    if (!refreshToken) {
      if (accountBefore !== null) {
        await this.clearSession();
      }
      return false;
    }
    try {
      const pair = await this.base.call(OPERATIONS.postAuthRefresh, {
        body: { refresh_token: refreshToken },
      });
      if (!this.sessionStillMatches(refreshToken, accountBefore)) return false;
      if (!pair.access_token || !pair.refresh_token) {
        await this.clearSession();
        return false;
      }
      const next = {
        accessToken: pair.access_token,
        refreshToken: pair.refresh_token,
      };
      if (session.replaceTokens) await session.replaceTokens(next);
      else await session.save(next);
      return true;
    } catch {
      if (this.sessionStillMatches(refreshToken, accountBefore)) {
        await this.clearSession();
      }
      return false;
    }
  }

  private async clearSession(): Promise<void> {
    if (!this.session) return;
    try {
      await this.session.clear();
    } catch {
      // Best effort: storage failures must not hide the auth failure.
    }
  }
}

export function createCoreApiClient(config: CoreApiClientConfig): CoreApiClient {
  return new CoreApiClient(config);
}
