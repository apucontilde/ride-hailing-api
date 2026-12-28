package authz

import "testing"

func TestAdminOpsPolicyScopeMatrix(t *testing.T) {
	admin := NewAdminActor("admin-1")
	support := NewSupportActor("support-1")
	rider := NewRiderActor("rider-1")
	driver := NewDriverActor("driver-1")
	nakedAdmin := NewActor("admin-2", RoleAdmin)
	nakedSupport := NewActor("support-2", RoleSupport)

	type policyCase struct {
		name string
		fn   func(Actor) Decision
		read bool // whether support should be allowed
	}
	cases := []policyCase{
		{"ride read", CanReadAdminRides, true},
		{"ride manage", CanManageAdminRides, false},
		{"user read", CanReadAdminUsers, true},
		{"user manage", CanManageAdminUsers, false},
		{"feature read", CanReadAdminFeatures, true},
		{"feature manage", CanManageAdminFeatures, false},
		{"promotion read", CanReadAdminPromotions, true},
		{"promotion manage", CanManageAdminPromotions, false},
		{"cancellation catalog read", CanReadCancellationCatalog, true},
		{"cancellation catalog manage", CanManageCancellationCatalog, false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := tc.fn(admin); !got.Allowed {
				t.Errorf("admin should be allowed, got %+v", got)
			}
			if got := tc.fn(support); got.Allowed != tc.read {
				t.Errorf("support allowed = %v, want %v (%+v)", got.Allowed, tc.read, got)
			}
			for _, denied := range []Actor{rider, driver, nakedAdmin, nakedSupport, {}} {
				if got := tc.fn(denied); got.Allowed {
					t.Errorf("denied actor %+v should be refused, got %+v", denied, got)
				}
			}
			if got := tc.fn(Actor{}); got != (Decision{Allowed: false, Reason: ReasonUnauthenticated}) {
				t.Errorf("empty actor = %+v, want unauthenticated", got)
			}
		})
	}

	// Support cannot gain write authority from a stray write scope.
	if got := CanManageAdminUsers(support.WithScopes(ScopeUsersWrite)); got.Allowed {
		t.Fatalf("support write scope must never allow mutation: %+v", got)
	}
	// Read scopes must be satisfiable by explicit least-privilege grants.
	if got := CanReadAdminFeatures(NewActor("admin-3", RoleAdmin).WithScopes(ScopeFeaturesRead)); !got.Allowed {
		t.Fatalf("explicit admin features:read should be allowed: %+v", got)
	}
	if got := CanReadAdminUsers(NewActor("admin-4", RoleAdmin).WithScopes(ScopeUsersWrite)); !got.Allowed {
		t.Fatalf("write scope should imply read for users: %+v", got)
	}
	// A rider carrying a stray admin scope is still denied.
	if got := CanReadAdminRides(rider.WithScopes(ScopeRidesRead)); got.Allowed {
		t.Fatalf("rider with stray scope must be denied: %+v", got)
	}
}
