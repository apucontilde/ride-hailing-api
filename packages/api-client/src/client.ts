// Hand-written transport for the generated client. The wire contract is the
// Go API: every non-2xx body is {"error":{"code","message"}}, and message is
// public text safe to render verbatim.
import { z } from 'zod';
import { isRetryableErrorCode } from './generated/errors.js';
import { HandlerErrorResponseSchema } from './generated/schemas.js';

export interface ApiClientConfig {
  /** Origin only, e.g. http://localhost:8080. A trailing /api/v1 is tolerated. */
  baseUrl: string;
  /** JWT access token, or a function resolved per request. */
  token?: string | (() => string | undefined);
  /** Injectable for tests; defaults to globalThis.fetch. */
  fetch?: typeof fetch;
  /** Validate 2xx payloads with the generated Zod schemas (default: true). */
  validateResponses?: boolean;
  /** Validate request bodies with the generated Zod schemas (default: false). */
  validateRequests?: boolean;
}

export interface OperationDescriptor<T> {
  readonly id: string;
  readonly specOperationId: string;
  readonly method: string;
  readonly path: string;
  readonly successStatuses: readonly number[];
  readonly errorStatuses: readonly number[];
  readonly auth: boolean;
  /** True when the API requires an Idempotency-Key header for this mutation. */
  readonly idempotencyKeyRequired?: boolean;
  readonly requestBodySchema?: z.ZodTypeAny;
  readonly response: z.ZodType<T>;
}

/** One validated representation retained for conditional GET revalidation. */
export interface ConditionalCacheEntry<T = unknown> {
  /** Validator echoed in `If-None-Match` on the next request. */
  readonly etag: string;
  /** Parsed (and, when enabled, Zod-validated) response payload. */
  readonly data: T;
  /** Response `Cache-Control` header that produced this entry. */
  readonly cacheControl?: string;
}

/**
 * In-memory cache port for conditional GETs. Entries must never be persisted to
 * disk by default; the shared session cache lives in process memory only.
 */
export interface ConditionalCacheStore {
  get(key: string): ConditionalCacheEntry | undefined;
  set(key: string, entry: ConditionalCacheEntry): void;
  delete(key: string): void;
  clear(): void;
}

/** Concrete request identity passed to a caller-supplied cache key function. */
export interface ConditionalRequestContext {
  readonly operationId: string;
  readonly specOperationId: string;
  readonly method: string;
  /** Fully resolved URL including the serialized query string. */
  readonly url: string;
}

export interface ConditionalRequestOptions {
  /** Store holding validated payloads + validators. */
  readonly store: ConditionalCacheStore;
  /**
   * Caller-provided cache key, or a function deriving one from the operation
   * and concrete resolved URL/query. Must be stable across a 401 retry.
   */
  readonly key: string | ((request: ConditionalRequestContext) => string);
}

export interface CallArgs {
  body?: unknown;
  path?: Readonly<Record<string, string | number>>;
  query?: Readonly<Record<string, unknown>>;
  headers?: Record<string, string>;
  /** Opt-in conditional GET caching. Ignored by non-GET operations (rejected). */
  conditional?: ConditionalRequestOptions;
}

export type ConditionalCallArgs = Omit<CallArgs, 'conditional'> & {
  readonly conditional: ConditionalRequestOptions;
};

/** Outcome of a conditional GET; `notModified` is true when a bodyless 304 reused cache. */
export interface ConditionalResult<T> {
  readonly data: T;
  readonly notModified: boolean;
  /** HTTP status that resolved the data: 200, 204 or 304. */
  readonly status: number;
  readonly etag?: string;
  readonly cacheControl?: string;
}

