package tests

import (
	"net/http"
	"sync"
	"testing"
	"time"

	"ride-hailing-api/internal/model"
	"ride-hailing-api/internal/router"
	"ride-hailing-api/internal/service"
)

type fakePaymentProcessor struct {
	mu    sync.Mutex
	err   error
	calls []string
}

func (p *fakePaymentProcessor) Charge(_ *model.Ride, paymentMethodID string) error {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.calls = append(p.calls, paymentMethodID)
	return p.err
}

func (p *fakePaymentProcessor) setErr(err error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.err = err
}

func (p *fakePaymentProcessor) callCount() int {
	p.mu.Lock()
	defer p.mu.Unlock()
	return len(p.calls)
}

func seedRideWithPayment(t *testing.T, srv *riderServicesFixture, riderID, driverID, methodID, status, payStatus string) *model.Ride {
	t.Helper()
	ride := &model.Ride{
		RiderID:         riderID,
		PickupLat:       40.71,
		PickupLng:       -74.01,
		DropoffLat:      40.72,
		DropoffLng:      -74.02,
		PaymentMethodID: &methodID,
		PaymentStatus:   payStatus,
		TotalFare:       12.5,
		BaseFare:        2,
		DistanceFare:    8,
		TimeFare:        2.5,
		SurgeMultiplier: 1,
	}
	if driverID != "" {
		ride.DriverID = &driverID
	}
	if err := srv.RideRepo.CreateRide(ride); err != nil {
		t.Fatalf("seed ride: %v", err)
	}
	if status != "pending" {
		if err := srv.RideRepo.UpdateRideStatus(ride.ID, status, nil); err != nil {
			t.Fatalf("set ride status %q: %v", status, err)
		}
		ride.Status = status
	}
	return ride
}

func createRideBody(paymentMethodID string) map[string]any {
	body := map[string]any{
		"pickup_lat":  40.71,
		"pickup_lng":  -74.01,
		"dropoff_lat": 40.72,
		"dropoff_lng": -74.02,
	}
	if paymentMethodID != "" {
		body["payment_method_id"] = paymentMethodID
	}
	return body
}

func TestCreateRideLinksRiderPaymentMethod(t *testing.T) {
	srv := newRiderServicesFixture(t)
	token, _ := srv.register(t, "pay.create@test.com", "+12000000101")
	otherToken, _ := srv.register(t, "pay.create.other@test.com", "+12000000102")

	pmID := createPaymentMethod(t, srv, token)
	otherPM := createPaymentMethod(t, srv, otherToken)

	created := srv.DoRequest("POST", "/api/v1/rides", token, createRideBody(pmID))
	created.AssertStatus(t, http.StatusCreated)
	created.AssertJSONHas(t, "ride.payment_method_id", pmID)
	created.AssertJSONHas(t, "ride.payment_status", "pending")
	created.AssertJSONHas(t, "ride.payment_paid_at", nil)
	created.AssertJSONHas(t, "ride.payment_failed_at", nil)
	created.AssertJSONHas(t, "ride.payment_failure_reason", "")

	load := srv.DoRequest("GET", "/api/v1/rides/"+decodeJSONBody(t, created)["ride"].(map[string]any)["id"].(string), token, nil)
	load.AssertStatus(t, http.StatusOK)
	load.AssertJSONHas(t, "ride.payment_method_id", pmID)

	// Another rider's method cannot be linked.
	foreign := srv.DoRequest("POST", "/api/v1/rides", token, createRideBody(otherPM))
	assertErrorCode(t, foreign, http.StatusNotFound, "NOT_FOUND")

	// Malformed ids are validation errors, not 500s.
	malformed := srv.DoRequest("POST", "/api/v1/rides", token, createRideBody("not-a-uuid"))
	assertErrorCode(t, malformed, http.StatusUnprocessableEntity, "VALIDATION_ERROR")

	// Omitting the method stays backwards compatible and keeps pending honest.
	noMethod := srv.DoRequest("POST", "/api/v1/rides", token, createRideBody(""))
	noMethod.AssertStatus(t, http.StatusCreated)
	noMethod.AssertJSONHas(t, "ride.payment_status", "pending")
	noMethod.AssertJSONHas(t, "ride.payment_method_id", nil)
}

