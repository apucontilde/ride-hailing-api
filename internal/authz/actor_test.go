package authz

import "testing"

func TestActorRolesAndScopes(t *testing.T) {
	t.Run("constructor copies roles", func(t *testing.T) {
		roles := []Role{RoleRider}
		actor := NewActor("u1", roles...)
		roles[0] = RoleAdmin
		if actor.HasRole(RoleAdmin) {
			t.Fatalf("actor roles shared backing slice with caller")
		}
		if !actor.HasRole(RoleRider) {
			t.Fatalf("expected rider role")
		}
		if actor.HasScope(ScopeRidesRead) {
			t.Fatalf("plain actor must not have privileged scopes")
		}
	})

	t.Run("role constructors grant no privilege", func(t *testing.T) {
		for _, actor := range []Actor{
			NewRiderActor("u1"),
			NewDriverActor("d1"),
			NewActor("a1", RoleAdmin),
			NewActor("s1", RoleSupport),
		} {
			if len(actor.Scopes) != 0 {
				t.Fatalf("actor %q unexpectedly has scopes: %v", actor.UserID, actor.Scopes)
			}
		}
	})

	t.Run("support defaults are read only", func(t *testing.T) {
		actor := NewSupportActor("s1")
		if !actor.HasRole(RoleSupport) {
			t.Fatalf("expected support role")
		}
		wantRead := []Scope{ScopeRidesRead, ScopeReceiptsRead, ScopePaymentsRead}
		for _, sc := range wantRead {
			if !actor.HasScope(sc) {
				t.Fatalf("support missing scope %q", sc)
			}
		}
		denied := []Scope{
			ScopeRidesWrite,
			ScopePaymentsWrite,
			ScopePaymentMethodsRead,
			ScopePaymentMethodsWrite,
		}
		for _, sc := range denied {
			if actor.HasScope(sc) {
				t.Fatalf("support unexpectedly has scope %q", sc)
			}
		}
	})

	t.Run("admin defaults exclude payment methods", func(t *testing.T) {
		actor := NewAdminActor("a1")
		if !actor.HasRole(RoleAdmin) {
			t.Fatalf("expected admin role")
		}
		granted := []Scope{
			ScopeRidesRead, ScopeRidesWrite,
			ScopeReceiptsRead,
			ScopePaymentsRead, ScopePaymentsWrite,
		}
		for _, sc := range granted {
			if !actor.HasScope(sc) {
				t.Fatalf("admin missing scope %q", sc)
			}
		}
		if actor.HasScope(ScopePaymentMethodsRead) || actor.HasScope(ScopePaymentMethodsWrite) {
			t.Fatalf("admin defaults must not grant payment-method scopes")
		}
	})

	t.Run("WithScopes copies without mutating receiver", func(t *testing.T) {
		base := NewSupportActor("s1")
		elevated := base.WithScopes(ScopePaymentMethodsRead)
		if !elevated.HasScope(ScopePaymentMethodsRead) {
			t.Fatalf("expected added scope")
		}
		if base.HasScope(ScopePaymentMethodsRead) {
			t.Fatalf("WithScopes mutated receiver")
		}
	})
}
