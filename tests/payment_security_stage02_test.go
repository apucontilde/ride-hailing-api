package tests

import (
	"context"
	"net/http"
	"strings"
	"testing"
	"time"

	"ride-hailing-api/internal/model"
	"ride-hailing-api/internal/router"
	"ride-hailing-api/internal/service"
	"ride-hailing-api/tests/testutil"
)

func strPtrString(v string) *string { return &v }

func seedPaymentRecoveryRide(t *testing.T, srv *riderServicesFixture, riderID, driverID, methodID, status, payStatus string) *model.Ride {
	t.Helper()
	ride := &model.Ride{
		RiderID:           riderID,
		PickupLat:         40.71,
		PickupLng:         -74.01,
		DropoffLat:        40.72,
		DropoffLng:        -74.02,
		PaymentMethodType: model.PaymentMethodTypeCash,
		PaymentStatus:     payStatus,
		TotalFare:         12.5,
		FareCurrency:      strPtrString("USD"),
		BaseFare:          2,
		DistanceFare:      8,
		TimeFare:          2.5,
		SurgeMultiplier:   1,
	}
	if driverID != "" {
		id := driverID
		ride.DriverID = &id
	}
	if methodID != "" {
		id := methodID
		ride.PaymentMethodID = &id
		ride.PaymentMethodType = model.PaymentMethodTypeCard
	}
	if err := srv.RideRepo.CreateRide(ride); err != nil {
		t.Fatalf("seed ride: %v", err)
	}
	testutil.SeedRideBreakdown(srv.FareRepo, ride)
	if status != "pending" {
		if err := srv.RideRepo.UpdateRideStatus(ride.ID, status, nil); err != nil {
			t.Fatalf("set ride status %q: %v", status, err)
		}
	}
	return ride
}

