package authz

import (
	"net/http"
	"testing"

	"ride-hailing-api/internal/model"
)

const (
	riderA  = "11111111-1111-1111-1111-111111111111"
	riderB  = "22222222-2222-2222-2222-222222222222"
	driverA = "33333333-3333-3333-3333-333333333333"
	driverB = "44444444-4444-4444-4444-444444444444"
	adminID = "55555555-5555-5555-5555-555555555555"
	suppID  = "66666666-6666-6666-6666-666666666666"
	rideID  = "77777777-7777-7777-7777-777777777777"
)

func strptr(s string) *string { return &s }

func baseRide() model.Ride {
	return model.Ride{
		ID:            rideID,
		RiderID:       riderA,
		DriverID:      strptr(driverA),
		Status:        "accepted",
		PaymentStatus: model.PaymentStatusPending,
	}
}

func legacyRide() model.Ride {
	return model.Ride{
		ID:       rideID,
		RiderID:  riderA,
		DriverID: strptr(driverA),
		Status:   "completed",
	}
}

func TestDecisionHTTPStatus(t *testing.T) {
	tests := []struct {
		name string
		d    Decision
		want int
	}{
		{"allowed", Allow(), http.StatusOK},
		{"unauthenticated", Deny(ReasonUnauthenticated), http.StatusUnauthorized},
		{"hidden", Deny(ReasonHidden), http.StatusNotFound},
		{"forbidden", Deny(ReasonForbidden), http.StatusForbidden},
		{"invalid state", Deny(ReasonInvalidState), http.StatusConflict},
		{"unknown reason fails closed", Decision{Allowed: false, Reason: Reason("mystery")}, http.StatusForbidden},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			if got := tc.d.HTTPStatus(); got != tc.want {
				t.Fatalf("HTTPStatus() = %d, want %d", got, tc.want)
			}
		})
	}
}

func TestCanReadRide(t *testing.T) {
	ride := baseRide()
	unassigned := ride
	unassigned.DriverID = nil
	emptyDriver := ride
	emptyDriver.DriverID = strptr("")
	emptyRider := ride
	emptyRider.RiderID = ""

	tests := []struct {
		name  string
		actor Actor
		ride  model.Ride
		want  Decision
	}{
		{"own rider", NewRiderActor(riderA), ride, Allow()},
		{"other rider hidden", NewRiderActor(riderB), ride, Deny(ReasonHidden)},
		{"assigned driver", NewDriverActor(driverA), ride, Allow()},
		{"unassigned driver hidden", NewDriverActor(driverB), ride, Deny(ReasonHidden)},
		{"unassigned nil driver hidden", NewDriverActor(driverA), unassigned, Deny(ReasonHidden)},
		{"empty driver id hidden", NewDriverActor(driverA), emptyDriver, Deny(ReasonHidden)},
		{"empty rider id hidden", NewRiderActor(riderA), emptyRider, Deny(ReasonHidden)},
		{"support read", NewSupportActor(suppID), ride, Allow()},
		{"admin read", NewAdminActor(adminID), ride, Allow()},
		{"naked admin role hidden", NewActor(adminID, RoleAdmin), ride, Deny(ReasonHidden)},
		{"naked support role hidden", NewActor(suppID, RoleSupport), ride, Deny(ReasonHidden)},
		{"rider with stray scope hidden", NewRiderActor(riderB).WithScopes(ScopeRidesRead), ride, Deny(ReasonHidden)},
		{"empty actor unauthenticated", Actor{}, ride, Deny(ReasonUnauthenticated)},
		{"role but empty user id unauthenticated", NewRiderActor(""), ride, Deny(ReasonUnauthenticated)},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			if got := CanReadRide(tc.actor, tc.ride); got != tc.want {
				t.Fatalf("CanReadRide() = %+v, want %+v", got, tc.want)
			}
		})
	}
}