func TestRidePaymentMethodUpdateRulesAndDeleteConflict(t *testing.T) {
	srv := newRiderServicesFixture(t)
	token, riderID := srv.register(t, "pay.update@test.com", "+12000000103")
	otherToken, otherID := srv.register(t, "pay.update.other@test.com", "+12000000104")

	pm1 := createPaymentMethod(t, srv, token)
	pm2 := createPaymentMethod(t, srv, token)
	otherPM := createPaymentMethod(t, srv, otherToken)

	ride := seedRideWithPayment(t, srv, riderID, "", pm1, "pending", "pending")

	update := srv.DoRequest("PUT", "/api/v1/rides/"+ride.ID+"/payment-method", token, map[string]any{
		"payment_method_id": pm2,
	})
	update.AssertStatus(t, http.StatusOK)
	update.AssertJSONHas(t, "ride.payment_method_id", pm2)
	update.AssertJSONHas(t, "ride.payment_status", "pending")

	// Foreign/malformed/missing ids.
	foreign := srv.DoRequest("PUT", "/api/v1/rides/"+ride.ID+"/payment-method", token, map[string]any{
		"payment_method_id": otherPM,
	})
	assertErrorCode(t, foreign, http.StatusNotFound, "NOT_FOUND")
	malformed := srv.DoRequest("PUT", "/api/v1/rides/"+ride.ID+"/payment-method", token, map[string]any{
		"payment_method_id": "nope",
	})
	assertErrorCode(t, malformed, http.StatusUnprocessableEntity, "VALIDATION_ERROR")
	missing := srv.DoRequest("PUT", "/api/v1/rides/"+ride.ID+"/payment-method", token, map[string]any{})
	assertErrorCode(t, missing, http.StatusUnprocessableEntity, "VALIDATION_ERROR")

	// Another rider's ride is indistinguishable from a missing one.
	otherRide := seedRideWithPayment(t, srv, otherID, "", otherPM, "pending", "pending")
	notOwner := srv.DoRequest("PUT", "/api/v1/rides/"+otherRide.ID+"/payment-method", token, map[string]any{
		"payment_method_id": pm1,
	})
	assertErrorCode(t, notOwner, http.StatusNotFound, "NOT_FOUND")

	// A method backing an active ride cannot be deleted out from under it.
	deleteInUse := srv.DoRequest("DELETE", "/api/v1/rider/payment-methods/"+pm2, token, nil)
	assertErrorCode(t, deleteInUse, http.StatusConflict, "CONFLICT")

	// Completed + paid is locked.
	if err := srv.RideRepo.UpdateRideStatus(ride.ID, "completed", nil); err != nil {
		t.Fatalf("complete ride: %v", err)
	}
	if err := srv.RideRepo.UpdateRidePaymentStatus(ride.ID, model.PaymentStatusPaid, "", time.Now()); err != nil {
		t.Fatalf("mark paid: %v", err)
	}
	locked := srv.DoRequest("PUT", "/api/v1/rides/"+ride.ID+"/payment-method", token, map[string]any{
		"payment_method_id": pm1,
	})
	assertErrorCode(t, locked, http.StatusConflict, "CONFLICT")

	// A failed payment reopens the method for recovery even after completion.
	if err := srv.RideRepo.UpdateRidePaymentStatus(ride.ID, model.PaymentStatusFailed, "card_declined", time.Now()); err != nil {
		t.Fatalf("mark failed: %v", err)
	}
	recover := srv.DoRequest("PUT", "/api/v1/rides/"+ride.ID+"/payment-method", token, map[string]any{
		"payment_method_id": pm1,
	})
	recover.AssertStatus(t, http.StatusOK)
	recover.AssertJSONHas(t, "ride.payment_method_id", pm1)
	recover.AssertJSONHas(t, "ride.payment_status", "pending")
	recover.AssertJSONHas(t, "ride.payment_failure_reason", "")
	recover.AssertJSONHas(t, "ride.payment_failed_at", nil)
}

func TestCompletionRecordsFailedPaymentAndRetryRecovers(t *testing.T) {
	proc := &fakePaymentProcessor{err: &service.PaymentFailureError{Reason: "card_declined"}}
	srv := newRiderServicesFixtureWithOptions(t, router.WithPaymentProcessor(proc))
	riderToken, riderID := srv.register(t, "pay.fail@test.com", "+12000000105")
	driverToken, driverID := registerDriverOn(t, srv.TestServer, "pay.driver@test.com", "+12000000106")
	pm1 := createPaymentMethod(t, srv, riderToken)
	pm2 := createPaymentMethod(t, srv, riderToken)

	ride := seedRideWithPayment(t, srv, riderID, driverID, pm1, "in_progress", "pending")

	completed := srv.DoRequest("PUT", "/api/v1/driver/rides/"+ride.ID+"/status", driverToken, map[string]string{
		"status": "completed",
	})
	completed.AssertStatus(t, http.StatusOK)
	completed.AssertJSONHas(t, "ride.payment_status", "failed")
	completed.AssertJSONHas(t, "ride.payment_failure_reason", "card_declined")
	completed.AssertJSONHas(t, "ride.payment_failed_at")
	if proc.callCount() != 1 {
		t.Fatalf("charge calls = %d, want 1", proc.callCount())
	}

	// Rider changes the failed method; the lifecycle resets to pending.
	changed := srv.DoRequest("PUT", "/api/v1/rides/"+ride.ID+"/payment-method", riderToken, map[string]any{
		"payment_method_id": pm2,
	})
	changed.AssertStatus(t, http.StatusOK)
	changed.AssertJSONHas(t, "ride.payment_status", "pending")

	// Retry succeeds through the injected processor and records paid.
	proc.setErr(nil)
	retried := srv.DoRequest("POST", "/api/v1/rides/"+ride.ID+"/payment/retry", riderToken, nil)
	retried.AssertStatus(t, http.StatusOK)
	retried.AssertJSONHas(t, "ride.payment_status", "paid")
	retried.AssertJSONHas(t, "ride.payment_paid_at")
	retried.AssertJSONHas(t, "ride.payment_failure_reason", "")
	retried.AssertJSONHas(t, "ride.payment_failed_at", nil)
	if proc.callCount() != 2 {
		t.Fatalf("charge calls after retry = %d, want 2", proc.callCount())
	}

	again := srv.DoRequest("POST", "/api/v1/rides/"+ride.ID+"/payment/retry", riderToken, nil)
	assertErrorCode(t, again, http.StatusConflict, "CONFLICT")
}

func TestPaymentRetryUnavailableWithoutProcessor(t *testing.T) {
	srv := newRiderServicesFixture(t)
	riderToken, riderID := srv.register(t, "pay.noproc@test.com", "+12000000107")
	pmID := createPaymentMethod(t, srv, riderToken)
	ride := seedRideWithPayment(t, srv, riderID, "", pmID, "completed", model.PaymentStatusFailed)

	retry := srv.DoRequest("POST", "/api/v1/rides/"+ride.ID+"/payment/retry", riderToken, nil)
	assertErrorCode(t, retry, http.StatusServiceUnavailable, "PAYMENT_UNAVAILABLE")
}
