package authz

import (
	"testing"

	"ride-hailing-api/internal/model"
)

func TestCanModifyRideCancelAlreadyCancelledIsIdempotentForParticipant(t *testing.T) {
	cancelled := baseRide()
	cancelled.Status = "cancelled"

	tests := []struct {
		name  string
		actor Actor
		want  Decision
	}{
		{"owner rider repeat cancel", NewRiderActor(riderA), Allow()},
		{"assigned driver repeat cancel", NewDriverActor(driverA), Allow()},
		{"foreign rider repeat cancel hidden", NewRiderActor(riderB), Deny(ReasonHidden)},
		{"unassigned driver repeat cancel hidden", NewDriverActor(driverB), Deny(ReasonHidden)},
		{"support repeat cancel forbidden", NewSupportActor(suppID), Deny(ReasonForbidden)},
		{"admin rides write repeat cancel", NewAdminActor(adminID), Allow()},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			if got := CanModifyRide(tc.actor, cancelled, RideActionCancel); got != tc.want {
				t.Fatalf("CanModifyRide(cancel cancelled) = %+v, want %+v", got, tc.want)
			}
		})
	}
}

func TestCanAccessSelf(t *testing.T) {
	tests := []struct {
		name   string
		actor  Actor
		target string
		want   Decision
	}{
		{"same rider", NewRiderActor(riderA), riderA, Allow()},
		{"same driver", NewDriverActor(driverA), driverA, Allow()},
		{"other user hidden", NewRiderActor(riderA), riderB, Deny(ReasonHidden)},
		{"empty target hidden", NewRiderActor(riderA), "", Deny(ReasonHidden)},
		{"empty actor unauthenticated", Actor{}, riderA, Deny(ReasonUnauthenticated)},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			if got := CanAccessSelf(tc.actor, tc.target); got != tc.want {
				t.Fatalf("CanAccessSelf() = %+v, want %+v", got, tc.want)
			}
		})
	}
}

func TestCanAccessRiderSelf(t *testing.T) {
	tests := []struct {
		name  string
		actor Actor
		want  Decision
	}{
		{"rider allowed", NewRiderActor(riderA), Allow()},
		{"driver forbidden", NewDriverActor(driverA), Deny(ReasonForbidden)},
		{"admin forbidden", NewAdminActor(adminID), Deny(ReasonForbidden)},
		{"support forbidden", NewSupportActor(suppID), Deny(ReasonForbidden)},
		{"empty actor unauthenticated", Actor{}, Deny(ReasonUnauthenticated)},
		{"rider with empty id unauthenticated", NewRiderActor(""), Deny(ReasonUnauthenticated)},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			if got := CanAccessRiderSelf(tc.actor); got != tc.want {
				t.Fatalf("CanAccessRiderSelf() = %+v, want %+v", got, tc.want)
			}
		})
	}
}

func TestAdminPaymentPolicies(t *testing.T) {
	readTests := []struct {
		name  string
		actor Actor
		want  Decision
	}{
		{"admin default read", NewAdminActor(adminID), Allow()},
		{"admin write implies read", NewActor(adminID, RoleAdmin).WithScopes(ScopePaymentsWrite), Allow()},
		{"admin read scope", NewActor(adminID, RoleAdmin).WithScopes(ScopePaymentsRead), Allow()},
		{"support default read", NewSupportActor(suppID), Allow()},
		{"support without scope forbidden", NewActor(suppID, RoleSupport), Deny(ReasonForbidden)},
		{"support write scope alone cannot read", NewActor(suppID, RoleSupport).WithScopes(ScopePaymentsWrite), Deny(ReasonForbidden)},
		{"admin without scope forbidden", NewActor(adminID, RoleAdmin), Deny(ReasonForbidden)},
		{"rider forbidden", NewRiderActor(riderA), Deny(ReasonForbidden)},
		{"driver forbidden", NewDriverActor(driverA), Deny(ReasonForbidden)},
		{"empty actor unauthenticated", Actor{}, Deny(ReasonUnauthenticated)},
	}
	for _, tc := range readTests {
		t.Run("read/"+tc.name, func(t *testing.T) {
			if got := CanReadAdminPayments(tc.actor); got != tc.want {
				t.Fatalf("CanReadAdminPayments() = %+v, want %+v", got, tc.want)
			}
		})
	}

	manageTests := []struct {
		name  string
		actor Actor
		want  Decision
	}{
		{"admin default write", NewAdminActor(adminID), Allow()},
		{"admin payments write", NewActor(adminID, RoleAdmin).WithScopes(ScopePaymentsWrite), Allow()},
		{"admin read only forbidden", NewActor(adminID, RoleAdmin).WithScopes(ScopePaymentsRead), Deny(ReasonForbidden)},
		{"support default read only forbidden", NewSupportActor(suppID), Deny(ReasonForbidden)},
		{"support with stray write forbidden", NewSupportActor(suppID).WithScopes(ScopePaymentsWrite), Deny(ReasonForbidden)},
		{"rider forbidden", NewRiderActor(riderA), Deny(ReasonForbidden)},
		{"driver forbidden", NewDriverActor(driverA), Deny(ReasonForbidden)},
		{"empty actor unauthenticated", Actor{}, Deny(ReasonUnauthenticated)},
	}
	for _, tc := range manageTests {
		t.Run("manage/"+tc.name, func(t *testing.T) {
			if got := CanManageAdminPayments(tc.actor); got != tc.want {
				t.Fatalf("CanManageAdminPayments() = %+v, want %+v", got, tc.want)
			}
		})
	}
}

func TestCanReadDriverLocation(t *testing.T) {
	activeForRiderA := baseRide()
	activeForRiderA.Status = "accepted"
	otherActive := baseRide()
	otherActive.RiderID = riderB

	tests := []struct {
		name   string
		actor  Actor
		target string
		ride   *model.Ride
		want   Decision
	}{
		{"driver self", NewDriverActor(driverA), driverA, nil, Allow()},
		{"assigned rider active ride", NewRiderActor(riderA), driverA, &activeForRiderA, Allow()},
		{"rider different target driver hidden", NewRiderActor(riderA), driverB, &activeForRiderA, Deny(ReasonHidden)},
		{"rider without active ride hidden", NewRiderActor(riderA), driverA, nil, Deny(ReasonHidden)},
		{"rider with someone else's active ride hidden", NewRiderActor(riderA), driverA, &otherActive, Deny(ReasonHidden)},
		{"foreign driver hidden", NewDriverActor(driverB), driverA, nil, Deny(ReasonHidden)},
		{"support read", NewSupportActor(suppID), driverA, nil, Allow()},
		{"admin read", NewAdminActor(adminID), driverA, nil, Allow()},
		{"naked admin hidden", NewActor(adminID, RoleAdmin), driverA, nil, Deny(ReasonHidden)},
		{"empty target hidden", NewDriverActor(driverA), "", nil, Deny(ReasonHidden)},
		{"empty actor unauthenticated", Actor{}, driverA, nil, Deny(ReasonUnauthenticated)},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			if got := CanReadDriverLocation(tc.actor, tc.target, tc.ride); got != tc.want {
				t.Fatalf("CanReadDriverLocation() = %+v, want %+v", got, tc.want)
			}
		})
	}
}
