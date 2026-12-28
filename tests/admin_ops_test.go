package tests

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"ride-hailing-api/internal/config"
	"ride-hailing-api/internal/features"
	"ride-hailing-api/internal/model"
	"ride-hailing-api/internal/repository"
	"ride-hailing-api/internal/router"
	"ride-hailing-api/tests/testutil"
)

type adminOpsFixture struct {
	*testutil.TestServer
	audit         *testutil.MockAuditRepo
	adminFeatures *testutil.MockAdminFeatureRepo
	flags         *features.Flags
	cancellations *testutil.MockCancellationRepo
	promotions    *testutil.MockPromotionRepo
	domain        *testutil.MockPaymentDomainRepo
}

func newAdminOpsFixture(t *testing.T, extra ...router.Option) *adminOpsFixture {
	t.Helper()
	cfg := config.Load()
	cfg.RateLimitRegister = 9999
	cfg.RateLimitLogin = 9999
	cfg.RateLimitGeneral = 99999
	cfg.RateLimitRide = 99999

	userRepo := testutil.NewMockUserRepo()
	rideRepo := testutil.NewMockRideRepo()
	geoRepo := testutil.NewMockGeoRepo()
	navRepo := testutil.NewMockNavigationRepo()
	placesRepo := testutil.NewMockPlacesRepo()
	deviceRepo := testutil.NewMockDeviceTokenRepo()
	feedbackRepo := testutil.NewMockFeedbackRepo()
	earningsRepo := testutil.NewMockEarningsRepo()
	payments := testutil.NewMockPaymentMethodRepo()
	attempts := testutil.NewMockPaymentAttemptRepo(rideRepo)
	domain := testutil.NewMockPaymentDomainRepo()
	rideRepo.SetPaymentMethodRepository(payments)
	rideRepo.SetActiveAttemptChecker(attempts.HasActiveAttempt)
	payments.SetInUseChecker(func(id string) bool {
		return rideRepo.PaymentMethodInUse(id) || attempts.HasActiveAttemptForMethod(id)
	})
	preferences := testutil.NewMockPreferencesRepo()
	tips := testutil.NewMockTipRepo(rideRepo, payments)
	promotionRepo := testutil.NewMockPromotionRepo()
	fareRepo := testutil.NewMockFareRepo()
	cancellationRepo := testutil.NewMockCancellationRepo(rideRepo)
	auditRepo := testutil.NewMockAuditRepo()
	adminFeatures := testutil.NewMockAdminFeatureRepo()
	flags := features.NewInMemoryFlags(cfg.Features, nil)

	opts := []router.Option{
		router.WithDeviceTokenRepository(deviceRepo),
		router.WithFeedbackRepository(feedbackRepo),
		router.WithFareRepository(fareRepo),
		router.WithEarningsRepository(earningsRepo),
		router.WithPaymentMethodRepository(payments),
		router.WithPaymentAttemptRepository(attempts),
		router.WithPaymentDomainRepository(domain),
		router.WithPreferencesRepository(preferences),
		router.WithTipRepository(tips),
		router.WithPromotionRepository(promotionRepo),
		router.WithCancellationRepository(cancellationRepo),
		router.WithAuditRepository(auditRepo),
		router.WithFeatureFlags(flags),
		router.WithAdminFeatureRepository(adminFeatures),
	}
	opts = append(opts, extra...)
	r := router.SetupWithRepos(cfg, userRepo, rideRepo, geoRepo, navRepo, placesRepo, nil, opts...)
	srv := &testutil.TestServer{
		Server:       httptest.NewServer(r),
		Config:       cfg,
		AuthTokens:   map[string]string{},
		UserRepo:     userRepo,
		RideRepo:     rideRepo,
		GeoRepo:      geoRepo,
		PlacesRepo:   placesRepo,
		DeviceRepo:   deviceRepo,
		FeedbackRepo: feedbackRepo,
		EarningsRepo: earningsRepo,
	}
	t.Cleanup(srv.Close)
	return &adminOpsFixture{
		TestServer:    srv,
		audit:         auditRepo,
		adminFeatures: adminFeatures,
		flags:         flags,
		cancellations: cancellationRepo,
		promotions:    promotionRepo,
		domain:        domain,
	}
}

func (f *adminOpsFixture) register(t *testing.T, email, phone string) (token, id string) {
	t.Helper()
	f.PostJSON("/api/v1/auth/register", map[string]string{
		"email": email, "phone": phone, "password": "SecurePass1",
	}).AssertStatus(t, http.StatusCreated)
	resp := f.PostJSON("/api/v1/auth/login", map[string]string{
		"email": email, "password": "SecurePass1",
	})
	resp.AssertStatus(t, http.StatusOK)
	var out struct {
		AccessToken string `json:"access_token"`
		User        struct {
			ID string `json:"id"`
		} `json:"user"`
	}
	testutil.ParseJSON(t, resp.Body, &out)
	return out.AccessToken, out.User.ID
}