func TestCanReadReceipt(t *testing.T) {
	ride := baseRide()

	tests := []struct {
		name  string
		actor Actor
		want  Decision
	}{
		{"own rider", NewRiderActor(riderA), Allow()},
		{"other rider hidden", NewRiderActor(riderB), Deny(ReasonHidden)},
		{"assigned driver allowed", NewDriverActor(driverA), Allow()},
		{"unassigned driver hidden", NewDriverActor(driverB), Deny(ReasonHidden)},
		{"support read", NewSupportActor(suppID), Allow()},
		{"admin read", NewAdminActor(adminID), Allow()},
		{"naked admin hidden", NewActor(adminID, RoleAdmin), Deny(ReasonHidden)},
		{"read-only admin without receipt scope forbidden", NewActor(adminID, RoleAdmin).WithScopes(ScopeRidesRead), Deny(ReasonForbidden)},
		{"empty actor unauthenticated", Actor{}, Deny(ReasonUnauthenticated)},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			if got := CanReadReceipt(tc.actor, ride); got != tc.want {
				t.Fatalf("CanReadReceipt() = %+v, want %+v", got, tc.want)
			}
		})
	}
}

func TestCanModifyRide(t *testing.T) {
	ride := baseRide()
	pending := ride
	pending.Status = "pending"
	pending.DriverID = nil
	accepted := ride
	accepted.Status = "accepted"
	inProgress := ride
	inProgress.Status = "in_progress"
	completed := ride
	completed.Status = "completed"
	completed.PaymentStatus = model.PaymentStatusPaid
	completedFailed := completed
	completedFailed.PaymentStatus = model.PaymentStatusFailed
	completedFailed.PaymentMethodID = strptr("pm-1")
	completedFailed.PaymentMethodType = model.PaymentMethodTypeCard
	completedPaidWithMethod := completed
	completedPaidWithMethod.PaymentMethodID = strptr("pm-1")
	completedPaidWithMethod.PaymentMethodType = model.PaymentMethodTypeCard
	cashPending := baseRide()
	cashPending.Status = "completed"
	cashPending.PaymentStatus = model.PaymentStatusPending
	cashPending.PaymentMethodType = model.PaymentMethodTypeCash
	cancelledPaid := ride
	cancelledPaid.Status = "cancelled"
	cancelledPaid.PaymentStatus = model.PaymentStatusPaid

	tests := []struct {
		name   string
		actor  Actor
		ride   model.Ride
		action RideAction
		want   Decision
	}{
		// Cancel
		{"owner cancel pending", NewRiderActor(riderA), pending, RideActionCancel, Allow()},
		{"owner cancel accepted", NewRiderActor(riderA), accepted, RideActionCancel, Allow()},
		{"owner cancel in progress invalid state", NewRiderActor(riderA), inProgress, RideActionCancel, Deny(ReasonInvalidState)},
		{"other rider cancel hidden", NewRiderActor(riderB), pending, RideActionCancel, Deny(ReasonHidden)},
		{"assigned driver cancel", NewDriverActor(driverA), accepted, RideActionCancel, Allow()},
		{"unassigned driver cancel hidden", NewDriverActor(driverB), accepted, RideActionCancel, Deny(ReasonHidden)},
		{"support cancel forbidden", NewSupportActor(suppID), pending, RideActionCancel, Deny(ReasonForbidden)},
		{"support with stray write scope forbidden", NewSupportActor(suppID).WithScopes(ScopeRidesWrite), pending, RideActionCancel, Deny(ReasonForbidden)},
		{"admin cancel", NewAdminActor(adminID), pending, RideActionCancel, Allow()},
		{"admin cancel completed invalid state", NewAdminActor(adminID), completed, RideActionCancel, Deny(ReasonInvalidState)},
		{"naked admin cancel hidden", NewActor(adminID, RoleAdmin), pending, RideActionCancel, Deny(ReasonHidden)},

		// Destination
		{"owner destination pending", NewRiderActor(riderA), pending, RideActionUpdateDestination, Allow()},
		{"owner destination in progress", NewRiderActor(riderA), inProgress, RideActionUpdateDestination, Allow()},
		{"owner destination completed invalid state", NewRiderActor(riderA), completed, RideActionUpdateDestination, Deny(ReasonInvalidState)},
		{"assigned driver destination forbidden", NewDriverActor(driverA), inProgress, RideActionUpdateDestination, Deny(ReasonForbidden)},
		{"other rider destination hidden", NewRiderActor(riderB), pending, RideActionUpdateDestination, Deny(ReasonHidden)},
		{"admin destination", NewAdminActor(adminID), pending, RideActionUpdateDestination, Allow()},

		// Tip
		{"owner tip completed", NewRiderActor(riderA), completed, RideActionTip, Allow()},
		{"owner tip pending invalid state", NewRiderActor(riderA), pending, RideActionTip, Deny(ReasonInvalidState)},
		{"other rider tip hidden", NewRiderActor(riderB), completed, RideActionTip, Deny(ReasonHidden)},
		{"assigned driver tip forbidden", NewDriverActor(driverA), completed, RideActionTip, Deny(ReasonForbidden)},
		{"support tip forbidden", NewSupportActor(suppID), completed, RideActionTip, Deny(ReasonForbidden)},
		{"admin tip", NewAdminActor(adminID), completed, RideActionTip, Allow()},

		// Payment method
		{"owner method open ride", NewRiderActor(riderA), pending, RideActionUpdatePaymentMethod, Allow()},
		{"owner method completed paid invalid state", NewRiderActor(riderA), completedPaidWithMethod, RideActionUpdatePaymentMethod, Deny(ReasonInvalidState)},
		{"owner method completed failed invalid state", NewRiderActor(riderA), completedFailed, RideActionUpdatePaymentMethod, Deny(ReasonInvalidState)},
		{"owner method completed cash pending invalid state", NewRiderActor(riderA), cashPending, RideActionUpdatePaymentMethod, Deny(ReasonInvalidState)},
		{"owner method cancelled paid invalid state", NewRiderActor(riderA), cancelledPaid, RideActionUpdatePaymentMethod, Deny(ReasonInvalidState)},
		{"other rider method hidden", NewRiderActor(riderB), pending, RideActionUpdatePaymentMethod, Deny(ReasonHidden)},
		{"driver method forbidden", NewDriverActor(driverA), accepted, RideActionUpdatePaymentMethod, Deny(ReasonForbidden)},

		// Retry payment
		{"owner retry completed failed with method", NewRiderActor(riderA), completedFailed, RideActionRetryPayment, Allow()},
		{"owner retry cash pending passes to fixed conflict", NewRiderActor(riderA), cashPending, RideActionRetryPayment, Allow()},
		{"owner retry legacy no method invalid state", NewRiderActor(riderA), legacyRide(), RideActionRetryPayment, Deny(ReasonInvalidState)},
		{"owner retry paid invalid state", NewRiderActor(riderA), completedPaidWithMethod, RideActionRetryPayment, Deny(ReasonInvalidState)},
		{"owner retry pending invalid state", NewRiderActor(riderA), pending, RideActionRetryPayment, Deny(ReasonInvalidState)},
		{"other rider retry hidden", NewRiderActor(riderB), completedFailed, RideActionRetryPayment, Deny(ReasonHidden)},
		{"driver retry forbidden", NewDriverActor(driverA), completedFailed, RideActionRetryPayment, Deny(ReasonForbidden)},

		// Cash receipt confirmation (assigned driver only; hidden pattern)
		{"assigned driver confirm cash allowed", NewDriverActor(driverA), cashPending, RideActionConfirmCashReceived, Allow()},
		{"unassigned driver confirm cash hidden", NewDriverActor(driverB), cashPending, RideActionConfirmCashReceived, Deny(ReasonHidden)},
		{"other driver confirm cash hidden", NewDriverActor(driverB), completedFailed, RideActionConfirmCashReceived, Deny(ReasonHidden)},
		{"owner rider confirm cash hidden", NewRiderActor(riderA), cashPending, RideActionConfirmCashReceived, Deny(ReasonHidden)},
		{"other rider confirm cash hidden", NewRiderActor(riderB), cashPending, RideActionConfirmCashReceived, Deny(ReasonHidden)},

		// Rate
		{"owner rate completed", NewRiderActor(riderA), completed, RideActionRate, Allow()},
		{"assigned driver rate completed", NewDriverActor(driverA), completed, RideActionRate, Allow()},
		{"owner rate in progress invalid state", NewRiderActor(riderA), inProgress, RideActionRate, Deny(ReasonInvalidState)},
		{"other rider rate hidden", NewRiderActor(riderB), completed, RideActionRate, Deny(ReasonHidden)},
		{"admin rate forbidden", NewAdminActor(adminID), completed, RideActionRate, Deny(ReasonForbidden)},

		// Driver status transitions
		{"assigned driver advance accepted", NewDriverActor(driverA), accepted, RideActionAdvanceStatus, Allow()},
		{"assigned driver advance completed invalid state", NewDriverActor(driverA), completed, RideActionAdvanceStatus, Deny(ReasonInvalidState)},
		{"unassigned driver advance hidden", NewDriverActor(driverB), accepted, RideActionAdvanceStatus, Deny(ReasonHidden)},
		{"rider advance forbidden", NewRiderActor(riderA), accepted, RideActionAdvanceStatus, Deny(ReasonForbidden)},
		{"admin advance accepted", NewAdminActor(adminID), accepted, RideActionAdvanceStatus, Allow()},

		// Dispatch offer actions
		{"driver accept unassigned pending", NewDriverActor(driverB), pending, RideActionAccept, Allow()},
		{"driver decline unassigned pending", NewDriverActor(driverB), pending, RideActionDecline, Allow()},
		{"driver accept assigned ride invalid state", NewDriverActor(driverA), accepted, RideActionAccept, Deny(ReasonInvalidState)},
		{"rider accept forbidden", NewRiderActor(riderA), pending, RideActionAccept, Deny(ReasonForbidden)},

		// Misc
		{"unknown action forbidden", NewRiderActor(riderA), pending, RideAction("teleport"), Deny(ReasonForbidden)},
		{"empty actor unauthenticated", Actor{}, pending, RideActionCancel, Deny(ReasonUnauthenticated)},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			if got := CanModifyRide(tc.actor, tc.ride, tc.action); got != tc.want {
				t.Fatalf("CanModifyRide(%s) = %+v, want %+v", tc.action, got, tc.want)
			}
		})
	}
}