export function defineOperation<T>(operation: OperationDescriptor<T>): OperationDescriptor<T> {
  return operation;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly body: unknown;

  constructor(status: number, code: string, message: string, body?: unknown) {
    super(message, body === undefined ? undefined : { cause: body });
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.body = body;
  }

  /**
   * Retryability follows the generated error registry (x-error-registry in
   * docs/openapi.json), not a blanket "every 5xx is retryable" rule. Registered
   * codes use their canonical flag (e.g. PAYMENT_UNAVAILABLE is 503 but
   * non-retryable; RATE_LIMITED and INTERNAL are retryable). Unregistered
   * future codes fall back to status >= 500 || 429.
   */
  get isRetryable(): boolean {
    const registered = isRetryableErrorCode(this.code);
    if (registered !== undefined) return registered;
    return this.status >= 500 || this.status === 429;
  }
}

export const CONDITIONAL_CACHE_UNAVAILABLE_MESSAGE =
  'The cached response is unavailable. Please try again.';

/**
 * Raised only when a server insists on 304 even though no validated cached
 * representation exists (even after one unconditional retry). A valid 304
 * reusing the cache is a successful outcome and never throws ApiError.
 */
export class ConditionalResponseError extends Error {
  readonly status = 304;
  readonly code = 'CONDITIONAL_CACHE_UNAVAILABLE';

  constructor(message: string = CONDITIONAL_CACHE_UNAVAILABLE_MESSAGE) {
    super(message);
    this.name = 'ConditionalResponseError';
  }
}

/** Simple private in-memory store for standalone ApiClientBase callers/tests. */
export function createMemoryConditionalCache(): ConditionalCacheStore {
  const entries = new Map<string, ConditionalCacheEntry>();
  return {
    get(key) {
      return entries.get(key);
    },
    set(key, entry) {
      entries.set(key, entry);
    },
    delete(key) {
      entries.delete(key);
    },
    clear() {
      entries.clear();
    },
  };
}

function normalizeBaseUrl(baseUrl: string): URL {
  const trimmed = baseUrl.replace(/\/+$/, '');
  const originPath = trimmed.replace(/\/api\/v1$/, '');
  return new URL(`${originPath}/`);
}

function fallbackCode(status: number): string {
  if (status === 400) return 'BAD_REQUEST';
  if (status === 401) return 'UNAUTHORIZED';
  if (status === 404) return 'NOT_FOUND';
  if (status === 409) return 'CONFLICT';
  if (status === 422) return 'VALIDATION_ERROR';
  if (status === 429) return 'RATE_LIMITED';
  return 'INTERNAL';
}

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return undefined;
  }
}

function normalizeEtag(value: string | null | undefined): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function hasCacheDirective(cacheControl: string | undefined, directive: string): boolean {
  if (!cacheControl) return false;
  return cacheControl.split(',').some((part) => {
    const token = part.trim().split('=')[0]?.trim().toLowerCase();
    return token === directive;
  });
}

interface PreparedRequest {
  readonly url: URL;
  readonly headers: Headers;
  readonly body: string | undefined;
  readonly fetchFn: typeof fetch;
}

export class ApiClientBase {
  constructor(private readonly config: ApiClientConfig) {}

  /**
   * Ordinary call. When `args.conditional` is supplied on a GET operation the
   * request uses the conditional cache path and returns just the parsed data;
   * use {@link callConditional} to also receive ETag/304 metadata.
   */
  async call<T>(operation: OperationDescriptor<T>, args: CallArgs = {}, init: RequestInit = {}): Promise<T> {
    if (args.conditional) {
      const result = await this.executeConditional(operation, { ...args, conditional: args.conditional }, init);
      return result.data;
    }
    return this.execute(operation, args, init);
  }

  /**
   * Opt-in conditional GET. Sends `If-None-Match` when a validated cached
   * entry exists, stores validated 200 payloads when `Cache-Control` allows it,
   * and maps a bodyless 304 to the cached parsed payload (never ApiError).
   */
  async callConditional<T>(
    operation: OperationDescriptor<T>,
    args: ConditionalCallArgs,
    init: RequestInit = {},
  ): Promise<ConditionalResult<T>> {
    return this.executeConditional(operation, args, init);
  }