func seedAdminRide(t *testing.T, srv *testutil.TestServer, riderID, status string) *model.Ride {
	t.Helper()
	ride := &model.Ride{
		RiderID: riderID, PickupLat: 9.9333, PickupLng: -84.0833,
		DropoffLat: 9.94, DropoffLng: -84.09, VehicleType: "sedan",
		PickupAddress: "A", DropoffAddress: "B", TotalFare: 12.5,
	}
	if err := srv.RideRepo.CreateRide(ride); err != nil {
		t.Fatalf("create ride: %v", err)
	}
	if status != "" && status != "pending" {
		if err := srv.RideRepo.UpdateRideStatus(ride.ID, status, nil); err != nil {
			t.Fatalf("set ride status: %v", err)
		}
	}
	return ride
}

func auditHas(entries []model.AuditLog, action, outcome string) bool {
	for _, e := range entries {
		if e.Action == action && e.Outcome == outcome {
			return true
		}
	}
	return false
}

func TestAdminOpsScopeMatrixAndAudit(t *testing.T) {
	srv := newAdminOpsFixture(t)
	riderToken, riderID := srv.register(t, "admin.scope@test.com", "+12000009001")
	driverToken := mintRoleToken(t, srv.Config.JWTSecret, "driver-scope-1", "driver")
	supportToken := mintRoleToken(t, srv.Config.JWTSecret, "support-scope-1", "support")
	adminToken := mintRoleToken(t, srv.Config.JWTSecret, "admin-scope-1", "admin")
	ride := seedAdminRide(t, srv.TestServer, riderID, "pending")

	// Unauthenticated -> 401.
	assertErrorCode(t, srv.DoRequest("GET", "/api/v1/admin/rides", "", nil), http.StatusUnauthorized, "UNAUTHORIZED")
	// Rider and driver tokens have no admin capability -> 403.
	for _, tc := range []struct{ role, token string }{
		{"rider", riderToken}, {"driver", driverToken},
	} {
		assertErrorCode(t, srv.DoRequest("GET", "/api/v1/admin/rides", tc.token, nil), http.StatusForbidden, "FORBIDDEN")
		assertErrorCode(t, srv.DoRequest("GET", "/api/v1/admin/users", tc.token, nil), http.StatusForbidden, "FORBIDDEN")
		assertErrorCode(t, srv.DoRequest("GET", "/api/v1/admin/features", tc.token, nil), http.StatusForbidden, "FORBIDDEN")
		assertErrorCode(t, srv.DoRequest("GET", "/api/v1/admin/promotions", tc.token, nil), http.StatusForbidden, "FORBIDDEN")
		assertErrorCode(t, srv.DoRequest("GET", "/api/v1/admin/cancellation-reasons", tc.token, nil), http.StatusForbidden, "FORBIDDEN")
		assertErrorCode(t, srv.DoRequest("GET", "/api/v1/admin/payments", tc.token, nil), http.StatusForbidden, "FORBIDDEN")
		assertErrorCode(t, srv.DoRequest("GET", "/api/v1/admin/audit-logs", tc.token, nil), http.StatusForbidden, "FORBIDDEN")
		assertErrorCode(t, srv.DoRequest("POST", "/api/v1/admin/rides/"+ride.ID+"/cancel", tc.token,
			map[string]any{"reason": "rider trying admin", "idempotency_key": "k1"}), http.StatusForbidden, "FORBIDDEN")
	}

	// Support is read-only: every read surface returns 200.
	for _, path := range []string{
		"/api/v1/admin/rides",
		"/api/v1/admin/users",
		"/api/v1/admin/features",
		"/api/v1/admin/promotions",
		"/api/v1/admin/cancellation-reasons",
		"/api/v1/admin/cancellation-fee-policies?region_id=cr-sj",
		"/api/v1/admin/payments",
		"/api/v1/admin/payment-webhooks",
		"/api/v1/admin/payment-reconciliations",
		"/api/v1/admin/audit-logs",
	} {
		resp := srv.DoRequest("GET", path, supportToken, nil)
		if resp.StatusCode != http.StatusOK {
			t.Errorf("support GET %s = %d body=%s, want 200", path, resp.StatusCode, resp.Body)
		}
	}
	// Support mutations are forbidden.
	for _, tc := range []struct {
		method, path string
		body         any
	}{
		{"POST", "/api/v1/admin/rides/" + ride.ID + "/cancel", map[string]any{"reason": "x", "idempotency_key": "k2"}},
		{"PATCH", "/api/v1/admin/users/" + riderID + "/status", map[string]any{"status": "suspended", "reason": "x", "idempotency_key": "k3"}},
		{"PUT", "/api/v1/admin/features/tips/regions/cr-sj", map[string]any{"enabled": true, "reason": "x", "idempotency_key": "k4"}},
		{"DELETE", "/api/v1/admin/features/tips/regions/cr-sj?reason=x", nil},
		{"POST", "/api/v1/admin/promotions", map[string]any{"reason": "x", "idempotency_key": "k5"}},
		{"POST", "/api/v1/admin/cancellation-reasons", map[string]any{"reason": "x", "idempotency_key": "k6"}},
		{"POST", "/api/v1/admin/cancellation-fee-policies", map[string]any{"reason": "x", "idempotency_key": "k7"}},
	} {
		resp := srv.DoRequest(tc.method, tc.path, supportToken, tc.body)
		if resp.StatusCode != http.StatusForbidden {
			t.Errorf("support %s %s = %d body=%s, want 403", tc.method, tc.path, resp.StatusCode, resp.Body)
		}
	}

	// Admin can read and unknown admin object ids are hidden 404.
	if resp := srv.DoRequest("GET", "/api/v1/admin/rides", adminToken, nil); resp.StatusCode != http.StatusOK {
		t.Fatalf("admin rides = %d body=%s", resp.StatusCode, resp.Body)
	}
	unknown := "11111111-1111-1111-1111-111111111111"
	assertErrorCode(t, srv.DoRequest("GET", "/api/v1/admin/rides/"+unknown, adminToken, nil), http.StatusNotFound, "NOT_FOUND")
	assertErrorCode(t, srv.DoRequest("GET", "/api/v1/admin/users/"+unknown, adminToken, nil), http.StatusNotFound, "NOT_FOUND")
	assertErrorCode(t, srv.DoRequest("GET", "/api/v1/admin/promotions/"+unknown, adminToken, nil), http.StatusNotFound, "NOT_FOUND")
	assertErrorCode(t, srv.DoRequest("GET", "/api/v1/admin/payments/"+unknown, adminToken, nil), http.StatusNotFound, "NOT_FOUND")

	entries := srv.audit.Entries()
	if !auditHas(entries, "ride.admin.list", model.AuditOutcomeDenied) {
		t.Fatalf("missing denied ride.admin.list audit row")
	}
	if !auditHas(entries, "ride.admin.list", model.AuditOutcomeSuccess) {
		t.Fatalf("missing success ride.admin.list audit row")
	}
}

