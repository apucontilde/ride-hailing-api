package tests

import (
	"net/http"
	"strings"
	"testing"

	"ride-hailing-api/internal/model"
)

// TestAuthzRideMutationAndDriverProjectionMatrix covers the remaining ride
// write paths with two riders, two drivers (assigned/unassigned), and asserts
// hidden-404 for foreign/unowned objects while assigned drivers get read-only
// driver-safe projections with no payment-method id.
func TestAuthzRideMutationAndDriverProjectionMatrix(t *testing.T) {
	srv := newRiderServicesFixture(t)
	ownerToken, ownerID := srv.register(t, "obin.owner@test.com", "+12000005001")
	otherToken, _ := srv.register(t, "obin.other@test.com", "+12000005002")
	driverAToken, driverAID := registerDriverOn(t, srv.TestServer, "obin.driverA@test.com", "+12000005003")
	driverBToken, _ := registerDriverOn(t, srv.TestServer, "obin.driverB@test.com", "+12000005004")
	pmID := createPaymentMethod(t, srv, ownerToken)

	t.Run("destination ownership and state", func(t *testing.T) {
		ride := seedRideWithPayment(t, srv, ownerID, driverAID, pmID, "accepted", model.PaymentStatusPending)
		dest := map[string]any{"lat": 40.79, "lng": -73.97}

		foreign := srv.DoRequest("PUT", "/api/v1/rides/"+ride.ID+"/destination", otherToken, dest)
		assertErrorCode(t, foreign, http.StatusNotFound, "NOT_FOUND")
		foreign.AssertJSONHas(t, "error.message", "ride not found")

		unassignedDriver := srv.DoRequest("PUT", "/api/v1/rides/"+ride.ID+"/destination", driverBToken, dest)
		assertErrorCode(t, unassignedDriver, http.StatusForbidden, "FORBIDDEN")

		owner := srv.DoRequest("PUT", "/api/v1/rides/"+ride.ID+"/destination", ownerToken, dest)
		owner.AssertStatus(t, http.StatusOK)
		owner.AssertJSONHas(t, "ride.id", ride.ID)

		missing := srv.DoRequest("PUT", "/api/v1/rides/00000000-0000-0000-0000-000000000000/destination", ownerToken, dest)
		assertErrorCode(t, missing, http.StatusNotFound, "NOT_FOUND")

		completed := seedRideWithPayment(t, srv, ownerID, driverAID, pmID, "completed", model.PaymentStatusPaid)
		locked := srv.DoRequest("PUT", "/api/v1/rides/"+completed.ID+"/destination", ownerToken, dest)
		assertErrorCode(t, locked, http.StatusConflict, "CONFLICT")
		locked.AssertJSONHas(t, "error.message", "ride destination can no longer be changed")
	})

	t.Run("cancel ownership, assigned driver, idempotent repeat", func(t *testing.T) {
		reason := map[string]string{"reason_code": "other"}
		ride := seedRideWithPayment(t, srv, ownerID, driverAID, pmID, "accepted", model.PaymentStatusPending)
		foreign := srv.DoRequest("POST", "/api/v1/rides/"+ride.ID+"/cancel", otherToken, reason)
		assertErrorCode(t, foreign, http.StatusNotFound, "NOT_FOUND")

		unassigned := srv.DoRequest("POST", "/api/v1/driver/rides/"+ride.ID+"/cancel", driverBToken, reason)
		assertErrorCode(t, unassigned, http.StatusNotFound, "NOT_FOUND")

		assigned := srv.DoRequest("POST", "/api/v1/driver/rides/"+ride.ID+"/cancel", driverAToken, reason)
		assigned.AssertStatus(t, http.StatusOK)
		assigned.AssertJSONHas(t, "ride.status", "cancelled")
		if strings.Contains(string(assigned.Body), pmID) {
			t.Fatalf("driver cancel response leaked payment method id: %s", assigned.Body)
		}

		repeat := seedRideWithPayment(t, srv, ownerID, driverAID, pmID, "accepted", model.PaymentStatusPending)
		srv.DoRequest("POST", "/api/v1/rides/"+repeat.ID+"/cancel", ownerToken, reason).AssertStatus(t, http.StatusOK)
		again := srv.DoRequest("POST", "/api/v1/rides/"+repeat.ID+"/cancel", ownerToken, reason)
		again.AssertStatus(t, http.StatusOK)
		again.AssertJSONHas(t, "ride.status", "cancelled")

		missing := srv.DoRequest("POST", "/api/v1/rides/00000000-0000-0000-0000-000000000000/cancel", ownerToken, reason)
		assertErrorCode(t, missing, http.StatusNotFound, "NOT_FOUND")
	})

	t.Run("advance status assignment, state machine, driver projection", func(t *testing.T) {
		ride := seedRideWithPayment(t, srv, ownerID, driverAID, pmID, "accepted", model.PaymentStatusPending)

		unassigned := srv.DoRequest("PUT", "/api/v1/driver/rides/"+ride.ID+"/status", driverBToken,
			map[string]string{"status": "driver_arrived"})
		assertErrorCode(t, unassigned, http.StatusNotFound, "NOT_FOUND")
		unchanged, err := srv.RideRepo.FindByID(ride.ID)
		if err != nil {
			t.Fatalf("reload ride: %v", err)
		}
		if unchanged.Status != "accepted" {
			t.Fatalf("unassigned driver advanced ride to %q", unchanged.Status)
		}

		arrived := srv.DoRequest("PUT", "/api/v1/driver/rides/"+ride.ID+"/status", driverAToken,
			map[string]string{"status": "driver_arrived"})
		arrived.AssertStatus(t, http.StatusOK)
		arrived.AssertJSONHas(t, "ride.status", "driver_arrived")
		if strings.Contains(string(arrived.Body), pmID) {
			t.Fatalf("driver status response leaked payment method id: %s", arrived.Body)
		}

		badTransition := srv.DoRequest("PUT", "/api/v1/driver/rides/"+ride.ID+"/status", driverAToken,
			map[string]string{"status": "completed"})
		assertErrorCode(t, badTransition, http.StatusBadRequest, "BAD_REQUEST")
		badTransition.AssertJSONHas(t, "error.message", "invalid status transition")

		missing := srv.DoRequest("PUT", "/api/v1/driver/rides/00000000-0000-0000-0000-000000000000/status", driverAToken,
			map[string]string{"status": "driver_arrived"})
		assertErrorCode(t, missing, http.StatusNotFound, "NOT_FOUND")
	})

	t.Run("rating ownership and state", func(t *testing.T) {
		ride := seedRideWithPayment(t, srv, ownerID, driverAID, pmID, "completed", model.PaymentStatusPaid)

		foreignRider := srv.DoRequest("POST", "/api/v1/rides/"+ride.ID+"/rate", otherToken,
			map[string]any{"score": 5})
		assertErrorCode(t, foreignRider, http.StatusNotFound, "NOT_FOUND")

		unassignedDriver := srv.DoRequest("POST", "/api/v1/driver/rides/"+ride.ID+"/rate", driverBToken,
			map[string]any{"score": 5})
		assertErrorCode(t, unassignedDriver, http.StatusNotFound, "NOT_FOUND")

		ownerRate := srv.DoRequest("POST", "/api/v1/rides/"+ride.ID+"/rate", ownerToken,
			map[string]any{"score": 5, "comment": "great"})
		ownerRate.AssertStatus(t, http.StatusOK)

		assignedRate := srv.DoRequest("POST", "/api/v1/driver/rides/"+ride.ID+"/rate", driverAToken,
			map[string]any{"score": 4})
		assignedRate.AssertStatus(t, http.StatusOK)

		pending := seedRideWithPayment(t, srv, ownerID, driverAID, pmID, "in_progress", model.PaymentStatusPending)
		notCompleted := srv.DoRequest("POST", "/api/v1/rides/"+pending.ID+"/rate", ownerToken,
			map[string]any{"score": 5})
		assertErrorCode(t, notCompleted, http.StatusConflict, "CONFLICT")

		missing := srv.DoRequest("POST", "/api/v1/rides/00000000-0000-0000-0000-000000000000/rate", ownerToken,
			map[string]any{"score": 5})
		assertErrorCode(t, missing, http.StatusNotFound, "NOT_FOUND")

		adminToken := mintRoleToken(t, srv.Config.JWTSecret, "admin-rate-1", "admin")
		supportToken := mintRoleToken(t, srv.Config.JWTSecret, "support-rate-1", "support")
		adminRate := srv.DoRequest("POST", "/api/v1/rides/"+ride.ID+"/rate", adminToken,
			map[string]any{"score": 5})
		assertErrorCode(t, adminRate, http.StatusForbidden, "FORBIDDEN")
		supportRate := srv.DoRequest("POST", "/api/v1/rides/"+ride.ID+"/rate", supportToken,
			map[string]any{"score": 5})
		assertErrorCode(t, supportRate, http.StatusForbidden, "FORBIDDEN")
	})

	t.Run("accept and decline missing rides stay hidden", func(t *testing.T) {
		missingID := "44444444-4444-4444-4444-444444444444"
		accept := srv.DoRequest("POST", "/api/v1/driver/rides/"+missingID+"/accept", driverAToken, nil)
		assertErrorCode(t, accept, http.StatusNotFound, "NOT_FOUND")
		decline := srv.DoRequest("POST", "/api/v1/driver/rides/"+missingID+"/decline", driverAToken, nil)
		assertErrorCode(t, decline, http.StatusNotFound, "NOT_FOUND")
	})

	t.Run("payment mutations hidden for foreign rider", func(t *testing.T) {
		ride := seedRideWithPayment(t, srv, ownerID, driverAID, pmID, "completed", model.PaymentStatusFailed)

		foreignUpdate := srv.DoRequest("PUT", "/api/v1/rides/"+ride.ID+"/payment", otherToken,
			map[string]any{"payment_method_id": pmID})
		assertErrorCode(t, foreignUpdate, http.StatusNotFound, "NOT_FOUND")
		foreignUpdate.AssertJSONHas(t, "error.message", "ride not found")

		foreignRetry := srv.DoRequest("POST", "/api/v1/rides/"+ride.ID+"/payment/attempts", otherToken, nil)
		assertErrorCode(t, foreignRetry, http.StatusNotFound, "NOT_FOUND")

		missingUpdate := srv.DoRequest("PUT", "/api/v1/rides/00000000-0000-0000-0000-000000000000/payment", ownerToken,
			map[string]any{"payment_method_id": pmID})
		assertErrorCode(t, missingUpdate, http.StatusNotFound, "NOT_FOUND")
		missingRetry := srv.DoRequest("POST", "/api/v1/rides/00000000-0000-0000-0000-000000000000/payment/attempts", ownerToken, nil)
		assertErrorCode(t, missingRetry, http.StatusNotFound, "NOT_FOUND")

		// The owner reaches the payment seam (503 without a configured processor),
		// proving the foreign calls above were denied by policy before that seam.
		ownerRetry := srv.DoRequest("POST", "/api/v1/rides/"+ride.ID+"/payment/attempts", ownerToken, nil)
		assertErrorCode(t, ownerRetry, http.StatusServiceUnavailable, "PAYMENT_UNAVAILABLE")
	})

	t.Run("support and admin scoped reads, role-level mutation denials", func(t *testing.T) {
		ride := seedRideWithPayment(t, srv, ownerID, driverAID, pmID, "completed", model.PaymentStatusPaid)
		adminToken := mintRoleToken(t, srv.Config.JWTSecret, "admin-rider-read-1", "admin")
		supportToken := mintRoleToken(t, srv.Config.JWTSecret, "support-rider-read-1", "support")

		for _, tc := range []struct {
			name  string
			token string
		}{
			{"admin", adminToken},
			{"support", supportToken},
		} {
			t.Run(tc.name, func(t *testing.T) {
				detail := srv.DoRequest("GET", "/api/v1/rides/"+ride.ID, tc.token, nil)
				detail.AssertStatus(t, http.StatusOK)
				detail.AssertJSONHas(t, "ride.id", ride.ID)
				receipt := srv.DoRequest("GET", "/api/v1/rides/"+ride.ID+"/receipt", tc.token, nil)
				receipt.AssertStatus(t, http.StatusOK)
				receipt.AssertJSONHas(t, "receipt.breakdown.total_minor", float64(1250))
				receipt.AssertJSONMissing(t, "receipt.total")
				cancel := srv.DoRequest("POST", "/api/v1/rides/"+ride.ID+"/cancel", tc.token, map[string]string{"reason_code": "other"})
				assertErrorCode(t, cancel, http.StatusForbidden, "FORBIDDEN")
				riderSelf := srv.DoRequest("GET", "/api/v1/rider/me", tc.token, nil)
				assertErrorCode(t, riderSelf, http.StatusForbidden, "FORBIDDEN")
			})
		}
	})

	t.Run("driver rider info is assigned-driver only", func(t *testing.T) {
		ride := seedRideWithPayment(t, srv, ownerID, driverAID, pmID, "accepted", model.PaymentStatusPending)
		assigned := srv.DoRequest("GET", "/api/v1/driver/rides/"+ride.ID+"/rider", driverAToken, nil)
		assigned.AssertStatus(t, http.StatusOK)
		assigned.AssertJSONHas(t, "rider.name", "Rider")

		unassigned := srv.DoRequest("GET", "/api/v1/driver/rides/"+ride.ID+"/rider", driverBToken, nil)
		assertErrorCode(t, unassigned, http.StatusNotFound, "NOT_FOUND")

		missing := srv.DoRequest("GET", "/api/v1/driver/rides/00000000-0000-0000-0000-000000000000/rider", driverAToken, nil)
		assertErrorCode(t, missing, http.StatusNotFound, "NOT_FOUND")

		ownerBlocked := srv.DoRequest("GET", "/api/v1/driver/rides/"+ride.ID+"/rider", ownerToken, nil)
		assertErrorCode(t, ownerBlocked, http.StatusForbidden, "FORBIDDEN")
	})
}

