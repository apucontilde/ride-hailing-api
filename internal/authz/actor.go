package authz

// Role identifies the kind of authenticated caller. Roles are identity labels,
// not permissions: carrying RoleAdmin or RoleSupport does not grant any object
// access on its own. Privileged access comes only from explicit Scopes.
type Role string

const (
	RoleRider   Role = "rider"
	RoleDriver  Role = "driver"
	RoleAdmin   Role = "admin"
	RoleSupport Role = "support"
)

// Scope is an explicit, least-privilege grant for admin/support access.
// Read scopes allow cross-owner reads; write scopes allow cross-owner
// mutations and are honored only for actors carrying RoleAdmin. A write scope
// also implies the corresponding read access for that resource family.
type Scope string

const (
	// ScopeRidesRead allows reading any ride.
	ScopeRidesRead Scope = "rides:read"
	// ScopeRidesWrite allows mutating any ride (cancel, destination, status).
	ScopeRidesWrite Scope = "rides:write"
	// ScopeReceiptsRead allows reading any ride receipt.
	ScopeReceiptsRead Scope = "receipts:read"
	// ScopePaymentsRead allows reading any payment and driver payment status.
	ScopePaymentsRead Scope = "payments:read"
	// ScopePaymentsWrite allows managing payments (retry/refund/adjustment).
	ScopePaymentsWrite Scope = "payments:write"
	// ScopePaymentMethodsRead allows reading payment-method metadata for audit.
	// It is not granted by default to admin or support.
	ScopePaymentMethodsRead Scope = "payment_methods:read"
	// ScopePaymentMethodsWrite allows managing payment-method metadata in an
	// operational/audit context. It is not granted by default.
	ScopePaymentMethodsWrite Scope = "payment_methods:write"
	// ScopeAuditRead allows querying the append-only audit log stream. It is
	// restricted to admin/support actors by CanReadAuditLogs and is granted by
	// default to both read-only support and admin actors.
	ScopeAuditRead Scope = "audit:read"
	// ScopeUsersRead allows admin/support lookup of masked user/account
	// projections and verification/status state (never secrets).
	ScopeUsersRead Scope = "users:read"
	// ScopeUsersWrite allows an admin to change user status/verification with
	// reason + idempotency + audit. Support is read-only by construction.
	ScopeUsersWrite Scope = "users:write"
	// ScopeFeaturesRead allows admin/support inspection of feature-flag
	// configuration (env defaults + region_features overrides).
	ScopeFeaturesRead Scope = "features:read"
	// ScopeFeaturesWrite allows an admin to set/clear region feature overrides
	// with reason + idempotency + audit.
	ScopeFeaturesWrite Scope = "features:write"
	// ScopePromotionsRead allows admin/support inspection of promotion catalog
	// rows, including inactive/archived promotions.
	ScopePromotionsRead Scope = "promotions:read"
	// ScopePromotionsWrite allows an admin to author/update/archive promotions
	// with reason + idempotency + audit.
	ScopePromotionsWrite Scope = "promotions:write"
	// ScopeCancellationsRead allows admin/support inspection of the cancellation
	// reason catalog and fee policies.
	ScopeCancellationsRead Scope = "cancellations:read"
	// ScopeCancellationsWrite allows an admin to author/version/archive
	// cancellation reasons and fee policies with reason + idempotency + audit.
	ScopeCancellationsWrite Scope = "cancellations:write"
)

// Actor is the immutable authenticated caller snapshot passed to policy
// functions. UserID must be the verified authenticated user id (never an id
// read from a request body, path, or query parameter). Roles and Scopes are
// server-derived claims.
//
// Actor values are copied by value. Constructors copy the slices; use
// NewActor / WithScopes rather than mutating a shared slice after construction.
type Actor struct {
	UserID string
	Roles  []Role
	Scopes []Scope
}

// NewActor constructs an actor with the given roles and no privileged scopes.
func NewActor(userID string, roles ...Role) Actor {
	return Actor{
		UserID: userID,
		Roles:  append([]Role(nil), roles...),
	}
}

// NewRiderActor constructs a rider with no privileged scopes.
func NewRiderActor(userID string) Actor {
	return NewActor(userID, RoleRider)
}

// NewDriverActor constructs a driver with no privileged scopes.
func NewDriverActor(userID string) Actor {
	return NewActor(userID, RoleDriver)
}

// NewSupportActor constructs a support actor with the default read-only
// least-privilege scope set. Support can never mutate, and it is not granted
// payment-method metadata access by default.
func NewSupportActor(userID string) Actor {
	return NewActor(userID, RoleSupport).WithScopes(
		ScopeRidesRead,
		ScopeReceiptsRead,
		ScopePaymentsRead,
		ScopeAuditRead,
		ScopeUsersRead,
		ScopeFeaturesRead,
		ScopePromotionsRead,
		ScopeCancellationsRead,
	)
}

// NewAdminActor constructs an admin actor with the default read/write scope
// set for rides, receipts, and payments. Payment-method scopes are deliberately
// excluded by default and must be granted explicitly with WithScopes.
func NewAdminActor(userID string) Actor {
	return NewActor(userID, RoleAdmin).WithScopes(
		ScopeRidesRead,
		ScopeRidesWrite,
		ScopeReceiptsRead,
		ScopePaymentsRead,
		ScopePaymentsWrite,
		ScopeAuditRead,
		ScopeUsersRead,
		ScopeUsersWrite,
		ScopeFeaturesRead,
		ScopeFeaturesWrite,
		ScopePromotionsRead,
		ScopePromotionsWrite,
		ScopeCancellationsRead,
		ScopeCancellationsWrite,
	)
}

// HasRole reports whether the actor carries role. Multiple roles are allowed
// in the actor model even though the current token carries one.
func (a Actor) HasRole(role Role) bool {
	for _, r := range a.Roles {
		if r == role {
			return true
		}
	}
	return false
}

// HasScope reports whether the actor was explicitly granted scope.
func (a Actor) HasScope(scope Scope) bool {
	for _, s := range a.Scopes {
		if s == scope {
			return true
		}
	}
	return false
}

// WithScopes returns a copy of the actor with the additional scopes appended.
// The receiver is not modified.
func (a Actor) WithScopes(scopes ...Scope) Actor {
	out := Actor{
		UserID: a.UserID,
		Roles:  append([]Role(nil), a.Roles...),
		Scopes: append(append([]Scope(nil), a.Scopes...), scopes...),
	}
	return out
}