func TestAdminRideListPaginationDetailInterventions(t *testing.T) {
	srv := newAdminOpsFixture(t)
	riderToken, riderID := srv.register(t, "admin.rides@test.com", "+12000009002")
	supportToken := mintRoleToken(t, srv.Config.JWTSecret, "support-rides-1", "support")
	adminToken := mintRoleToken(t, srv.Config.JWTSecret, "admin-rides-1", "admin")

	ride1 := seedAdminRide(t, srv.TestServer, riderID, "pending")
	ride2 := seedAdminRide(t, srv.TestServer, riderID, "pending")

	// Cursor pagination: limit=1 returns one row + next_cursor; next page has
	// the other row and no overlap.
	page1 := srv.DoRequest("GET", "/api/v1/admin/rides?limit=1", supportToken, nil)
	page1.AssertStatus(t, http.StatusOK)
	var first struct {
		Rides []struct {
			ID     string `json:"id"`
			Status string `json:"status"`
		} `json:"rides"`
		NextCursor string `json:"next_cursor"`
	}
	testutil.ParseJSON(t, page1.Body, &first)
	if len(first.Rides) != 1 || first.NextCursor == "" {
		t.Fatalf("page1 = %+v, want 1 ride + next_cursor", first)
	}
	page2 := srv.DoRequest("GET", "/api/v1/admin/rides?limit=1&cursor="+first.NextCursor, supportToken, nil)
	page2.AssertStatus(t, http.StatusOK)
	var secondPage struct {
		Rides []struct {
			ID     string `json:"id"`
			Status string `json:"status"`
		} `json:"rides"`
		NextCursor string `json:"next_cursor"`
	}
	testutil.ParseJSON(t, page2.Body, &secondPage)
	if len(secondPage.Rides) != 1 || secondPage.NextCursor != "" || secondPage.Rides[0].ID == "" {
		t.Fatalf("page2 = %+v, want final page with one ride", secondPage)
	}

	assertErrorCode(t, srv.DoRequest("GET", "/api/v1/admin/rides?status=bogus", supportToken, nil),
		http.StatusUnprocessableEntity, "VALIDATION_ERROR")
	assertErrorCode(t, srv.DoRequest("GET", "/api/v1/admin/rides?cursor=not-a-cursor", supportToken, nil),
		http.StatusUnprocessableEntity, "VALIDATION_ERROR")
	assertErrorCode(t, srv.DoRequest("GET", "/api/v1/admin/rides?rider_id=nope", supportToken, nil),
		http.StatusUnprocessableEntity, "VALIDATION_ERROR")
	assertErrorCode(t, srv.DoRequest("GET", "/api/v1/admin/rides?limit=abc", supportToken, nil),
		http.StatusUnprocessableEntity, "VALIDATION_ERROR")

	// Detail returns safe summaries and never leaks account PII.
	detail := srv.DoRequest("GET", "/api/v1/admin/rides/"+ride1.ID, supportToken, nil)
	detail.AssertStatus(t, http.StatusOK)
	detail.AssertJSONHas(t, "ride.id", ride1.ID)
	detail.AssertJSONHas(t, "rider.user_id", riderID)
	if strings.Contains(string(detail.Body), "admin.rides@test.com") ||
		strings.Contains(string(detail.Body), "+12000009002") {
		t.Fatalf("admin ride detail leaked account PII: %s", detail.Body)
	}

	// High-risk cancel requires reason + idempotency key; body idempotency_key
	// is accepted in addition to the header.
	base := "/api/v1/admin/rides/" + ride1.ID + "/cancel"
	bodyKey := doRawRequest(t, srv.TestServer, "POST", base, adminToken,
		`{"reason":"ops","idempotency_key":"body-key-1"}`, nil)
	bodyKey.AssertStatus(t, http.StatusOK)
	bodyKey.AssertJSONHas(t, "ride.status", "cancelled")
	// A second ride verifies the missing-key/missing-reason validation branches
	// (raw requests because testutil.DoRequest auto-adds an Idempotency-Key).
	base2 := "/api/v1/admin/rides/" + ride2.ID + "/cancel"
	assertErrorCode(t, doRawRequest(t, srv.TestServer, "POST", base2, adminToken,
		`{"idempotency_key":"missing-reason"}`, nil), http.StatusUnprocessableEntity, "VALIDATION_ERROR")
	assertErrorCode(t, doRawRequest(t, srv.TestServer, "POST", base2, adminToken,
		`{"reason":"missing key"}`, nil), http.StatusUnprocessableEntity, "VALIDATION_ERROR")

	// Admin cancel happy path + audited; repeat is naturally idempotent.
	cancelled := srv.DoRequest("POST", base2, adminToken,
		map[string]any{"reason": "ops cancel", "idempotency_key": "cancel-ride-2"})
	cancelled.AssertStatus(t, http.StatusOK)
	cancelled.AssertJSONHas(t, "ride.status", "cancelled")
	repeat := srv.DoRequest("POST", base2, adminToken,
		map[string]any{"reason": "ops cancel repeat", "idempotency_key": "cancel-ride-2b"})
	repeat.AssertStatus(t, http.StatusOK)
	repeat.AssertJSONHas(t, "ride.status", "cancelled")

	// Status intervention on a fresh ride (valid CAS transition) and rejection
	// of invalid/cancel targets.
	ride3 := seedAdminRide(t, srv.TestServer, riderID, "pending")
	statusPath := "/api/v1/admin/rides/" + ride3.ID + "/status"
	assertErrorCode(t, srv.DoRequest("POST", statusPath, adminToken,
		map[string]any{"status": "cancelled", "reason": "x", "idempotency_key": "st-0"}),
		http.StatusUnprocessableEntity, "VALIDATION_ERROR")
	assertErrorCode(t, srv.DoRequest("POST", statusPath, adminToken,
		map[string]any{"status": "completed", "reason": "x", "idempotency_key": "st-1"}),
		http.StatusConflict, "CONFLICT")
	advanced := srv.DoRequest("POST", statusPath, adminToken,
		map[string]any{"status": "accepted", "reason": "ops advance", "idempotency_key": "st-2"})
	advanced.AssertStatus(t, http.StatusOK)
	advanced.AssertJSONHas(t, "ride.status", "accepted")

	entries := srv.audit.Entries()
	for _, action := range []string{"ride.admin.read", "ride.admin.cancel", "ride.admin.status.update"} {
		if !auditHas(entries, action, model.AuditOutcomeSuccess) {
			t.Errorf("missing success audit for %s", action)
		}
	}
	if !auditHas(entries, "ride.admin.cancel", model.AuditOutcomeFailure) {
		t.Errorf("missing failure audit for invalid admin cancel")
	}
	if riderResp := srv.DoRequest("POST", statusPath, riderToken,
		map[string]any{"status": "accepted", "reason": "x", "idempotency_key": "st-rider"}); riderResp.StatusCode != http.StatusForbidden {
		t.Errorf("rider admin status = %d, want 403", riderResp.StatusCode)
	}
}

