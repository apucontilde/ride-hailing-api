package apicontract

import (
	"path"
	"strings"
)

// Idempotency policy version. Bump when a route is added to or removed from
// the required-key set, or when validation/replay semantics change.
const IdempotencyPolicyVersion = "1.4"

// IdempotencyKeyMaxLength is the maximum accepted length of an
// Idempotency-Key header value.
const IdempotencyKeyMaxLength = 255

// MutationPolicy describes the idempotency contract for one mutating route.
// Path is in OpenAPI form ("/api/v1/rides/{id}/cancel"); matching normalizes
// Gin ":id" parameters and trailing slashes.
type MutationPolicy struct {
	Method   string `json:"method"`
	Path     string `json:"path"`
	Required bool   `json:"required"`
	Category string `json:"category"`
	Note     string `json:"note,omitempty"`
}

// mutationPolicies is the route classification registry. Required routes reject
// a missing/malformed Idempotency-Key before the handler runs. Optional routes
// keep their historical replay behavior when a key is supplied.
var mutationPolicies = []MutationPolicy{
	// Ride lifecycle and money/state mutations (required).
	{Method: "POST", Path: "/api/v1/rides", Required: true, Category: "rides", Note: "ride create; idempotency replay prevents duplicate rides/fares"},
	{Method: "POST", Path: "/api/v1/rides/{id}/cancel", Required: true, Category: "rides", Note: "ride cancel with optional cancellation reason; prevents duplicate cancellation fee/event side effects"},
	{Method: "POST", Path: "/api/v1/rides/{id}/rate", Required: true, Category: "rides", Note: "rating write"},
	{Method: "POST", Path: "/api/v1/rides/{id}/tip", Required: true, Category: "payments", Note: "tip money mutation"},
	{Method: "PUT", Path: "/api/v1/rides/{id}/destination", Required: true, Category: "rides", Note: "destination/route/fare change"},
	{Method: "PUT", Path: "/api/v1/rides/{id}/payment", Required: true, Category: "payments", Note: "ride payment method change"},
	{Method: "POST", Path: "/api/v1/rides/{id}/payment/attempts", Required: true, Category: "payments", Note: "payment charge attempt"},
	{Method: "POST", Path: "/api/v1/rides/{id}/payment/cash-report", Required: true, Category: "payments", Note: "rider-reported Cash payment advisory"},
	{Method: "POST", Path: "/api/v1/rides/{id}/cancellation-fee/attempts", Required: true, Category: "payments", Note: "cancellation fee charge attempt"},
	{Method: "POST", Path: "/api/v1/driver/rides/{id}/accept", Required: true, Category: "dispatch", Note: "offer accept"},
	{Method: "POST", Path: "/api/v1/driver/rides/{id}/decline", Required: true, Category: "dispatch", Note: "offer decline"},
	{Method: "POST", Path: "/api/v1/driver/rides/{id}/cancel", Required: true, Category: "rides", Note: "driver ride cancel with optional reason"},
	{Method: "PUT", Path: "/api/v1/driver/rides/{id}/status", Required: true, Category: "rides", Note: "manual ride status transition"},
	{Method: "POST", Path: "/api/v1/driver/rides/{id}/stops/{sequence}/pass", Required: true, Category: "rides", Note: "server-authoritative stop progress pass"},
	{Method: "POST", Path: "/api/v1/driver/rides/{id}/rate", Required: true, Category: "rides", Note: "rating write"},
	{Method: "POST", Path: "/api/v1/driver/rides/{id}/payment/received", Required: true, Category: "payments", Note: "Cash payment received confirmation"},
	{Method: "POST", Path: "/api/v1/rider/payment-methods", Required: true, Category: "payments", Note: "payment method create"},
	{Method: "DELETE", Path: "/api/v1/rider/payment-methods/{id}", Required: true, Category: "payments", Note: "payment method delete"},
	{Method: "PUT", Path: "/api/v1/rider/payment-methods/{id}/default", Required: true, Category: "payments", Note: "payment method set default"},
	{Method: "POST", Path: "/api/v1/driver/earnings/withdraw", Required: true, Category: "payout", Note: "withdrawal money mutation"},

	// Optional-key routes: a supplied key is honored/replayed, but the route's
	// existing contract does not require a header (admin payment domain routes
	// additionally accept body idempotency_key; promotions are documented
	// optional). Do not change these semantics here.
	{Method: "POST", Path: "/api/v1/promotions/apply", Required: false, Category: "promotions", Note: "optional key; redemption conflict already enforced by the promotion service"},
	{Method: "POST", Path: "/api/v1/admin/payments/{id}/refunds", Required: false, Category: "admin-payments", Note: "accepts header or body idempotency_key; admin payment-domain contract"},
	{Method: "POST", Path: "/api/v1/admin/payments/{id}/disputes", Required: false, Category: "admin-payments", Note: "accepts header or body idempotency_key; admin payment-domain contract"},
	{Method: "PATCH", Path: "/api/v1/admin/payments/{id}/disputes/{disputeId}", Required: false, Category: "admin-payments", Note: "dispute resolution is state-CAS guarded"},
	{Method: "POST", Path: "/api/v1/admin/payments/reconciliation", Required: false, Category: "admin-payments", Note: "provider batch id makes reconciliation naturally idempotent"},

	// Admin operations writes (api_plans/STATUS.md [admin]): handlers require
	// an operator reason and accept the key from the header OR body
	// idempotency_key, so the header stays optional at the middleware layer.
	{Method: "POST", Path: "/api/v1/admin/rides/{id}/cancel", Required: false, Category: "admin-rides", Note: "admin high-risk cancel requires reason + header/body idempotency_key"},
	{Method: "POST", Path: "/api/v1/admin/rides/{id}/status", Required: false, Category: "admin-rides", Note: "admin ride status override requires reason + header/body idempotency_key"},
	{Method: "PATCH", Path: "/api/v1/admin/users/{id}/status", Required: false, Category: "admin-users", Note: "admin user status mutation requires reason + header/body idempotency_key"},
	{Method: "PATCH", Path: "/api/v1/admin/users/{id}/verification", Required: false, Category: "admin-users", Note: "admin verification mutation requires reason + header/body idempotency_key"},
	{Method: "POST", Path: "/api/v1/admin/promotions", Required: false, Category: "admin-promotions", Note: "admin promotion create requires reason + header/body idempotency_key"},
	{Method: "PUT", Path: "/api/v1/admin/promotions/{id}", Required: false, Category: "admin-promotions", Note: "admin promotion update requires reason + header/body idempotency_key"},
	{Method: "POST", Path: "/api/v1/admin/promotions/{id}/archive", Required: false, Category: "admin-promotions", Note: "admin promotion archive requires reason + header/body idempotency_key"},
	{Method: "POST", Path: "/api/v1/admin/cancellation-reasons", Required: false, Category: "admin-cancellations", Note: "admin cancellation reason create requires reason + header/body idempotency_key"},
	{Method: "POST", Path: "/api/v1/admin/cancellation-reasons/versions", Required: false, Category: "admin-cancellations", Note: "admin cancellation reason version requires reason + header/body idempotency_key"},
	{Method: "POST", Path: "/api/v1/admin/cancellation-reasons/{id}/archive", Required: false, Category: "admin-cancellations", Note: "admin cancellation reason archive requires reason + header/body idempotency_key"},
	{Method: "POST", Path: "/api/v1/admin/cancellation-fee-policies", Required: false, Category: "admin-cancellations", Note: "admin fee policy create requires reason + header/body idempotency_key"},
	{Method: "POST", Path: "/api/v1/admin/cancellation-fee-policies/{id}/archive", Required: false, Category: "admin-cancellations", Note: "admin fee policy archive requires reason + header/body idempotency_key"},
}