func TestCompletedNonPaidPaymentRecoveryMatrix(t *testing.T) {
	proc := &fakePaymentProviderAdapter{result: service.PaymentProviderResult{ProviderReference: "ch_recover"}}
	srv := newRiderServicesFixtureWithOptions(t, router.WithPaymentProviderAdapter(proc))
	token, riderID := srv.register(t, "pay.recover@test.com", "+12000001201")

	// Completed classification as Cash (no saved method): card attempts answer
	// the fixed Cash conflict and no method change is allowed after completion.
	pm1 := createPaymentMethod(t, srv, token)
	cashRide := seedPaymentRecoveryRide(t, srv, riderID, "", "", "completed", model.PaymentStatusPending)
	attachCash := srv.DoRequest("PUT", "/api/v1/rides/"+cashRide.ID+"/payment", token, map[string]any{
		"payment_method_id": pm1,
	})
	assertErrorCode(t, attachCash, http.StatusConflict, "CONFLICT")
	beforeAttach := srv.DoRequest("POST", "/api/v1/rides/"+cashRide.ID+"/payment/attempts", token, nil)
	assertErrorCode(t, beforeAttach, http.StatusConflict, "CONFLICT")
	beforeAttach.AssertJSONHas(t, "error.message", service.MsgCashPaymentAttemptNotAllowed)
	if proc.callCount() != 0 {
		t.Fatalf("cash ride attempt invoked provider %d times, want 0", proc.callCount())
	}

	// Completed pending with a saved method: no switch after completion, but
	// retrying the existing method recovers.
	pm2 := createPaymentMethod(t, srv, token)
	pm3 := createPaymentMethod(t, srv, token)
	pendingRide := seedPaymentRecoveryRide(t, srv, riderID, "", pm2, "completed", model.PaymentStatusPending)
	changed := srv.DoRequest("PUT", "/api/v1/rides/"+pendingRide.ID+"/payment", token, map[string]any{
		"payment_method_id": pm3,
	})
	assertErrorCode(t, changed, http.StatusConflict, "CONFLICT")
	retryPending := srv.DoRequest("POST", "/api/v1/rides/"+pendingRide.ID+"/payment/attempts", token, nil)
	retryPending.AssertStatus(t, http.StatusOK)
	retryPending.AssertJSONHas(t, "ride.payment_status", "paid")

	// Completed failed saved method: no switch after completion; retry works.
	pm4 := createPaymentMethod(t, srv, token)
	pm5 := createPaymentMethod(t, srv, token)
	failedRide := seedPaymentRecoveryRide(t, srv, riderID, "", pm4, "completed", model.PaymentStatusFailed)
	recoverFailed := srv.DoRequest("PUT", "/api/v1/rides/"+failedRide.ID+"/payment", token, map[string]any{
		"payment_method_id": pm5,
	})
	assertErrorCode(t, recoverFailed, http.StatusConflict, "CONFLICT")
	retryFailed := srv.DoRequest("POST", "/api/v1/rides/"+failedRide.ID+"/payment/attempts", token, nil)
	retryFailed.AssertStatus(t, http.StatusOK)
	retryFailed.AssertJSONHas(t, "ride.payment_status", "paid")

	// Completed paid: both change and retry stay locked.
	pm6 := createPaymentMethod(t, srv, token)
	pm7 := createPaymentMethod(t, srv, token)
	paidRide := seedPaymentRecoveryRide(t, srv, riderID, "", pm6, "completed", model.PaymentStatusPaid)
	paidChange := srv.DoRequest("PUT", "/api/v1/rides/"+paidRide.ID+"/payment", token, map[string]any{
		"payment_method_id": pm7,
	})
	assertErrorCode(t, paidChange, http.StatusConflict, "CONFLICT")
	paidRetry := srv.DoRequest("POST", "/api/v1/rides/"+paidRide.ID+"/payment/attempts", token, nil)
	assertErrorCode(t, paidRetry, http.StatusConflict, "CONFLICT")

	// no_driver_available is terminal and must be rejected with 409 (issue #30).
	pm8 := createPaymentMethod(t, srv, token)
	pm9 := createPaymentMethod(t, srv, token)
	noDriverRide := seedPaymentRecoveryRide(t, srv, riderID, "", pm8, "no_driver_available", model.PaymentStatusPending)
	noDriverChange := srv.DoRequest("PUT", "/api/v1/rides/"+noDriverRide.ID+"/payment", token, map[string]any{
		"payment_method_id": pm9,
	})
	assertErrorCode(t, noDriverChange, http.StatusConflict, "CONFLICT")
}

func TestCompletedRidePaymentMethodDeletionRules(t *testing.T) {
	srv := newRiderServicesFixture(t)
	token, riderID := srv.register(t, "pay.delete@test.com", "+12000001202")

	tests := []struct {
		name       string
		payStatus  string
		attach     bool
		wantDelete int
	}{
		{"completed pending blocks delete", model.PaymentStatusPending, true, http.StatusConflict},
		{"completed failed blocks delete", model.PaymentStatusFailed, true, http.StatusConflict},
		{"completed paid allows delete", model.PaymentStatusPaid, true, http.StatusOK},
		{"completed without method allows delete", model.PaymentStatusPending, false, http.StatusOK},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			pm := createPaymentMethod(t, srv, token)
			methodID := pm
			if !tc.attach {
				methodID = ""
			}
			seedPaymentRecoveryRide(t, srv, riderID, "", methodID, "completed", tc.payStatus)
			del := srv.DoRequest("DELETE", "/api/v1/rider/payment-methods/"+pm, token, nil)
			del.AssertStatus(t, tc.wantDelete)
		})
	}
}