func TestAdminUsersMaskedProjectionStatusVerificationAndFeatures(t *testing.T) {
	srv := newAdminOpsFixture(t)
	email := "admin.users@test.com"
	phone := "+12000009003"
	_, riderID := srv.register(t, email, phone)
	riderToken := mintRoleToken(t, srv.Config.JWTSecret, riderID, "rider")
	supportToken := mintRoleToken(t, srv.Config.JWTSecret, "support-users-1", "support")
	adminToken := mintRoleToken(t, srv.Config.JWTSecret, "admin-users-1", "admin")
	assertErrorCode(t, srv.DoRequest("GET", "/api/v1/admin/users", riderToken, nil), http.StatusForbidden, "FORBIDDEN")

	list := srv.DoRequest("GET", "/api/v1/admin/users?email="+email, supportToken, nil)
	list.AssertStatus(t, http.StatusOK)
	list.AssertJSONHas(t, "users.0.email_masked", "a***@test.com")
	if strings.Contains(string(list.Body), email) || strings.Contains(string(list.Body), phone) ||
		strings.Contains(string(list.Body), "password") {
		t.Fatalf("admin user projection leaked raw PII/secret: %s", list.Body)
	}
	detail := srv.DoRequest("GET", "/api/v1/admin/users/"+riderID, supportToken, nil)
	detail.AssertStatus(t, http.StatusOK)
	detail.AssertJSONHas(t, "user.id", riderID)
	if strings.Contains(string(detail.Body), email) || strings.Contains(string(detail.Body), phone) {
		t.Fatalf("admin user detail leaked raw PII: %s", detail.Body)
	}

	statusPath := "/api/v1/admin/users/" + riderID + "/status"
	assertErrorCode(t, srv.DoRequest("PATCH", statusPath, supportToken,
		map[string]any{"status": "suspended", "reason": "x", "idempotency_key": "us-0"}), http.StatusForbidden, "FORBIDDEN")
	assertErrorCode(t, srv.DoRequest("PATCH", statusPath, adminToken,
		map[string]any{"status": "suspended", "idempotency_key": "us-1"}), http.StatusUnprocessableEntity, "VALIDATION_ERROR")
	assertErrorCode(t, srv.DoRequest("PATCH", statusPath, adminToken,
		map[string]any{"status": "bogus", "reason": "x", "idempotency_key": "us-2"}), http.StatusUnprocessableEntity, "VALIDATION_ERROR")
	updated := srv.DoRequest("PATCH", statusPath, adminToken,
		map[string]any{"status": "suspended", "reason": "fraud review", "expected_version": 1, "idempotency_key": "us-3"})
	updated.AssertStatus(t, http.StatusOK)
	updated.AssertJSONHas(t, "user.status", "suspended")
	stale := srv.DoRequest("PATCH", statusPath, adminToken,
		map[string]any{"status": "active", "reason": "stale", "expected_version": 1, "idempotency_key": "us-4"})
	assertErrorCode(t, stale, http.StatusConflict, "CONFLICT")

	verifyPath := "/api/v1/admin/users/" + riderID + "/verification"
	assertErrorCode(t, srv.DoRequest("PATCH", verifyPath, adminToken,
		map[string]any{"reason": "missing flags", "idempotency_key": "uv-1"}), http.StatusUnprocessableEntity, "VALIDATION_ERROR")
	verified := srv.DoRequest("PATCH", verifyPath, adminToken,
		map[string]any{"email_verified": true, "reason": "manual check", "idempotency_key": "uv-2"})
	verified.AssertStatus(t, http.StatusOK)
	verified.AssertJSONHas(t, "user.email_verified", true)

	// Feature flag inspect + override + resolver invalidation.
	assertErrorCode(t, srv.DoRequest("PUT", "/api/v1/admin/features/tips/regions/cr-sj", adminToken,
		map[string]any{"enabled": true, "idempotency_key": "ff-1"}), http.StatusUnprocessableEntity, "VALIDATION_ERROR")
	assertErrorCode(t, srv.DoRequest("PUT", "/api/v1/admin/features/unknown/regions/cr-sj", adminToken,
		map[string]any{"enabled": true, "reason": "x", "idempotency_key": "ff-2"}), http.StatusUnprocessableEntity, "VALIDATION_ERROR")
	set := doRawRequest(t, srv.TestServer, "PUT", "/api/v1/admin/features/tips/regions/cr-sj", adminToken,
		`{"enabled":true,"reason":"enable tips pilot"}`, map[string]string{"Idempotency-Key": "ff-3"})
	set.AssertStatus(t, http.StatusOK)
	set.AssertJSONHas(t, "effective", true)
	featuresResp := srv.DoRequest("GET", "/api/v1/admin/features", supportToken, nil)
	featuresResp.AssertStatus(t, http.StatusOK)
	featuresResp.AssertJSONHas(t, "features.tips.regions.cr-sj", true)
	version := srv.DoRequest("GET", "/api/v1/version?region_id=cr-sj", "", nil)
	version.AssertStatus(t, http.StatusOK)
	version.AssertJSONHas(t, "features.tips.region_enabled", true)

	del := doRawRequest(t, srv.TestServer, "DELETE",
		"/api/v1/admin/features/tips/regions/cr-sj?reason=end+pilot", adminToken, "", map[string]string{"Idempotency-Key": "ff-4"})
	del.AssertStatus(t, http.StatusOK)
	del.AssertJSONHas(t, "effective", false)
	version2 := srv.DoRequest("GET", "/api/v1/version?region_id=cr-sj", "", nil)
	version2.AssertStatus(t, http.StatusOK)
	version2.AssertJSONHas(t, "features.tips.region_enabled", false)

	entries := srv.audit.Entries()
	for _, action := range []string{
		"user.admin.list", "user.admin.read", "user.admin.status.update",
		"user.admin.verification.update", "feature.admin.list",
		"feature.override.set", "feature.override.clear",
	} {
		if !auditHas(entries, action, model.AuditOutcomeSuccess) {
			t.Errorf("missing audit success for %s", action)
		}
	}
}

