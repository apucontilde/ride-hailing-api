// GENERATED FILE — DO NOT EDIT.
// Source: docs/openapi.json x-error-registry (version 1.0, sha256 b4497064a2cbb9d9…).
// Regenerate with: npm run api:generate. Verified by: npm run api:check.

export const ERROR_REGISTRY_VERSION = "1.0";

export const ERROR_REGISTRY = {
  "BAD_REQUEST": {
    httpStatus: 400,
    retryable: false,
    messageShape: "contextual",
    description: "The request body could not be decoded (malformed JSON, invalid content type or webhook payload).",
    metadataSchema: {"additionalProperties":false,"type":"object"},
  },
  "CONFLICT": {
    httpStatus: 409,
    retryable: false,
    messageShape: "contextual",
    description: "The request conflicts with existing state: duplicate account, locked ride/payment state, active offer conflict, stale expected_version, or an in-flight duplicate request.",
    metadataSchema: {"additionalProperties":false,"type":"object"},
  },
  "FORBIDDEN": {
    httpStatus: 403,
    retryable: false,
    messageShape: "contextual",
    description: "The caller is authenticated but the role or account cannot perform the action.",
    metadataSchema: {"additionalProperties":false,"type":"object"},
  },
  "IDEMPOTENCY_KEY_REUSED": {
    httpStatus: 409,
    retryable: false,
    messageShape: "contextual",
    description: "The Idempotency-Key was already used by the same user for a different route or request payload.",
    metadataSchema: {"additionalProperties":false,"type":"object"},
  },
  "INTERNAL": {
    httpStatus: 500,
    retryable: true,
    messageShape: "contextual",
    description: "An internal failure occurred. The public message names the failed operation (never the driver error); the cause is logged with the request id.",
    metadataSchema: {"additionalProperties":false,"type":"object"},
  },
  "NOT_FOUND": {
    httpStatus: 404,
    retryable: false,
    messageShape: "contextual",
    description: "The requested resource does not exist or is hidden from the caller (foreign objects are deliberately hidden as 404).",
    metadataSchema: {"additionalProperties":false,"type":"object"},
  },
  "PAYMENT_UNAVAILABLE": {
    httpStatus: 503,
    retryable: false,
    messageShape: "fixed",
    description: "No external payment processor/webhook verifier is configured. Non-retryable despite the 503 status because retrying cannot fix a server configuration gap.",
    metadataSchema: {"additionalProperties":false,"type":"object"},
  },
  "RATE_LIMIT_UNAVAILABLE": {
    httpStatus: 503,
    retryable: true,
    messageShape: "fixed",
    description: "The shared rate-limit store failed closed; the request was not processed and may be retried.",
    metadataSchema: {"additionalProperties":false,"type":"object"},
  },
  "RATE_LIMITED": {
    httpStatus: 429,
    retryable: true,
    messageShape: "fixed",
    description: "The caller exceeded a rate limit; Retry-After is set and the same request should be retried after the window.",
    metadataSchema: {"additionalProperties":false,"type":"object"},
  },
  "UNAUTHORIZED": {
    httpStatus: 401,
    retryable: false,
    messageShape: "contextual",
    description: "Authentication is missing, invalid, expired or failed.",
    metadataSchema: {"additionalProperties":false,"type":"object"},
  },
  "VALIDATION_ERROR": {
    httpStatus: 422,
    retryable: false,
    messageShape: "field-labeled",
    description: "The request has a fixable validation problem: a missing/invalid field, malformed id/cursor/limit, invalid query parameter, invalid Idempotency-Key, or a domain validation rule.",
    metadataSchema: {"additionalProperties":false,"type":"object"},
  },
} as const;

export type ErrorCode = keyof typeof ERROR_REGISTRY;

export function isRegisteredErrorCode(code: string): code is ErrorCode {
  return Object.prototype.hasOwnProperty.call(ERROR_REGISTRY, code);
}

/** Registry-driven retryability; undefined means the code is not registered (caller may fall back to status). */
export function isRetryableErrorCode(code: string): boolean | undefined {
  if (!isRegisteredErrorCode(code)) return undefined;
  return ERROR_REGISTRY[code].retryable;
}