func TestPaymentFailureReasonNeverLeaksProviderText(t *testing.T) {
	rawProviderText := "stripe: card was declined by issuer secret-123"
	proc := &fakePaymentProviderAdapter{err: &service.PaymentFailureError{Reason: rawProviderText}}
	srv := newRiderServicesFixtureWithOptions(t, router.WithPaymentProviderAdapter(proc))
	riderToken, riderID := srv.register(t, "pay.publiccode@test.com", "+12000001203")
	driverToken, driverID := registerDriverOn(t, srv.TestServer, "pay.publiccode.driver@test.com", "+12000001204")
	pmID := createPaymentMethod(t, srv, riderToken)
	ride := seedPaymentRecoveryRide(t, srv, riderID, driverID, pmID, "in_progress", model.PaymentStatusPending)

	completed := srv.DoRequest("PUT", "/api/v1/driver/rides/"+ride.ID+"/status", driverToken, map[string]string{
		"status": "completed",
	})
	completed.AssertStatus(t, http.StatusOK)
	completed.AssertJSONHas(t, "ride.payment_status", "failed")
	completed.AssertJSONHas(t, "ride.payment_failure_reason", model.PaymentFailureFailed)
	if strings.Contains(string(completed.Body), "stripe") || strings.Contains(string(completed.Body), "secret-123") {
		t.Fatalf("public completion response leaked raw provider text: %s", completed.Body)
	}

	attempts, err := srv.attempts.FindAttemptsByRide(context.Background(), ride.ID)
	if err != nil {
		t.Fatalf("list attempts: %v", err)
	}
	if len(attempts) != 1 {
		t.Fatalf("attempts len = %d, want 1", len(attempts))
	}
	if attempts[0].FailureCode != model.PaymentFailureFailed {
		t.Fatalf("attempt failure_code = %q, want %q", attempts[0].FailureCode, model.PaymentFailureFailed)
	}
	if !strings.Contains(attempts[0].FailureDetail, "stripe") {
		t.Fatalf("raw provider detail was not preserved server-side: %q", attempts[0].FailureDetail)
	}

	// A direct runtime update with arbitrary text is normalized too.
	rawRide := seedPaymentRecoveryRide(t, srv, riderID, "", "", "completed", model.PaymentStatusPending)
	if updateErr := srv.RideRepo.UpdateRidePaymentStatus(rawRide.ID, model.PaymentStatusFailed,
		"provider raw error text", time.Now()); updateErr != nil {
		t.Fatalf("update payment status: %v", updateErr)
	}
	loaded, err := srv.RideRepo.FindByID(rawRide.ID)
	if err != nil {
		t.Fatalf("reload ride: %v", err)
	}
	if loaded.PaymentFailureReason != model.PaymentFailureFailed {
		t.Fatalf("stored reason = %q, want %q", loaded.PaymentFailureReason, model.PaymentFailureFailed)
	}
}

func TestTipReplayAfterPaymentMethodDeleted(t *testing.T) {
	srv := newRiderServicesFixture(t)
	riderToken, riderID := srv.register(t, "tips.replay@test.com", "+12000001205")
	pmID := createPaymentMethod(t, srv, riderToken)
	ride := seedCompletedTypedRide(t, srv, riderID, model.PaymentMethodTypeCard)

	first := srv.DoRequest("POST", "/api/v1/rides/"+ride.ID+"/tip", riderToken, map[string]any{
		"amount_cents":      500,
		"payment_method_id": pmID,
	})
	first.AssertStatus(t, http.StatusCreated)
	first.AssertJSONHas(t, "tip.amount_cents", float64(500))

	// Delete the method (allowed because no ride references it), then replay
	// the same tip request with that now-deleted method id: replay must return
	// the stored tip rather than validating the method first.
	del := srv.DoRequest("DELETE", "/api/v1/rider/payment-methods/"+pmID, riderToken, nil)
	del.AssertStatus(t, http.StatusOK)

	replay := srv.DoRequest("POST", "/api/v1/rides/"+ride.ID+"/tip", riderToken, map[string]any{
		"amount_cents":      9900,
		"payment_method_id": pmID,
	})
	replay.AssertStatus(t, http.StatusOK)
	replay.AssertJSONHas(t, "tip.ride_id", ride.ID)
	replay.AssertJSONHas(t, "tip.amount_cents", float64(500))
}
