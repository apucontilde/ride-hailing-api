package authz

import "net/http"

// Reason explains a policy decision so handlers can pick a consistent status.
type Reason string

const (
	// ReasonAllowed means the actor may perform the operation.
	ReasonAllowed Reason = "allowed"
	// ReasonUnauthenticated means the actor has no authenticated user id.
	ReasonUnauthenticated Reason = "unauthenticated"
	// ReasonForbidden means the resource is visible to the actor but this
	// operation is not allowed for their role/relationship.
	ReasonForbidden Reason = "forbidden"
	// ReasonHidden means the resource is not visible to the actor (foreign
	// owner, unassigned driver, missing/unknown id). Handlers must answer the
	// same not-found response as a genuinely missing row.
	ReasonHidden Reason = "hidden"
	// ReasonInvalidState means ownership/role is sufficient but the resource's
	// current lifecycle state does not allow the mutation.
	ReasonInvalidState Reason = "invalid_state"
)

// Decision is the result of a policy function. Allowed is true only when
// Reason == ReasonAllowed.
type Decision struct {
	Allowed bool
	Reason  Reason
}

// Allow returns an allowing decision.
func Allow() Decision {
	return Decision{Allowed: true, Reason: ReasonAllowed}
}

// Deny returns a denying decision with the given reason.
func Deny(reason Reason) Decision {
	return Decision{Allowed: false, Reason: reason}
}

// HTTPStatus maps the decision to the default HTTP status a handler should
// return. Handlers may override ReasonInvalidState to 400 where an existing
// route contract specifies a bad-request state error, but must map
// ReasonHidden to 404 and ReasonUnauthenticated to 401 consistently.
func (d Decision) HTTPStatus() int {
	if d.Allowed || d.Reason == ReasonAllowed {
		return http.StatusOK
	}
	switch d.Reason {
	case ReasonUnauthenticated:
		return http.StatusUnauthorized
	case ReasonHidden:
		return http.StatusNotFound
	case ReasonInvalidState:
		return http.StatusConflict
	case ReasonForbidden:
		return http.StatusForbidden
	default:
		// Fail closed on an unknown/empty reason.
		return http.StatusForbidden
	}
}
