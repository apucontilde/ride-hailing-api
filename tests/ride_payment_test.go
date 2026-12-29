package tests

import (
	"context"
	"errors"
	"net/http"
	"sync"
	"testing"
	"time"

	"ride-hailing-api/internal/model"
	"ride-hailing-api/internal/repository"
	"ride-hailing-api/internal/router"
	"ride-hailing-api/internal/service"
	"ride-hailing-api/tests/testutil"
)

type fakePaymentProviderAdapter struct {
	mu        sync.Mutex
	err       error
	result    service.PaymentProviderResult
	calls     []service.PaymentProviderRequest
	deadlines []bool
}

func (p *fakePaymentProviderAdapter) Authorize(ctx context.Context, _ service.PaymentProviderRequest) (service.PaymentProviderResult, error) {
	_, _ = ctx.Deadline()
	return p.result, p.err
}

func (p *fakePaymentProviderAdapter) Capture(ctx context.Context, req service.PaymentProviderRequest) (service.PaymentProviderResult, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.calls = append(p.calls, req)
	_, hasDeadline := ctx.Deadline()
	p.deadlines = append(p.deadlines, hasDeadline)
	return p.result, p.err
}

func (p *fakePaymentProviderAdapter) Refund(ctx context.Context, _ service.PaymentProviderRequest) (service.PaymentProviderResult, error) {
	_, _ = ctx.Deadline()
	return p.result, p.err
}

func (p *fakePaymentProviderAdapter) Void(ctx context.Context, _ service.PaymentProviderRequest) (service.PaymentProviderResult, error) {
	_, _ = ctx.Deadline()
	return p.result, p.err
}

func (p *fakePaymentProviderAdapter) LookupStatus(ctx context.Context, _ service.PaymentProviderRequest) (service.PaymentProviderResult, error) {
	_, _ = ctx.Deadline()
	return p.result, p.err
}

func (p *fakePaymentProviderAdapter) setErr(err error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.err = err
}

func (p *fakePaymentProviderAdapter) callCount() int {
	p.mu.Lock()
	defer p.mu.Unlock()
	return len(p.calls)
}

func (p *fakePaymentProviderAdapter) requests() []service.PaymentProviderRequest {
	p.mu.Lock()
	defer p.mu.Unlock()
	return append([]service.PaymentProviderRequest(nil), p.calls...)
}

func (p *fakePaymentProviderAdapter) hasDeadlines() []bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	return append([]bool(nil), p.deadlines...)
}