func paymentFor(driver string) Payment {
	return Payment{
		ID:       "pay-1",
		RideID:   rideID,
		RiderID:  riderA,
		DriverID: driver,
		Status:   model.PaymentStatusPaid,
	}
}

func TestCanReadPayment(t *testing.T) {
	payment := paymentFor(driverA)

	tests := []struct {
		name    string
		actor   Actor
		payment Payment
		want    Decision
	}{
		{"owner rider", NewRiderActor(riderA), payment, Allow()},
		{"other rider hidden", NewRiderActor(riderB), payment, Deny(ReasonHidden)},
		{"assigned driver forbidden", NewDriverActor(driverA), payment, Deny(ReasonForbidden)},
		{"unassigned driver hidden", NewDriverActor(driverB), payment, Deny(ReasonHidden)},
		{"other driver hidden", NewDriverActor(driverB), paymentFor(driverA), Deny(ReasonHidden)},
		{"support read", NewSupportActor(suppID), payment, Allow()},
		{"admin read", NewAdminActor(adminID), payment, Allow()},
		{"admin without scopes hidden", NewActor(adminID, RoleAdmin), payment, Deny(ReasonHidden)},
		{"support reads another rider's payment", NewSupportActor(riderB), payment, Allow()},
		{"empty actor unauthenticated", Actor{}, payment, Deny(ReasonUnauthenticated)},
		{"empty owner id never matches", NewRiderActor(""), payment, Deny(ReasonUnauthenticated)},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			if got := CanReadPayment(tc.actor, tc.payment); got != tc.want {
				t.Fatalf("CanReadPayment() = %+v, want %+v", got, tc.want)
			}
		})
	}
}