  private prepare(operation: OperationDescriptor<unknown>, args: CallArgs, init: RequestInit): PreparedRequest {
    const headers = new Headers(init.headers);
    for (const [name, value] of Object.entries(args.headers ?? {})) headers.set(name, value);

    if (args.body !== undefined) {
      if (!headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
      if (this.config.validateRequests && operation.requestBodySchema) {
        operation.requestBodySchema.parse(args.body);
      }
    }

    const token = typeof this.config.token === 'function' ? this.config.token() : this.config.token;
    if (token && operation.auth) headers.set('Authorization', `Bearer ${token}`);

    // Generated descriptors use MSW-friendly ":param" segments; hand-written
    // descriptors may still use OpenAPI "{param}". Neither reaches the wire
    // unsubstituted.
    const path = operation.path.replace(/\{([^}]+)\}|:([A-Za-z_][A-Za-z0-9_]*)/g, (_match, braced: string, colon: string) => {
      const key = braced ?? colon;
      const value = args.path?.[key];
      if (value === undefined) throw new TypeError(`missing path parameter "${key}" for ${operation.id}`);
      return encodeURIComponent(String(value));
    });
    const url = new URL(path.replace(/^\//, ''), normalizeBaseUrl(this.config.baseUrl));
    for (const [key, value] of Object.entries(args.query ?? {})) {
      if (value !== undefined && value !== null) url.searchParams.set(key, String(value));
    }

    return {
      url,
      headers,
      body: args.body === undefined ? undefined : JSON.stringify(args.body),
      fetchFn: this.config.fetch ?? globalThis.fetch,
    };
  }

  private async execute<T>(
    operation: OperationDescriptor<T>,
    args: CallArgs,
    init: RequestInit,
  ): Promise<T> {
    const { url, headers, body, fetchFn } = this.prepare(operation, args, init);
    const response = await fetchFn(url, {
      ...init,
      method: operation.method,
      headers,
      body,
    });

    if (!response.ok) {
      await this.throwResponseError(response);
    }

    if (response.status === 204) return undefined as T;
    const payload = await readJson(response);
    if (payload === undefined) return undefined as T;
    if (this.config.validateResponses === false) return payload as T;
    return operation.response.parse(payload) as T;
  }

  private async executeConditional<T>(
    operation: OperationDescriptor<T>,
    args: ConditionalCallArgs,
    init: RequestInit,
  ): Promise<ConditionalResult<T>> {
    if (operation.method.toUpperCase() !== 'GET') {
      throw new TypeError(`conditional requests require a GET operation (${operation.id} is ${operation.method})`);
    }

    const { url, headers, fetchFn } = this.prepare(operation, args, init);
    const { store } = args.conditional;
    const resolvedKey = typeof args.conditional.key === 'function'
      ? args.conditional.key({
        operationId: operation.id,
        specOperationId: operation.specOperationId,
        method: operation.method,
        url: url.toString(),
      })
      : args.conditional.key;
    if (typeof resolvedKey !== 'string' || resolvedKey.length === 0) {
      throw new TypeError('conditional request cache key must be a non-empty string');
    }
    const cacheKey = resolvedKey;

    const cached = this.readCachedEntry(operation, store, cacheKey);
    if (!headers.has('If-None-Match') && cached) {
      headers.set('If-None-Match', cached.etag);
    }

    const send = (requestHeaders: Headers): Promise<Response> => fetchFn(url, {
      ...init,
      method: operation.method,
      headers: requestHeaders,
      body: undefined,
    });

    let response = await send(headers);
    let retriedUnconditionally = false;

    for (;;) {
      if (response.status === 304) {
        // Re-read at response time: a sign-out/account switch may have cleared
        // the store while the request was in flight.
        const current = this.readCachedEntry(operation, store, cacheKey);
        if (current) {
          const responseEtag = normalizeEtag(response.headers.get('ETag'));
          const responseCacheControl = response.headers.get('Cache-Control') ?? undefined;
          const etag = responseEtag ?? current.etag;
          const cacheControl = responseCacheControl ?? current.cacheControl;
          if (hasCacheDirective(responseCacheControl, 'no-store')) {
            this.safeDelete(store, cacheKey);
          } else {
            this.safeSet(store, cacheKey, {
              etag,
              data: current.data,
              ...(cacheControl === undefined ? {} : { cacheControl }),
            });
          }
          return {
            data: current.data,
            notModified: true,
            status: 304,
            etag,
            ...(cacheControl === undefined ? {} : { cacheControl }),
          };
        }

        // A 304 with no usable cached body must never invent data. Give the
        // server one unconditional chance to return a full 200, then fail
        // closed if it still insists on a bodyless 304.
        if (!retriedUnconditionally) {
          retriedUnconditionally = true;
          const unconditionalHeaders = new Headers(headers);
          unconditionalHeaders.delete('If-None-Match');
          response = await send(unconditionalHeaders);
          continue;
        }
        throw new ConditionalResponseError();
      }
      break;
    }

    if (!response.ok) {
      await this.throwResponseError(response);
    }

    if (response.status === 204) {
      this.safeDelete(store, cacheKey);
      return { data: undefined as T, notModified: false, status: 204 };
    }

    const payload = await readJson(response);
    if (payload === undefined) {
      this.safeDelete(store, cacheKey);
      return { data: undefined as T, notModified: false, status: response.status };
    }

    const data = this.config.validateResponses === false
      ? payload as T
      : operation.response.parse(payload) as T;
    const etag = normalizeEtag(response.headers.get('ETag'));
    const cacheControl = response.headers.get('Cache-Control') ?? undefined;
    const cacheable = response.status === 200
      && etag !== undefined
      && !hasCacheDirective(cacheControl, 'no-store');

    if (cacheable && etag !== undefined) {
      this.safeSet(store, cacheKey, {
        etag,
        data,
        ...(cacheControl === undefined ? {} : { cacheControl }),
      });
    } else {
      this.safeDelete(store, cacheKey);
    }

    return {
      data,
      notModified: false,
      status: response.status,
      ...(etag === undefined ? {} : { etag }),
      ...(cacheControl === undefined ? {} : { cacheControl }),
    };
  }

  private readCachedEntry<T>(
    operation: OperationDescriptor<T>,
    store: ConditionalCacheStore,
    key: string,
  ): ConditionalCacheEntry<T> | undefined {
    let raw: ConditionalCacheEntry | undefined;
    try {
      raw = store.get(key);
    } catch {
      this.safeDelete(store, key);
      return undefined;
    }
    if (raw === undefined) return undefined;
    if (typeof raw !== 'object' || raw === null) {
      this.safeDelete(store, key);
      return undefined;
    }
    const etag = normalizeEtag(typeof raw.etag === 'string' ? raw.etag : undefined);
    if (
      etag === undefined
      || !('data' in raw)
      || raw.data === undefined
      || hasCacheDirective(raw.cacheControl, 'no-store')
    ) {
      this.safeDelete(store, key);
      return undefined;
    }
    let data: T;
    try {
      data = this.config.validateResponses === false
        ? raw.data as T
        : operation.response.parse(raw.data) as T;
    } catch {
      this.safeDelete(store, key);
      return undefined;
    }
    return {
      etag,
      data,
      ...(typeof raw.cacheControl === 'string' && raw.cacheControl.length > 0
        ? { cacheControl: raw.cacheControl }
        : {}),
    };
  }

  private safeSet(store: ConditionalCacheStore, key: string, entry: ConditionalCacheEntry): void {
    try {
      store.set(key, entry);
    } catch {
      // A cache write failure must not turn a valid 200 into an error.
    }
  }

  private safeDelete(store: ConditionalCacheStore, key: string): void {
    try {
      store.delete(key);
    } catch {
      // Best effort; unreadable cache entries are ignored on read anyway.
    }
  }

  private async throwResponseError(response: Response): Promise<never> {
    const body = await readJson(response);
    const parsed = HandlerErrorResponseSchema.safeParse(body);
    const detail = parsed.success ? parsed.data.error : undefined;
    const code = detail?.code ?? fallbackCode(response.status);
    const message = detail?.message ?? response.statusText ?? 'Request failed';
    throw new ApiError(response.status, code, message, body);
  }
}
