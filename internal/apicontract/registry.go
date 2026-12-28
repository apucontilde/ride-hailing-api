// Package apicontract is the single source of truth for the public API
// contract metadata shared by Go handlers, cmd/openapi, the generated
// TypeScript client and RIDER_API_GUIDE.md.
//
// It deliberately contains no HTTP framework dependency: handlers,
// middleware and tooling can all import it without a cycle.
package apicontract

import "sort"

// RegistryVersion identifies the error-code registry contract. Bump it when a
// code is removed, its status changes, or retryability changes.
const RegistryVersion = "1.0"

// Canonical machine error codes. Every non-2xx response code emitted by the
// API must be registered in Registry before use.
const (
	CodeBadRequest           = "BAD_REQUEST"
	CodeValidationError      = "VALIDATION_ERROR"
	CodeUnauthorized         = "UNAUTHORIZED"
	CodeForbidden            = "FORBIDDEN"
	CodeNotFound             = "NOT_FOUND"
	CodeConflict             = "CONFLICT"
	CodeIdempotencyKeyReused = "IDEMPOTENCY_KEY_REUSED"
	CodeRateLimited          = "RATE_LIMITED"
	CodeRateLimitUnavailable = "RATE_LIMIT_UNAVAILABLE"
	CodePaymentUnavailable   = "PAYMENT_UNAVAILABLE"
	CodeInternal             = "INTERNAL"
)

// ErrorSpec is one entry in the public error-code registry.
//
// HTTPStatus is the canonical status for the code. MessageShape documents the
// public-message policy (the message is always safe to render verbatim and
// never contains err.Error()/SQL/provider text):
//   - "fixed": one constant public sentence.
//   - "field-labeled": a fixed prefix plus human field names ("Invalid Email").
//   - "contextual": a short operation/state-specific public sentence.
//
// MetadataSchema is the JSON Schema for the additive, optional metadata object
// a future error detail may carry (the v1 envelope is {"error":{"code",
// "message"}} and carries no metadata yet; the schema exists so the registry
// can describe code-specific metadata before it is introduced).
type ErrorSpec struct {
	Code           string         `json:"code"`
	HTTPStatus     int            `json:"http_status"`
	Retryable      bool           `json:"retryable"`
	MessageShape   string         `json:"message_shape"`
	Description    string         `json:"description"`
	MetadataSchema map[string]any `json:"metadata_schema"`
}

func noMetadata() map[string]any {
	return map[string]any{
		"type":                 "object",
		"additionalProperties": false,
	}
}

// errorRegistry is ordered by canonical code for deterministic generated
// output. Lookup uses the index built in init.
var errorRegistry = []ErrorSpec{
	{
		Code:           CodeBadRequest,
		HTTPStatus:     400,
		Retryable:      false,
		MessageShape:   "contextual",
		Description:    "The request body could not be decoded (malformed JSON, invalid content type or webhook payload).",
		MetadataSchema: noMetadata(),
	},
	{
		Code:           CodeValidationError,
		HTTPStatus:     422,
		Retryable:      false,
		MessageShape:   "field-labeled",
		Description:    "The request has a fixable validation problem: a missing/invalid field, malformed id/cursor/limit, invalid query parameter, invalid Idempotency-Key, or a domain validation rule.",
		MetadataSchema: noMetadata(),
	},
	{
		Code:           CodeUnauthorized,
		HTTPStatus:     401,
		Retryable:      false,
		MessageShape:   "contextual",
		Description:    "Authentication is missing, invalid, expired or failed.",
		MetadataSchema: noMetadata(),
	},
	{
		Code:           CodeForbidden,
		HTTPStatus:     403,
		Retryable:      false,
		MessageShape:   "contextual",
		Description:    "The caller is authenticated but the role or account cannot perform the action.",
		MetadataSchema: noMetadata(),
	},
	{
		Code:           CodeNotFound,
		HTTPStatus:     404,
		Retryable:      false,
		MessageShape:   "contextual",
		Description:    "The requested resource does not exist or is hidden from the caller (foreign objects are deliberately hidden as 404).",
		MetadataSchema: noMetadata(),
	},
	{
		Code:           CodeConflict,
		HTTPStatus:     409,
		Retryable:      false,
		MessageShape:   "contextual",
		Description:    "The request conflicts with existing state: duplicate account, locked ride/payment state, active offer conflict, stale expected_version, or an in-flight duplicate request.",
		MetadataSchema: noMetadata(),
	},
	{
		Code:           CodeIdempotencyKeyReused,
		HTTPStatus:     409,
		Retryable:      false,
		MessageShape:   "contextual",
		Description:    "The Idempotency-Key was already used by the same user for a different route or request payload.",
		MetadataSchema: noMetadata(),
	},
	{
		Code:           CodeRateLimited,
		HTTPStatus:     429,
		Retryable:      true,
		MessageShape:   "fixed",
		Description:    "The caller exceeded a rate limit; Retry-After is set and the same request should be retried after the window.",
		MetadataSchema: noMetadata(),
	},
	{
		Code:           CodeRateLimitUnavailable,
		HTTPStatus:     503,
		Retryable:      true,
		MessageShape:   "fixed",
		Description:    "The shared rate-limit store failed closed; the request was not processed and may be retried.",
		MetadataSchema: noMetadata(),
	},
	{
		Code:           CodePaymentUnavailable,
		HTTPStatus:     503,
		Retryable:      false,
		MessageShape:   "fixed",
		Description:    "No external payment processor/webhook verifier is configured. Non-retryable despite the 503 status because retrying cannot fix a server configuration gap.",
		MetadataSchema: noMetadata(),
	},
	{
		Code:           CodeInternal,
		HTTPStatus:     500,
		Retryable:      true,
		MessageShape:   "contextual",
		Description:    "An internal failure occurred. The public message names the failed operation (never the driver error); the cause is logged with the request id.",
		MetadataSchema: noMetadata(),
	},
}

var errorIndex = func() map[string]ErrorSpec {
	idx := make(map[string]ErrorSpec, len(errorRegistry))
	for _, spec := range errorRegistry {
		idx[spec.Code] = spec
	}
	return idx
}()

// Registry returns a copy of the error registry ordered by code.
func Registry() []ErrorSpec {
	out := append([]ErrorSpec(nil), errorRegistry...)
	sort.Slice(out, func(i, j int) bool { return out[i].Code < out[j].Code })
	return out
}

// Lookup returns the registered specification for code.
func Lookup(code string) (ErrorSpec, bool) {
	spec, ok := errorIndex[code]
	return spec, ok
}

// Status returns the canonical HTTP status for a registered code. Unknown
// codes fall back to 500 so callers fail closed.
func Status(code string) int {
	if spec, ok := errorIndex[code]; ok {
		return spec.HTTPStatus
	}
	return 500
}

// Retryable reports whether a registered code is retryable. Unknown codes are
// treated as retryable only when their status is 5xx or 429 (the client
// fallback for future codes), matching the generated client.
func Retryable(code string, status int) bool {
	if spec, ok := errorIndex[code]; ok {
		return spec.Retryable
	}
	return status >= 500 || status == 429
}

// ErrorCodes returns the registered codes in sorted order for schemas/enums.
func ErrorCodes() []string {
	codes := make([]string, 0, len(errorRegistry))
	for _, spec := range errorRegistry {
		codes = append(codes, spec.Code)
	}
	sort.Strings(codes)
	return codes
}