// TestAuthzDriverLocationScoping proves an arbitrary authenticated caller can
// no longer track any driver: only the driver themselves, the rider on an
// active ride assigned to that driver, or a scoped admin/support actor can read
// the location.
func TestAuthzDriverLocationScoping(t *testing.T) {
	srv := newRiderServicesFixture(t)
	ownerToken, ownerID := srv.register(t, "loc.owner@test.com", "+12000005101")
	otherToken, _ := srv.register(t, "loc.other@test.com", "+12000005102")
	driverAToken, driverAID := registerDriverOn(t, srv.TestServer, "loc.driverA@test.com", "+12000005103")
	driverBToken, _ := registerDriverOn(t, srv.TestServer, "loc.driverB@test.com", "+12000005104")
	pmID := createPaymentMethod(t, srv, ownerToken)

	updated := srv.DoRequest("PUT", "/api/v1/geo/driver/location", driverAToken, map[string]float64{
		"lat": 40.71, "lng": -74.01, "heading": 0, "speed": 0,
	})
	updated.AssertStatus(t, http.StatusNoContent)

	// Before any active ride, a rider cannot read the driver location.
	before := srv.DoRequest("GET", "/api/v1/drivers/"+driverAID+"/location", ownerToken, nil)
	assertErrorCode(t, before, http.StatusNotFound, "NOT_FOUND")

	// Seed an active ride assigned to driverA for owner.
	_ = seedRideWithPayment(t, srv, ownerID, driverAID, pmID, "accepted", model.PaymentStatusPending)

	owner := srv.DoRequest("GET", "/api/v1/drivers/"+driverAID+"/location", ownerToken, nil)
	owner.AssertStatus(t, http.StatusOK)
	owner.AssertJSONHas(t, "driver_id", driverAID)

	otherRider := srv.DoRequest("GET", "/api/v1/drivers/"+driverAID+"/location", otherToken, nil)
	assertErrorCode(t, otherRider, http.StatusNotFound, "NOT_FOUND")

	foreignDriver := srv.DoRequest("GET", "/api/v1/drivers/"+driverAID+"/location", driverBToken, nil)
	assertErrorCode(t, foreignDriver, http.StatusNotFound, "NOT_FOUND")

	self := srv.DoRequest("GET", "/api/v1/drivers/"+driverAID+"/location", driverAToken, nil)
	self.AssertStatus(t, http.StatusOK)
	self.AssertJSONHas(t, "driver_id", driverAID)

	adminToken := mintRoleToken(t, srv.Config.JWTSecret, "admin-loc-1", "admin")
	supportToken := mintRoleToken(t, srv.Config.JWTSecret, "support-loc-1", "support")
	srv.DoRequest("GET", "/api/v1/drivers/"+driverAID+"/location", adminToken, nil).AssertStatus(t, http.StatusOK)
	srv.DoRequest("GET", "/api/v1/drivers/"+driverAID+"/location", supportToken, nil).AssertStatus(t, http.StatusOK)
}