func seedRideWithPayment(t *testing.T, srv *riderServicesFixture, riderID, driverID, methodID, status, payStatus string) *model.Ride {
	t.Helper()
	currency := "USD"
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
		FareCurrency:    &currency,
	}
	if driverID != "" {
		ride.DriverID = &driverID
	}
	if err := srv.RideRepo.CreateRide(ride); err != nil {
		t.Fatalf("seed ride: %v", err)
	}
	testutil.SeedRideBreakdown(srv.FareRepo, ride)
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

	update := srv.DoRequest("PUT", "/api/v1/rides/"+ride.ID+"/payment", token, map[string]any{
		"payment_method_id": pm2,
	})
	update.AssertStatus(t, http.StatusOK)
	update.AssertJSONHas(t, "ride.payment_method_id", pm2)
	update.AssertJSONHas(t, "ride.payment_status", "pending")

	// Foreign/malformed/missing ids.
	foreign := srv.DoRequest("PUT", "/api/v1/rides/"+ride.ID+"/payment", token, map[string]any{
		"payment_method_id": otherPM,
	})
	assertErrorCode(t, foreign, http.StatusNotFound, "NOT_FOUND")
	malformed := srv.DoRequest("PUT", "/api/v1/rides/"+ride.ID+"/payment", token, map[string]any{
		"payment_method_id": "nope",
	})
	assertErrorCode(t, malformed, http.StatusUnprocessableEntity, "VALIDATION_ERROR")
	missing := srv.DoRequest("PUT", "/api/v1/rides/"+ride.ID+"/payment", token, map[string]any{})
	assertErrorCode(t, missing, http.StatusUnprocessableEntity, "VALIDATION_ERROR")

	// Another rider's ride is indistinguishable from a missing one.
	otherRide := seedRideWithPayment(t, srv, otherID, "", otherPM, "pending", "pending")
	notOwner := srv.DoRequest("PUT", "/api/v1/rides/"+otherRide.ID+"/payment", token, map[string]any{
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
	locked := srv.DoRequest("PUT", "/api/v1/rides/"+ride.ID+"/payment", token, map[string]any{
		"payment_method_id": pm1,
	})
	assertErrorCode(t, locked, http.StatusConflict, "CONFLICT")

	// A failed payment reopens the method for recovery even after completion.
	if err := srv.RideRepo.UpdateRidePaymentStatus(ride.ID, model.PaymentStatusFailed, "card_declined", time.Now()); err != nil {
		t.Fatalf("mark failed: %v", err)
	}
	recover := srv.DoRequest("PUT", "/api/v1/rides/"+ride.ID+"/payment", token, map[string]any{
		"payment_method_id": pm1,
	})
	recover.AssertStatus(t, http.StatusOK)
	recover.AssertJSONHas(t, "ride.payment_method_id", pm1)
	recover.AssertJSONHas(t, "ride.payment_status", "pending")
	recover.AssertJSONHas(t, "ride.payment_failure_reason", "")
	recover.AssertJSONHas(t, "ride.payment_failed_at", nil)
}

func TestRidePaymentUnlinkWithNullAndRemovedLegacyRoutes(t *testing.T) {
	srv := newRiderServicesFixture(t)
	token, riderID := srv.register(t, "pay.unlink@test.com", "+12000000114")
	pmID := createPaymentMethod(t, srv, token)
	ride := seedRideWithPayment(t, srv, riderID, "", pmID, "pending", "pending")

	unlinked := srv.DoRequest("PUT", "/api/v1/rides/"+ride.ID+"/payment", token, map[string]any{
		"payment_method_id": nil,
	})
	unlinked.AssertStatus(t, http.StatusOK)
	unlinked.AssertJSONHas(t, "ride.payment_method_id", nil)
	unlinked.AssertJSONHas(t, "ride.payment_status", "pending")

	// null is a valid unlink, but a missing field is still a 422.
	missing := srv.DoRequest("PUT", "/api/v1/rides/"+ride.ID+"/payment", token, map[string]any{})
	assertErrorCode(t, missing, http.StatusUnprocessableEntity, "VALIDATION_ERROR")

	// The legacy route names are gone (no alias).
	oldMethod := srv.DoRequest("PUT", "/api/v1/rides/"+ride.ID+"/payment-method", token, map[string]any{
		"payment_method_id": pmID,
	})
	oldMethod.AssertStatus(t, http.StatusNotFound)
	oldRetry := srv.DoRequest("POST", "/api/v1/rides/"+ride.ID+"/payment/retry", token, nil)
	oldRetry.AssertStatus(t, http.StatusNotFound)
}

func TestCompletionRecordsFailedPaymentAndRetryRecovers(t *testing.T) {
	proc := &fakePaymentProviderAdapter{err: &service.PaymentFailureError{Reason: "card_declined"}}
	srv := newRiderServicesFixtureWithOptions(t, router.WithPaymentProviderAdapter(proc))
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
	changed := srv.DoRequest("PUT", "/api/v1/rides/"+ride.ID+"/payment", riderToken, map[string]any{
		"payment_method_id": pm2,
	})
	changed.AssertStatus(t, http.StatusOK)
	changed.AssertJSONHas(t, "ride.payment_status", "pending")

	// Retry succeeds through the injected processor and records paid.
	proc.setErr(nil)
	retried := srv.DoRequest("POST", "/api/v1/rides/"+ride.ID+"/payment/attempts", riderToken, nil)
	retried.AssertStatus(t, http.StatusOK)
	retried.AssertJSONHas(t, "ride.payment_status", "paid")
	retried.AssertJSONHas(t, "ride.payment_paid_at")
	retried.AssertJSONHas(t, "ride.payment_failure_reason", "")
	retried.AssertJSONHas(t, "ride.payment_failed_at", nil)
	if proc.callCount() != 2 {
		t.Fatalf("charge calls after retry = %d, want 2", proc.callCount())
	}

	again := srv.DoRequest("POST", "/api/v1/rides/"+ride.ID+"/payment/attempts", riderToken, nil)
	assertErrorCode(t, again, http.StatusConflict, "CONFLICT")
}

func TestPaymentRetryUnavailableWithoutProcessor(t *testing.T) {
	srv := newRiderServicesFixture(t)
	riderToken, riderID := srv.register(t, "pay.noproc@test.com", "+12000000107")
	pmID := createPaymentMethod(t, srv, riderToken)
	ride := seedRideWithPayment(t, srv, riderID, "", pmID, "completed", model.PaymentStatusFailed)

	retry := srv.DoRequest("POST", "/api/v1/rides/"+ride.ID+"/payment/attempts", riderToken, nil)
	assertErrorCode(t, retry, http.StatusServiceUnavailable, "PAYMENT_UNAVAILABLE")
}

func TestPaymentChargeRequestCarriesStableKeyAndIntegerCents(t *testing.T) {
	proc := &fakePaymentProviderAdapter{result: service.PaymentProviderResult{ProviderReference: "ch_ok"}}
	srv := newRiderServicesFixtureWithOptions(t, router.WithPaymentProviderAdapter(proc))
	riderToken, riderID := srv.register(t, "pay.req@test.com", "+12000000108")
	driverToken, driverID := registerDriverOn(t, srv.TestServer, "pay.req.driver@test.com", "+12000000109")
	pmID := createPaymentMethod(t, srv, riderToken)
	ride := seedRideWithPayment(t, srv, riderID, driverID, pmID, "in_progress", "pending")

	completed := srv.DoRequest("PUT", "/api/v1/driver/rides/"+ride.ID+"/status", driverToken, map[string]string{
		"status": "completed",
	})
	completed.AssertStatus(t, http.StatusOK)
	completed.AssertJSONHas(t, "ride.payment_status", "paid")

	reqs := proc.requests()
	if len(reqs) != 1 {
		t.Fatalf("charge calls = %d, want 1", len(reqs))
	}
	req := reqs[0]
	if req.IdempotencyKey == "" || req.AttemptID == "" {
		t.Fatalf("charge request missing stable attempt/key: %+v", req)
	}
	if req.RideID != ride.ID || req.RiderID != riderID || req.PaymentMethodID != pmID {
		t.Fatalf("charge request identity = %+v", req)
	}
	if req.AmountCents != 1250 || req.Currency != "USD" {
		t.Fatalf("charge amount = %d %s, want 1250 USD (integer cents)", req.AmountCents, req.Currency)
	}
	if deadlines := proc.hasDeadlines(); len(deadlines) != 1 || !deadlines[0] {
		t.Fatalf("charge context deadline missing: %v", deadlines)
	}
	attempts, err := srv.attempts.FindAttemptsByRide(context.Background(), ride.ID)
	if err != nil {
		t.Fatalf("list attempts: %v", err)
	}
	if len(attempts) != 1 || attempts[0].ProviderChargeID != "ch_ok" || attempts[0].Status != model.PaymentAttemptStatusPaid {
		t.Fatalf("attempts = %+v", attempts)
	}
	if attempts[0].AmountCents != 1250 || attempts[0].Currency != "USD" {
		t.Fatalf("attempt money = %d %s, want 1250 USD", attempts[0].AmountCents, attempts[0].Currency)
	}
}

func TestPaymentMethodUpdateAndRetryRejectActiveAttempt(t *testing.T) {
	proc := &fakePaymentProviderAdapter{result: service.PaymentProviderResult{ProviderReference: "ch_ok"}}
	srv := newRiderServicesFixtureWithOptions(t, router.WithPaymentProviderAdapter(proc))
	riderToken, riderID := srv.register(t, "pay.active@test.com", "+12000000110")
	pm1 := createPaymentMethod(t, srv, riderToken)
	pm2 := createPaymentMethod(t, srv, riderToken)
	ride := seedRideWithPayment(t, srv, riderID, "", pm1, "completed", model.PaymentStatusFailed)

	// Claim an active attempt directly (as a concurrent retry/completion would).
	attempt, err := srv.attempts.ClaimAttempt(context.Background(), repository.ClaimAttemptRequest{
		RideID: ride.ID, RiderID: riderID, PaymentMethodID: &pm1, AmountCents: 1250, Currency: "USD",
	})
	if err != nil {
		t.Fatalf("seed active attempt: %v", err)
	}

	blockedUpdate := srv.DoRequest("PUT", "/api/v1/rides/"+ride.ID+"/payment", riderToken, map[string]any{
		"payment_method_id": pm2,
	})
	assertErrorCode(t, blockedUpdate, http.StatusConflict, "CONFLICT")

	blockedRetry := srv.DoRequest("POST", "/api/v1/rides/"+ride.ID+"/payment/attempts", riderToken, nil)
	assertErrorCode(t, blockedRetry, http.StatusConflict, "CONFLICT")
	if proc.callCount() != 0 {
		t.Fatalf("blocked retry invoked provider %d times, want 0", proc.callCount())
	}

	// Finalize the attempt terminal; both operations become possible again.
	if _, err := srv.attempts.FinalizeAttempt(context.Background(), repository.FinalizeAttemptRequest{
		AttemptID: attempt.ID, Status: model.PaymentAttemptStatusFailed, FailureCode: "card_declined",
	}); err != nil {
		t.Fatalf("finalize active attempt: %v", err)
	}
	update := srv.DoRequest("PUT", "/api/v1/rides/"+ride.ID+"/payment", riderToken, map[string]any{
		"payment_method_id": pm2,
	})
	update.AssertStatus(t, http.StatusOK)
	update.AssertJSONHas(t, "ride.payment_method_id", pm2)
}

func TestPaymentFinalizePersistenceFailureAnswers500(t *testing.T) {
	proc := &fakePaymentProviderAdapter{result: service.PaymentProviderResult{ProviderReference: "ch_ok"}}
	srv := newRiderServicesFixtureWithOptions(t, router.WithPaymentProviderAdapter(proc))
	riderToken, riderID := srv.register(t, "pay.finalizefail@test.com", "+12000000111")
	driverToken, driverID := registerDriverOn(t, srv.TestServer, "pay.finalizefail.driver@test.com", "+12000000112")
	pmID := createPaymentMethod(t, srv, riderToken)
	ride := seedRideWithPayment(t, srv, riderID, driverID, pmID, "in_progress", "pending")

	srv.attempts.SetFailNextFinalize(errors.New("pq: connection refused"))
	completed := srv.DoRequest("PUT", "/api/v1/driver/rides/"+ride.ID+"/status", driverToken, map[string]string{
		"status": "completed",
	})
	assertErrorCode(t, completed, http.StatusInternalServerError, "INTERNAL")

	reloaded, err := srv.RideRepo.FindByID(ride.ID)
	if err != nil {
		t.Fatalf("reload ride: %v", err)
	}
	if reloaded.Status != "completed" {
		t.Fatalf("ride status = %q, want completed (completion is final)", reloaded.Status)
	}
	if reloaded.PaymentStatus != model.PaymentStatusPending {
		t.Fatalf("ride payment_status = %q, want pending after failed outcome write", reloaded.PaymentStatus)
	}
}

func TestMockRideRepoUpdateRidePaymentStatusConsumesFailNext(t *testing.T) {
	srv := newRiderServicesFixture(t)
	riderToken, riderID := srv.register(t, "pay.mockfail@test.com", "+12000000113")
	pmID := createPaymentMethod(t, srv, riderToken)
	ride := seedRideWithPayment(t, srv, riderID, "", pmID, "completed", model.PaymentStatusPending)

	srv.RideRepo.SetFailNext(errors.New("pq: connection refused"))
	if err := srv.RideRepo.UpdateRidePaymentStatus(ride.ID, model.PaymentStatusPaid, "", time.Now()); err == nil {
		t.Fatal("UpdateRidePaymentStatus must consume SetFailNext and return the error")
	}
	if err := srv.RideRepo.UpdateRidePaymentStatus(ride.ID, model.PaymentStatusPaid, "", time.Now()); err != nil {
		t.Fatalf("second UpdateRidePaymentStatus: %v", err)
	}
}
