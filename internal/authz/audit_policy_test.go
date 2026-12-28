package authz

import "testing"

func TestCanReadAuditLogsPolicy(t *testing.T) {
	cases := []struct {
		name  string
		actor Actor
		want  Decision
	}{
		{"admin default", NewAdminActor("admin-1"), Allow()},
		{"support default", NewSupportActor("support-1"), Allow()},
		{"admin explicit audit read", NewActor("admin-1", RoleAdmin).WithScopes(ScopeAuditRead), Allow()},
		{"support explicit audit read", NewActor("support-1", RoleSupport).WithScopes(ScopeAuditRead), Allow()},
		{"admin without scope forbidden", NewActor("admin-1", RoleAdmin), Deny(ReasonForbidden)},
		{"support without scope forbidden", NewActor("support-1", RoleSupport), Deny(ReasonForbidden)},
		{"rider forbidden even with scope", NewRiderActor("rider-1").WithScopes(ScopeAuditRead), Deny(ReasonForbidden)},
		{"driver forbidden even with scope", NewDriverActor("driver-1").WithScopes(ScopeAuditRead), Deny(ReasonForbidden)},
		{"empty actor unauthenticated", Actor{}, Deny(ReasonUnauthenticated)},
		{"admin empty id unauthenticated", NewAdminActor(""), Deny(ReasonUnauthenticated)},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := CanReadAuditLogs(tc.actor); got != tc.want {
				t.Fatalf("CanReadAuditLogs(%+v) = %+v, want %+v", tc.actor, got, tc.want)
			}
		})
	}
}