// NormalizePath converts Gin ":param" segments to OpenAPI "{param}" form and
// removes a trailing slash (except for root) for stable registry lookups.
func NormalizePath(p string) string {
	p = strings.TrimSpace(p)
	if p == "" {
		return "/"
	}
	if !strings.HasPrefix(p, "/") {
		p = "/" + p
	}
	segments := strings.Split(p, "/")
	for i, s := range segments {
		if len(s) > 1 && s[0] == ':' {
			segments[i] = "{" + s[1:] + "}"
		}
	}
	p = path.Clean(strings.Join(segments, "/"))
	if p == "." {
		return "/"
	}
	return p
}

// MutationPolicies returns a copy of the idempotency route registry.
func MutationPolicies() []MutationPolicy {
	return append([]MutationPolicy(nil), mutationPolicies...)
}

// LookupMutationPolicy returns the policy entry for method+path when classified.
// routePath may be a route template (":id" or "{id}") or a concrete request
// path; a "{param}" segment matches any non-empty concrete segment.
func LookupMutationPolicy(method, routePath string) (MutationPolicy, bool) {
	method = strings.ToUpper(strings.TrimSpace(method))
	normalized := NormalizePath(routePath)
	for _, policy := range mutationPolicies {
		if policy.Method == method && pathMatches(policy.Path, normalized) {
			return policy, true
		}
	}
	return MutationPolicy{}, false
}

func pathMatches(pattern, actual string) bool {
	if pattern == actual {
		return true
	}
	pSeg := strings.Split(strings.Trim(pattern, "/"), "/")
	aSeg := strings.Split(strings.Trim(actual, "/"), "/")
	if len(pSeg) != len(aSeg) {
		return false
	}
	for i := range pSeg {
		if len(pSeg[i]) > 2 && pSeg[i][0] == '{' && pSeg[i][len(pSeg[i])-1] == '}' {
			if aSeg[i] == "" {
				return false
			}
			continue
		}
		if pSeg[i] != aSeg[i] {
			return false
		}
	}
	return true
}

// IdempotencyKeyRequired reports whether the route must carry a valid
// Idempotency-Key header.
func IdempotencyKeyRequired(method, routePath string) bool {
	policy, ok := LookupMutationPolicy(method, routePath)
	return ok && policy.Required
}

// ValidIdempotencyKey reports whether key (after trimming surrounding
// whitespace) is a valid Idempotency-Key: 1..255 visible ASCII characters with
// no whitespace or control characters.
func ValidIdempotencyKey(key string) bool {
	key = strings.TrimSpace(key)
	if key == "" || len(key) > IdempotencyKeyMaxLength {
		return false
	}
	for i := 0; i < len(key); i++ {
		if key[i] < 0x21 || key[i] > 0x7e {
			return false
		}
	}
	return true
}