func TestCanManagePayment(t *testing.T) {
	payment := paymentFor(driverA)

	tests := []struct {
		name  string
		actor Actor
		want  Decision
	}{
		{"owner rider", NewRiderActor(riderA), Allow()},
		{"other rider hidden", NewRiderActor(riderB), Deny(ReasonHidden)},
		{"assigned driver forbidden", NewDriverActor(driverA), Deny(ReasonForbidden)},
		{"support read forbidden", NewSupportActor(suppID), Deny(ReasonForbidden)},
		{"admin payment write", NewAdminActor(adminID), Allow()},
		{"admin without scopes hidden", NewActor(adminID, RoleAdmin), Deny(ReasonHidden)},
		{"support with stray write scope forbidden", NewSupportActor(suppID).WithScopes(ScopePaymentsWrite), Deny(ReasonForbidden)},
		{"empty actor unauthenticated", Actor{}, Deny(ReasonUnauthenticated)},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			if got := CanManagePayment(tc.actor, payment); got != tc.want {
				t.Fatalf("CanManagePayment() = %+v, want %+v", got, tc.want)
			}
		})
	}
}

func TestPaymentMethodPolicies(t *testing.T) {
	method := model.PaymentMethod{ID: "pm-1", RiderID: riderA}
	emptyMethod := model.PaymentMethod{ID: "pm-empty"}

	readTests := []struct {
		name   string
		actor  Actor
		method model.PaymentMethod
		want   Decision
	}{
		{"owner rider", NewRiderActor(riderA), method, Allow()},
		{"other rider hidden", NewRiderActor(riderB), method, Deny(ReasonHidden)},
		{"driver hidden", NewDriverActor(driverA), method, Deny(ReasonHidden)},
		{"support default hidden", NewSupportActor(suppID), method, Deny(ReasonHidden)},
		{"support explicit read", NewSupportActor(suppID).WithScopes(ScopePaymentMethodsRead), method, Allow()},
		{"admin default hidden", NewAdminActor(adminID), method, Deny(ReasonHidden)},
		{"admin explicit read", NewAdminActor(adminID).WithScopes(ScopePaymentMethodsRead), method, Allow()},
		{"admin explicit write implies read", NewAdminActor(adminID).WithScopes(ScopePaymentMethodsWrite), method, Allow()},
		{"naked admin hidden", NewActor(adminID, RoleAdmin), method, Deny(ReasonHidden)},
		{"empty owner id hidden", NewRiderActor(riderA), emptyMethod, Deny(ReasonHidden)},
		{"empty actor unauthenticated", Actor{}, method, Deny(ReasonUnauthenticated)},
	}
	for _, tc := range readTests {
		t.Run("read/"+tc.name, func(t *testing.T) {
			if got := CanReadPaymentMethod(tc.actor, tc.method); got != tc.want {
				t.Fatalf("CanReadPaymentMethod() = %+v, want %+v", got, tc.want)
			}
		})
	}

	manageTests := []struct {
		name   string
		actor  Actor
		method model.PaymentMethod
		want   Decision
	}{
		{"owner rider", NewRiderActor(riderA), method, Allow()},
		{"other rider hidden", NewRiderActor(riderB), method, Deny(ReasonHidden)},
		{"driver hidden", NewDriverActor(driverA), method, Deny(ReasonHidden)},
		{"support default hidden", NewSupportActor(suppID), method, Deny(ReasonHidden)},
		{"support read only forbidden", NewSupportActor(suppID).WithScopes(ScopePaymentMethodsRead), method, Deny(ReasonForbidden)},
		{"admin default hidden", NewAdminActor(adminID), method, Deny(ReasonHidden)},
		{"admin read only forbidden", NewAdminActor(adminID).WithScopes(ScopePaymentMethodsRead), method, Deny(ReasonForbidden)},
		{"admin write", NewAdminActor(adminID).WithScopes(ScopePaymentMethodsWrite), method, Allow()},
		{"support read plus stray write forbidden", NewSupportActor(suppID).WithScopes(ScopePaymentMethodsRead, ScopePaymentMethodsWrite), method, Deny(ReasonForbidden)},
		{"support write only hidden", NewSupportActor(suppID).WithScopes(ScopePaymentMethodsWrite), method, Deny(ReasonHidden)},
		{"empty actor unauthenticated", Actor{}, method, Deny(ReasonUnauthenticated)},
	}
	for _, tc := range manageTests {
		t.Run("manage/"+tc.name, func(t *testing.T) {
			if got := CanManagePaymentMethod(tc.actor, tc.method); got != tc.want {
				t.Fatalf("CanManagePaymentMethod() = %+v, want %+v", got, tc.want)
			}
		})
	}
}