func TestAdminPromotionsCancellationCatalogPaymentsAndAuditExport(t *testing.T) {
	srv := newAdminOpsFixture(t)
	riderToken, riderID := srv.register(t, "admin.catalog@test.com", "+12000009004")
	supportToken := mintRoleToken(t, srv.Config.JWTSecret, "support-catalog-1", "support")
	adminToken := mintRoleToken(t, srv.Config.JWTSecret, "admin-catalog-1", "admin")

	// Payments list/detail/webhook/reconciliation inspection: admin-only
	// capability not reachable through a rider's own token; provider refs are
	// never exposed.
	payment := srv.domain.SeedPayment(model.Payment{
		RideID: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", RiderID: riderID,
		Kind: model.PaymentKindRideFare, AmountCents: 1250, Currency: "USD",
		Status:   model.PaymentDomainStatusPaid,
		Provider: "secret_provider_vendor", ProviderPaymentID: "ch_secret_provider_id",
	})
	srv.domain.SeedLedgerEntry(model.PaymentLedgerEntry{
		PaymentID: payment.ID, RideID: &payment.RideID, EntryType: model.LedgerEntryCapture,
		AmountCents: 1250, Currency: "USD", ProviderReference: "ch_secret_provider_id",
		IdempotencyKey: "capture:secret_key", Actor: "system:attempt",
	})
	listPayments := srv.DoRequest("GET", "/api/v1/admin/payments?status=paid", supportToken, nil)
	listPayments.AssertStatus(t, http.StatusOK)
	listPayments.AssertJSONHas(t, "payments.0.id", payment.ID)
	if strings.Contains(string(listPayments.Body), "secret_provider") || strings.Contains(string(listPayments.Body), "secret_key") {
		t.Fatalf("admin payment list leaked provider internals: %s", listPayments.Body)
	}
	assertErrorCode(t, srv.DoRequest("GET", "/api/v1/admin/payments/"+payment.ID, riderToken, nil),
		http.StatusForbidden, "FORBIDDEN")
	detailPayment := srv.DoRequest("GET", "/api/v1/admin/payments/"+payment.ID, supportToken, nil)
	detailPayment.AssertStatus(t, http.StatusOK)
	detailPayment.AssertJSONHas(t, "payment.id", payment.ID)
	if strings.Contains(string(detailPayment.Body), "secret_provider") || strings.Contains(string(detailPayment.Body), "secret_key") {
		t.Fatalf("admin payment detail leaked provider internals: %s", detailPayment.Body)
	}
	if _, err := srv.domain.ProcessWebhookEvent(context.Background(), repository.ProcessWebhookEventRequest{
		Provider: "stripe", ProviderEventID: "evt_admin_1", EventType: "payment.succeeded",
		PaymentID: payment.ID, ProviderChargeID: "ch_secret_provider_id",
		AmountCents: 1250, Currency: "USD", Now: time.Now().UTC(),
	}); err != nil {
		t.Fatalf("seed webhook event: %v", err)
	}
	hooks := srv.DoRequest("GET", "/api/v1/admin/payment-webhooks?provider=stripe", supportToken, nil)
	hooks.AssertStatus(t, http.StatusOK)
	hooks.AssertJSONHas(t, "events.0.provider_event_id", "evt_admin_1")
	if strings.Contains(string(hooks.Body), `"signature"`) ||
		strings.Contains(string(hooks.Body), `"payload":`) ||
		strings.Contains(string(hooks.Body), `"error"`) {
		t.Fatalf("admin webhook list leaked payload/signature/error fields: %s", hooks.Body)
	}
	recon := srv.DoRequest("POST", "/api/v1/admin/payments/reconciliation", adminToken, map[string]any{
		"provider": "stripe", "batch_id": "batch_admin_1",
		"lines": []map[string]any{{
			"line_id": "line_1", "provider_charge_id": "ch_secret_provider_id",
			"amount_cents": 1250, "currency": "USD",
		}},
	})
	recon.AssertStatus(t, http.StatusOK)
	reconList := srv.DoRequest("GET", "/api/v1/admin/payment-reconciliations?batch_id=batch_admin_1", supportToken, nil)
	reconList.AssertStatus(t, http.StatusOK)
	reconList.AssertJSONHas(t, "records.0.outcome", model.ReconciliationMatched)
	if strings.Contains(string(reconList.Body), "provider_charge_id") ||
		strings.Contains(string(reconList.Body), "ch_secret_provider_id") {
		t.Fatalf("admin reconciliation list leaked provider charge reference: %s", reconList.Body)
	}

	// Promotion catalog admin management through the existing service hooks.
	assertErrorCode(t, srv.DoRequest("GET", "/api/v1/admin/promotions", riderToken, nil), http.StatusForbidden, "FORBIDDEN")
	assertErrorCode(t, srv.DoRequest("POST", "/api/v1/admin/promotions", supportToken,
		map[string]any{"reason": "x", "idempotency_key": "pr-0"}), http.StatusForbidden, "FORBIDDEN")
	createPromo := doRawRequest(t, srv.TestServer, "POST", "/api/v1/admin/promotions", adminToken,
		`{"code":"ADMIN5","name":"Admin $5","region_id":"cr-sj","currency":"USD","discount_type":"fixed_cents","discount_cents":500,"effective_from":"2026-01-01T00:00:00Z","active":true,"reason":"launch","idempotency_key":"pr-1"}`,
		map[string]string{"Idempotency-Key": "pr-1"})
	createPromo.AssertStatus(t, http.StatusCreated)
	var promoResp struct {
		Promotion struct {
			ID   string `json:"id"`
			Code string `json:"code"`
		} `json:"promotion"`
	}
	testutil.ParseJSON(t, createPromo.Body, &promoResp)
	if promoResp.Promotion.ID == "" || promoResp.Promotion.Code != "ADMIN5" {
		t.Fatalf("created promotion = %+v", promoResp)
	}
	assertErrorCode(t, srv.DoRequest("POST", "/api/v1/admin/promotions", adminToken,
		map[string]any{
			"code": "ADMIN5", "name": "dup", "region_id": "cr-sj", "currency": "USD",
			"discount_type": "fixed_cents", "discount_cents": 500,
			"effective_from": "2026-01-01T00:00:00Z", "reason": "dup", "idempotency_key": "pr-2",
		}), http.StatusConflict, "CONFLICT")
	promoList := srv.DoRequest("GET", "/api/v1/admin/promotions?code=ADMIN5", supportToken, nil)
	promoList.AssertStatus(t, http.StatusOK)
	promoList.AssertJSONHas(t, "promotions.0.code", "ADMIN5")
	promoDetail := srv.DoRequest("GET", "/api/v1/admin/promotions/"+promoResp.Promotion.ID, supportToken, nil)
	promoDetail.AssertStatus(t, http.StatusOK)
	promoUpdate := srv.DoRequest("PUT", "/api/v1/admin/promotions/"+promoResp.Promotion.ID, adminToken, map[string]any{
		"code": "ADMIN5", "name": "Admin $6", "region_id": "cr-sj", "currency": "USD",
		"discount_type": "fixed_cents", "discount_cents": 600,
		"effective_from": "2026-01-01T00:00:00Z", "reason": "adjust", "idempotency_key": "pr-3",
	})
	promoUpdate.AssertStatus(t, http.StatusOK)
	promoUpdate.AssertJSONHas(t, "promotion.discount_cents", float64(600))
	promoArchive := srv.DoRequest("POST", "/api/v1/admin/promotions/"+promoResp.Promotion.ID+"/archive", adminToken,
		map[string]any{"reason": "retire", "idempotency_key": "pr-4"})
	promoArchive.AssertStatus(t, http.StatusOK)
	promoArchive.AssertJSONHas(t, "promotion.active", false)

	// Cancellation catalog admin management through the existing service hooks.
	reasons := srv.DoRequest("GET", "/api/v1/admin/cancellation-reasons", supportToken, nil)
	reasons.AssertStatus(t, http.StatusOK)
	createReason := srv.DoRequest("POST", "/api/v1/admin/cancellation-reasons", adminToken, map[string]any{
		"code": "admin_custom", "region_id": "", "label": "Admin custom",
		"actor": "any", "fault_party": "none", "applies_to_statuses": []string{"pending"},
		"active": true, "reason": "add reason", "idempotency_key": "cr-1",
	})
	createReason.AssertStatus(t, http.StatusCreated)
	var reasonResp struct {
		Reason struct {
			ID   string `json:"id"`
			Code string `json:"code"`
		} `json:"cancellation_reason"`
	}
	testutil.ParseJSON(t, createReason.Body, &reasonResp)
	reasonList := srv.DoRequest("GET", "/api/v1/admin/cancellation-reasons", supportToken, nil)
	reasonList.AssertStatus(t, http.StatusOK)
	if strings.Contains(string(reasonList.Body), `"admin_custom"`) == false {
		t.Fatalf("created reason missing from catalog list: %s", reasonList.Body)
	}
	versionResp := srv.DoRequest("POST", "/api/v1/admin/cancellation-reasons/versions", adminToken, map[string]any{
		"code": "admin_custom", "label": "Admin custom v2",
		"actor": "any", "fault_party": "none", "applies_to_statuses": []string{"pending"},
		"active": true, "effective_from": time.Now().UTC().Add(time.Hour).Format(time.RFC3339),
		"reason": "version", "idempotency_key": "cr-2",
	})
	versionResp.AssertStatus(t, http.StatusCreated)
	testutil.ParseJSON(t, versionResp.Body, &reasonResp)
	archiveReason := srv.DoRequest("POST", "/api/v1/admin/cancellation-reasons/"+reasonResp.Reason.ID+"/archive", adminToken,
		map[string]any{"reason": "retire", "idempotency_key": "cr-3"})
	archiveReason.AssertStatus(t, http.StatusOK)
	archiveReason.AssertJSONHas(t, "cancellation_reason.active", false)

	createPolicy := srv.DoRequest("POST", "/api/v1/admin/cancellation-fee-policies", adminToken, map[string]any{
		"region_id": "cr-sj", "code": "standard", "name": "Standard fee",
		"currency": "USD", "liable_party": "rider", "fee_type": "fixed_minor",
		"fixed_minor": 200, "charge_on_statuses": []string{"accepted"},
		"effective_from": "2026-01-01T00:00:00Z", "reason": "fee rollout", "idempotency_key": "cfp-1",
	})
	createPolicy.AssertStatus(t, http.StatusCreated)
	var policyResp struct {
		Policy struct {
			ID string `json:"id"`
		} `json:"cancellation_fee_policy"`
	}
	testutil.ParseJSON(t, createPolicy.Body, &policyResp)
	policies := srv.DoRequest("GET", "/api/v1/admin/cancellation-fee-policies?region_id=cr-sj&at=2026-06-01T00:00:00Z", supportToken, nil)
	policies.AssertStatus(t, http.StatusOK)
	policies.AssertJSONHas(t, "fee_policies.0.code", "standard")
	archivePolicy := srv.DoRequest("POST", "/api/v1/admin/cancellation-fee-policies/"+policyResp.Policy.ID+"/archive", adminToken,
		map[string]any{"reason": "retire fee", "idempotency_key": "cfp-2"})
	archivePolicy.AssertStatus(t, http.StatusOK)

	// Audit log search cursor pagination + CSV export.
	auditPage := srv.DoRequest("GET", "/api/v1/admin/audit-logs?limit=1", supportToken, nil)
	auditPage.AssertStatus(t, http.StatusOK)
	var auditFirst struct {
		Entries []struct {
			ID string `json:"id"`
		} `json:"entries"`
		NextCursor string `json:"next_cursor"`
	}
	testutil.ParseJSON(t, auditPage.Body, &auditFirst)
	if len(auditFirst.Entries) != 1 || auditFirst.NextCursor == "" {
		t.Fatalf("audit page1 = %+v, want 1 entry + next_cursor", auditFirst)
	}
	auditPage2 := srv.DoRequest("GET", "/api/v1/admin/audit-logs?limit=1&cursor="+auditFirst.NextCursor, supportToken, nil)
	auditPage2.AssertStatus(t, http.StatusOK)
	var auditSecond struct {
		Entries []struct {
			ID string `json:"id"`
		} `json:"entries"`
	}
	testutil.ParseJSON(t, auditPage2.Body, &auditSecond)
	if len(auditSecond.Entries) != 1 || auditSecond.Entries[0].ID == auditFirst.Entries[0].ID {
		t.Fatalf("audit page2 overlapped page1: %+v vs %+v", auditSecond, auditFirst)
	}
	exportResp := srv.DoRequest("GET", "/api/v1/admin/audit-logs/export?action=promotion.admin.create", supportToken, nil)
	exportResp.AssertStatus(t, http.StatusOK)
	if ct := exportResp.Header.Get("Content-Type"); !strings.Contains(ct, "text/csv") {
		t.Errorf("audit export content-type = %q, want text/csv", ct)
	}
	if !strings.Contains(string(exportResp.Body), "promotion.admin.create") {
		t.Errorf("audit export body missing filtered action: %s", exportResp.Body)
	}
	assertErrorCode(t, srv.DoRequest("GET", "/api/v1/admin/audit-logs/export", riderToken, nil),
		http.StatusForbidden, "FORBIDDEN")

	entries := srv.audit.Entries()
	for _, action := range []string{
		"payment.admin.list", "payment.admin.read", "payment.webhook.admin.list",
		"payment.reconciliation.admin.list", "promotion.admin.list", "promotion.admin.read",
		"promotion.admin.create", "promotion.admin.update", "promotion.admin.archive",
		"catalog.cancellation_reasons.read", "catalog.cancellation_fee_policies.read",
		"catalog.cancellation_reason.create", "catalog.cancellation_reason.version",
		"catalog.cancellation_reason.archive", "catalog.cancellation_fee_policy.create",
		"catalog.cancellation_fee_policy.archive", "audit_log.read", "audit_log.export",
	} {
		if !auditHas(entries, action, model.AuditOutcomeSuccess) {
			t.Errorf("missing success audit for %s", action)
		}
	}
}
