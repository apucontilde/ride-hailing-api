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
		RiderID:         riderID,
		PickupLat:       40.71,
		PickupLng:       -74.01,
		DropoffLat:      40.72,
		DropoffLng:      -74.02,
		PaymentStatus:   payStatus,
		TotalFare:       12.5,
		FareCurrency:    strPtrString("USD"),
		BaseFare:        2,
		DistanceFare:    8,
		TimeFare:        2.5,
		SurgeMultiplier: 1,
	}
	if driverID != "" {
		id := driverID
		ride.DriverID = &id
	}
	if methodID != "" {
		id := methodID
		ride.PaymentMethodID = &id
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

	// Completed with no method: attach a method, then retry succeeds.
	noMethodRide := seedPaymentRecoveryRide(t, srv, riderID, "", "", "completed", model.PaymentStatusPending)
	beforeAttach := srv.DoRequest("POST", "/api/v1/rides/"+noMethodRide.ID+"/payment/attempts", token, nil)
	assertErrorCode(t, beforeAttach, http.StatusConflict, "CONFLICT")

	pm1 := createPaymentMethod(t, srv, token)
	attach := srv.DoRequest("PUT", "/api/v1/rides/"+noMethodRide.ID+"/payment", token, map[string]any{
		"payment_method_id": pm1,
	})
	attach.AssertStatus(t, http.StatusOK)
	attach.AssertJSONHas(t, "ride.payment_method_id", pm1)
	attach.AssertJSONHas(t, "ride.payment_status", "pending")

	retry := srv.DoRequest("POST", "/api/v1/rides/"+noMethodRide.ID+"/payment/attempts", token, nil)
	retry.AssertStatus(t, http.StatusOK)
	retry.AssertJSONHas(t, "ride.payment_status", "paid")

	// Completed pending with a method: change + retry.
	pm2 := createPaymentMethod(t, srv, token)
	pm3 := createPaymentMethod(t, srv, token)
	pendingRide := seedPaymentRecoveryRide(t, srv, riderID, "", pm2, "completed", model.PaymentStatusPending)
	changed := srv.DoRequest("PUT", "/api/v1/rides/"+pendingRide.ID+"/payment", token, map[string]any{
		"payment_method_id": pm3,
	})
	changed.AssertStatus(t, http.StatusOK)
	changed.AssertJSONHas(t, "ride.payment_method_id", pm3)
	retryPending := srv.DoRequest("POST", "/api/v1/rides/"+pendingRide.ID+"/payment/attempts", token, nil)
	retryPending.AssertStatus(t, http.StatusOK)
	retryPending.AssertJSONHas(t, "ride.payment_status", "paid")

	// Completed failed: change + retry.
	pm4 := createPaymentMethod(t, srv, token)
	pm5 := createPaymentMethod(t, srv, token)
	failedRide := seedPaymentRecoveryRide(t, srv, riderID, "", pm4, "completed", model.PaymentStatusFailed)
	recoverFailed := srv.DoRequest("PUT", "/api/v1/rides/"+failedRide.ID+"/payment", token, map[string]any{
		"payment_method_id": pm5,
	})
	recoverFailed.AssertStatus(t, http.StatusOK)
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
	ride := seedPaymentRecoveryRide(t, srv, riderID, "", "", "completed", model.PaymentStatusPending)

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