func TestDriverPaymentStatusAndVisibility(t *testing.T) {
	paid := baseRide()
	paid.Status = "completed"
	paid.PaymentStatus = model.PaymentStatusPaid
	failed := paid
	failed.PaymentStatus = model.PaymentStatusFailed
	failed.PaymentFailureReason = "card_declined"
	failed.PaymentMethodID = strptr("pm-secret")
	pending := paid
	pending.PaymentStatus = model.PaymentStatusPending
	pending.PaymentMethodType = ""
	cardPaid := paid
	cardPaid.PaymentMethodType = model.PaymentMethodTypeCard
	cardPaid.PaymentMethodID = strptr("pm-secret")
	walletFailed := failed
	walletFailed.PaymentMethodType = model.PaymentMethodTypeWallet
	cardPending := paid
	cardPending.PaymentStatus = model.PaymentStatusPending
	cardPending.PaymentMethodType = model.PaymentMethodTypeCard
	cardPending.PaymentMethodID = strptr("pm-secret")
	walletPending := paid
	walletPending.PaymentStatus = model.PaymentStatusPending
	walletPending.PaymentMethodType = model.PaymentMethodTypeWallet
	walletPending.PaymentMethodID = strptr("pm-secret")
	cashPendingRide := paid
	cashPendingRide.PaymentStatus = model.PaymentStatusPending
	cashPendingRide.PaymentMethodType = model.PaymentMethodTypeCash
	invalidStatus := paid
	invalidStatus.PaymentStatus = "captured"
	invalidStatus.PaymentMethodType = model.PaymentMethodTypeCard
	legacy := legacyRide()

	statusTests := []struct {
		name       string
		ride       model.Ride
		wantStatus string
		wantOK     bool
	}{
		{"paid settled", paid, model.PaymentStatusPaid, true},
		{"failed settled", failed, model.PaymentStatusFailed, true},
		{"card paid settled", cardPaid, model.PaymentStatusPaid, true},
		{"wallet failed settled", walletFailed, model.PaymentStatusFailed, true},
		{"pending read-only", pending, model.PaymentStatusPending, true},
		{"card pending read-only", cardPending, model.PaymentStatusPending, true},
		{"wallet pending read-only", walletPending, model.PaymentStatusPending, true},
		{"cash pending exposed for confirmation UI", cashPendingRide, model.PaymentStatusPending, true},
		{"invalid status rejected", invalidStatus, "", false},
		{"legacy empty invalid", legacy, "", false},
	}
	for _, tc := range statusTests {
		t.Run("status/"+tc.name, func(t *testing.T) {
			got, ok := DriverPaymentStatus(tc.ride)
			if got != tc.wantStatus || ok != tc.wantOK {
				t.Fatalf("DriverPaymentStatus() = (%q, %v), want (%q, %v)", got, ok, tc.wantStatus, tc.wantOK)
			}
			if ok && (got == failed.PaymentFailureReason || got == "pm-secret") {
				t.Fatalf("driver projection leaked non-status payment metadata: %q", got)
			}
		})
	}

	methodTests := []struct {
		name       string
		ride       model.Ride
		wantMethod string
		wantOK     bool
	}{
		{"cash", cashPendingRide, model.PaymentMethodTypeCash, true},
		{"card", cardPending, model.PaymentMethodTypeCard, true},
		{"wallet", walletFailed, model.PaymentMethodTypeWallet, true},
		{"legacy empty", legacy, "", false},
		{"unknown rejected", model.Ride{PaymentMethodType: "bogus"}, "", false},
	}
	for _, tc := range methodTests {
		t.Run("method/"+tc.name, func(t *testing.T) {
			got, ok := DriverPaymentMethodType(tc.ride)
			if got != tc.wantMethod || ok != tc.wantOK {
				t.Fatalf("DriverPaymentMethodType() = (%q, %v), want (%q, %v)", got, ok, tc.wantMethod, tc.wantOK)
			}
		})
	}

	tests := []struct {
		name  string
		actor Actor
		ride  model.Ride
		want  Decision
	}{
		{"assigned driver paid", NewDriverActor(driverA), paid, Allow()},
		{"assigned driver failed status only", NewDriverActor(driverA), failed, Allow()},
		{"assigned driver card paid allowed", NewDriverActor(driverA), cardPaid, Allow()},
		{"assigned driver wallet failed allowed", NewDriverActor(driverA), walletFailed, Allow()},
		{"assigned driver pending allowed", NewDriverActor(driverA), pending, Allow()},
		{"assigned driver card pending allowed", NewDriverActor(driverA), cardPending, Allow()},
		{"assigned driver wallet pending allowed", NewDriverActor(driverA), walletPending, Allow()},
		{"assigned driver cash pending allowed", NewDriverActor(driverA), cashPendingRide, Allow()},
		{"assigned driver invalid status forbidden", NewDriverActor(driverA), invalidStatus, Deny(ReasonForbidden)},
		{"assigned driver legacy forbidden", NewDriverActor(driverA), legacy, Deny(ReasonForbidden)},
		{"unassigned driver pending hidden", NewDriverActor(driverB), pending, Deny(ReasonHidden)},
		{"unassigned driver paid hidden", NewDriverActor(driverB), paid, Deny(ReasonHidden)},
		{"other driver hidden", NewDriverActor(driverB), paid, Deny(ReasonHidden)},
		{"support read", NewSupportActor(suppID), pending, Allow()},
		{"admin read", NewAdminActor(adminID), pending, Allow()},
		{"owner rider forbidden", NewRiderActor(riderA), paid, Deny(ReasonForbidden)},
		{"other rider hidden", NewRiderActor(riderB), paid, Deny(ReasonHidden)},
		{"naked admin hidden", NewActor(adminID, RoleAdmin), paid, Deny(ReasonHidden)},
		{"empty actor unauthenticated", Actor{}, paid, Deny(ReasonUnauthenticated)},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			if got := CanViewDriverPaymentStatus(tc.actor, tc.ride); got != tc.want {
				t.Fatalf("CanViewDriverPaymentStatus() = %+v, want %+v", got, tc.want)
			}
		})
	}
}

func TestIsSettledPaymentStatus(t *testing.T) {
	cases := map[string]bool{
		model.PaymentStatusPaid:    true,
		model.PaymentStatusFailed:  true,
		model.PaymentStatusPending: false,
		"":                         false,
		"processing":               false,
	}
	for status, want := range cases {
		if got := IsSettledPaymentStatus(status); got != want {
			t.Fatalf("IsSettledPaymentStatus(%q) = %v, want %v", status, got, want)
		}
	}
}
