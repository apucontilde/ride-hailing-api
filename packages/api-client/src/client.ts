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

export interface CallArgs {
  body?: unknown;
  path?: Readonly<Record<string, string | number>>;
  query?: Readonly<Record<string, unknown>>;
  headers?: Record<string, string>;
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

export class ApiClientBase {
  constructor(private readonly config: ApiClientConfig) {}

  async call<T>(operation: OperationDescriptor<T>, args: CallArgs = {}, init: RequestInit = {}): Promise<T> {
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

    const fetchFn = this.config.fetch ?? globalThis.fetch;
    const response = await fetchFn(url, {
      ...init,
      method: operation.method,
      headers,
      body: args.body === undefined ? undefined : JSON.stringify(args.body),
    });

    if (!response.ok) {
      const body = await readJson(response);
      const parsed = HandlerErrorResponseSchema.safeParse(body);
      const detail = parsed.success ? parsed.data.error : undefined;
      const code = detail?.code ?? fallbackCode(response.status);
      const message = detail?.message ?? response.statusText ?? 'Request failed';
      throw new ApiError(response.status, code, message, body);
    }

    if (response.status === 204) return undefined as T;
    const payload = await readJson(response);
    if (payload === undefined) return undefined as T;
    if (this.config.validateResponses === false) return payload as T;
    return operation.response.parse(payload) as T;
  }
}