// TestAuthzPaymentDomainAdminSupportMatrix covers explicit admin/support
// permissions and the complete cross-actor payment read matrix, including no
// provider/idempotency/method-id leaks in public projections.
func TestAuthzPaymentDomainAdminSupportMatrix(t *testing.T) {
	srv := newPaymentDomainFixture(t)
	ownerToken, ownerID := srv.register(t, "pdm.owner@test.com", "+12000005201")
	otherToken, _ := srv.register(t, "pdm.other@test.com", "+12000005202")
	assignedDriverToken, assignedDriverID := registerDriverOn(t, srv.TestServer, "pdm.driverA@test.com", "+12000005203")
	unassignedDriverToken, _ := registerDriverOn(t, srv.TestServer, "pdm.driverB@test.com", "+12000005204")

	pmID := createPaymentMethod(t, srv, ownerToken)
	ride := seedRideWithPayment(t, srv, ownerID, assignedDriverID, pmID, "completed", model.PaymentStatusPaid)
	payment := srv.domain.SeedPayment(model.Payment{
		RideID:            ride.ID,
		RiderID:           ownerID,
		DriverID:          &assignedDriverID,
		Kind:              model.PaymentKindRideFare,
		AmountCents:       1250,
		Currency:          "USD",
		Status:            model.PaymentDomainStatusPaid,
		PaymentMethodID:   &pmID,
		MethodType:        "card",
		MethodBrand:       "visa",
		MethodLast4:       "4242",
		FailureReason:     "card_declined",
		Provider:          "secret_provider_vendor",
		ProviderPaymentID: "ch_secret_provider_id",
	})
	srv.domain.SeedLedgerEntry(model.PaymentLedgerEntry{
		PaymentID: payment.ID, RideID: &ride.ID, EntryType: model.LedgerEntryCapture,
		AmountCents: 1250, Currency: "USD", ProviderReference: "ch_secret_provider_id",
		IdempotencyKey: "capture:secret_key", Actor: "admin-secret",
	})

	adminToken := mintRoleToken(t, srv.Config.JWTSecret, "admin-pd-1", "admin")
	supportToken := mintRoleToken(t, srv.Config.JWTSecret, "support-pd-1", "support")

	for _, path := range []string{"/api/v1/payments/" + payment.ID, "/api/v1/rides/" + ride.ID + "/payment"} {
		t.Run("read "+path, func(t *testing.T) {
			owner := srv.DoRequest("GET", path, ownerToken, nil)
			owner.AssertStatus(t, http.StatusOK)
			for _, secret := range []string{pmID, "secret_provider", "secret_key", "admin-secret"} {
				if strings.Contains(string(owner.Body), secret) {
					t.Fatalf("owner payment response leaked %q: %s", secret, owner.Body)
				}
			}

			foreign := srv.DoRequest("GET", path, otherToken, nil)
			assertErrorCode(t, foreign, http.StatusNotFound, "NOT_FOUND")

			assigned := srv.DoRequest("GET", path, assignedDriverToken, nil)
			assertErrorCode(t, assigned, http.StatusForbidden, "FORBIDDEN")
			if strings.Contains(string(assigned.Body), pmID) || strings.Contains(string(assigned.Body), "4242") {
				t.Fatalf("driver payment denial leaked metadata: %s", assigned.Body)
			}

			unassigned := srv.DoRequest("GET", path, unassignedDriverToken, nil)
			assertErrorCode(t, unassigned, http.StatusNotFound, "NOT_FOUND")

			support := srv.DoRequest("GET", path, supportToken, nil)
			support.AssertStatus(t, http.StatusOK)
			support.AssertJSONHas(t, "payment.id", payment.ID)

			admin := srv.DoRequest("GET", path, adminToken, nil)
			admin.AssertStatus(t, http.StatusOK)
			admin.AssertJSONHas(t, "payment.id", payment.ID)
		})
	}

	// Admin write routes: riders and read-only support get role-level 403.
	refundBody := map[string]any{"amount_cents": 100, "reason": "test", "idempotency_key": "rf_authz_1"}
	riderRefund := srv.DoRequest("POST", "/api/v1/admin/payments/"+payment.ID+"/refunds", ownerToken, refundBody)
	assertErrorCode(t, riderRefund, http.StatusForbidden, "FORBIDDEN")
	supportRefund := srv.DoRequest("POST", "/api/v1/admin/payments/"+payment.ID+"/refunds", supportToken, refundBody)
	assertErrorCode(t, supportRefund, http.StatusForbidden, "FORBIDDEN")
	supportRefund.AssertJSONHas(t, "error.message", "admin payment access required")

	supportReconcile := srv.DoRequest("POST", "/api/v1/admin/payments/reconciliation", supportToken, map[string]any{
		"provider": "stripe", "batch_id": "batch-authz",
		"lines": []map[string]any{{"line_id": "l1", "provider_charge_id": "ch_secret_provider_id", "amount_cents": 1250, "currency": "USD"}},
	})
	assertErrorCode(t, supportReconcile, http.StatusForbidden, "FORBIDDEN")

	// Ops report is readable by admin and read-only support.
	srv.DoRequest("GET", "/api/v1/admin/payments/ops-report", adminToken, nil).AssertStatus(t, http.StatusOK)
	srv.DoRequest("GET", "/api/v1/admin/payments/ops-report", supportToken, nil).AssertStatus(t, http.StatusOK)
	riderOps := srv.DoRequest("GET", "/api/v1/admin/payments/ops-report", ownerToken, nil)
	assertErrorCode(t, riderOps, http.StatusForbidden, "FORBIDDEN")
}
