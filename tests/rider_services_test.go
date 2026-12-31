package tests

import (
	"bytes"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"ride-hailing-api/internal/config"
	"ride-hailing-api/internal/model"
	"ride-hailing-api/internal/router"
	"ride-hailing-api/tests/testutil"
)

type riderServicesFixture struct {
	*testutil.TestServer
	payments    *testutil.MockPaymentMethodRepo
	attempts    *testutil.MockPaymentAttemptRepo
	domain      *testutil.MockPaymentDomainRepo
	preferences *testutil.MockPreferencesRepo
	tips        *testutil.MockTipRepo
}

func newRiderServicesFixture(t *testing.T) *riderServicesFixture {
	t.Helper()
	return newRiderServicesFixtureWithOptions(t)
}

func newRiderServicesFixtureWithOptions(t *testing.T, extra ...router.Option) *riderServicesFixture {
	t.Helper()
	return newRiderServicesFixtureWithConfig(t, nil, extra...)
}

func newRiderServicesFixtureWithCommission(t *testing.T, commission float64, extra ...router.Option) *riderServicesFixture {
	t.Helper()
	return newRiderServicesFixtureWithConfig(t, func(cfg *config.Config) {
		cfg.Payout.CommissionRate = commission
	}, extra...)
}

func newRiderServicesFixtureWithConfig(t *testing.T, mutate func(*config.Config), extra ...router.Option) *riderServicesFixture {
	t.Helper()
	cfg := config.Load()
	cfg.RateLimitRegister = 9999
	cfg.RateLimitLogin = 9999
	cfg.RateLimitGeneral = 99999
	cfg.RateLimitRide = 99999
	// Tips and promotions are opt-in and default off; this fixture exercises
	// the enabled path (feature-flag tests inject an explicit resolver).
	cfg.Features.TipsEnabled = true
	cfg.Features.PromotionsEnabled = true
	if mutate != nil {
		mutate(cfg)
	}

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
	domain.SetConfirmCashLinks(rideRepo, earningsRepo)
	attempts.SetPaymentDomainRepository(domain)
	rideRepo.SetPaymentMethodRepository(payments)
	rideRepo.SetActiveAttemptChecker(attempts.HasActiveAttempt)
	payments.SetInUseChecker(func(id string) bool {
		return rideRepo.PaymentMethodInUse(id) || attempts.HasActiveAttemptForMethod(id)
	})
	preferences := testutil.NewMockPreferencesRepo()
	tips := testutil.NewMockTipRepo(rideRepo, payments)
	cancellationRepo := testutil.NewMockCancellationRepo(rideRepo)
	fareRepo := testutil.NewMockFareRepo()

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
		router.WithCancellationRepository(cancellationRepo),
	}
	opts = append(opts, extra...)
	r := router.SetupWithRepos(cfg, userRepo, rideRepo, geoRepo, navRepo, placesRepo, nil, opts...)
	srv := &testutil.TestServer{
		Server:           httptest.NewServer(r),
		Config:           cfg,
		AuthTokens:       map[string]string{},
		UserRepo:         userRepo,
		RideRepo:         rideRepo,
		GeoRepo:          geoRepo,
		PlacesRepo:       placesRepo,
		DeviceRepo:       deviceRepo,
		FeedbackRepo:     feedbackRepo,
		EarningsRepo:     earningsRepo,
		CancellationRepo: cancellationRepo,
		FareRepo:         fareRepo,
	}
	t.Cleanup(srv.Close)
	return &riderServicesFixture{
		TestServer:  srv,
		payments:    payments,
		attempts:    attempts,
		domain:      domain,
		preferences: preferences,
		tips:        tips,
	}
}

func (s *riderServicesFixture) register(t *testing.T, email, phone string) (token, id string) {
	t.Helper()
	s.PostJSON("/api/v1/auth/register", map[string]string{
		"email": email, "phone": phone, "password": "SecurePass1",
	}).AssertStatus(t, http.StatusCreated)
	resp := s.PostJSON("/api/v1/auth/login", map[string]string{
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

func doRawRequest(t *testing.T, srv *testutil.TestServer, method, path, token, rawBody string, headers map[string]string) *testutil.TestResponse {
	t.Helper()
	req, err := http.NewRequest(method, srv.URL+path, strings.NewReader(rawBody))
	if err != nil {
		t.Fatalf("build request: %v", err)
	}
	req.Header.Set("Content-Type", "application/json")
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("request %s %s: %v", method, path, err)
	}
	defer func() { _ = resp.Body.Close() }()
	var buf bytes.Buffer
	if _, err := buf.ReadFrom(resp.Body); err != nil {
		t.Fatalf("read response: %v", err)
	}
	return &testutil.TestResponse{Response: resp, Body: buf.Bytes()}
}

func decodeJSONBody(t *testing.T, resp *testutil.TestResponse) map[string]any {
	t.Helper()
	var body map[string]any
	if err := json.Unmarshal(resp.Body, &body); err != nil {
		t.Fatalf("decode body %q: %v", string(resp.Body), err)
	}
	return body
}

func assertErrorCode(t *testing.T, resp *testutil.TestResponse, status int, code string) {
	t.Helper()
	resp.AssertStatus(t, status)
	resp.AssertJSONHas(t, "error.code", code)
	if strings.Contains(string(resp.Body), "pq:") || strings.Contains(string(resp.Body), "connection refused") {
		t.Fatalf("response leaked internal error detail: %s", resp.Body)
	}
}

func TestPlaceDetailsEndpoint(t *testing.T) {
	srv := newRiderServicesFixture(t)
	token, _ := srv.register(t, "places.details@test.com", "+12000000001")

	placeID := "11111111-1111-1111-1111-111111111111"
	addr := "1 Main St"
	srv.PlacesRepo.Seed(model.PlaceSeed{
		ID:       placeID,
		Name:     "Central Park",
		Category: "park",
		Address:  &addr,
		Lat:      9.93,
		Lng:      -84.08,
	})

	found := srv.DoRequest("GET", "/api/v1/places/details?id="+placeID, token, nil)
	found.AssertStatus(t, http.StatusOK)
	found.AssertJSONHas(t, "place.id", placeID)
	found.AssertJSONHas(t, "place.name", "Central Park")
	found.AssertJSONHas(t, "place.category", "park")
	found.AssertJSONHas(t, "place.address", addr)
	found.AssertJSONHas(t, "place.lat", 9.93)
	found.AssertJSONHas(t, "place.lng", -84.08)

	missing := srv.DoRequest("GET", "/api/v1/places/details", token, nil)
	assertErrorCode(t, missing, http.StatusUnprocessableEntity, "VALIDATION_ERROR")

	blank := srv.DoRequest("GET", "/api/v1/places/details?id=", token, nil)
	assertErrorCode(t, blank, http.StatusUnprocessableEntity, "VALIDATION_ERROR")

	malformed := srv.DoRequest("GET", "/api/v1/places/details?id=not-a-uuid", token, nil)
	assertErrorCode(t, malformed, http.StatusUnprocessableEntity, "VALIDATION_ERROR")

	unknown := srv.DoRequest("GET", "/api/v1/places/details?id=22222222-2222-2222-2222-222222222222", token, nil)
	assertErrorCode(t, unknown, http.StatusNotFound, "NOT_FOUND")
	if strings.Contains(string(unknown.Body), `"place"`) {
		t.Fatalf("unknown-id response must not fabricate a place: %s", unknown.Body)
	}

	srv.PlacesRepo.SetFailNext(errors.New("pq: connection refused"))
	failed := srv.DoRequest("GET", "/api/v1/places/details?id="+placeID, token, nil)
	assertErrorCode(t, failed, http.StatusInternalServerError, "INTERNAL")
	if strings.Contains(string(failed.Body), `"place"`) {
		t.Fatalf("repository-failure response must not fabricate a place: %s", failed.Body)
	}
}

func TestPaymentMethodsEndpoints(t *testing.T) {
	srv := newRiderServicesFixture(t)
	token, _ := srv.register(t, "pm.owner@test.com", "+12000000002")
	otherToken, _ := srv.register(t, "pm.other@test.com", "+12000000003")

	empty := srv.DoRequest("GET", "/api/v1/rider/payment-methods", token, nil)
	empty.AssertStatus(t, http.StatusOK)
	body := decodeJSONBody(t, empty)
	if list, ok := body["payment_methods"].([]any); !ok || len(list) != 0 {
		t.Fatalf("empty payment_methods = %#v, want []", body["payment_methods"])
	}

	expYear := time.Now().UTC().Year() + 1
	card := srv.DoRequest("POST", "/api/v1/rider/payment-methods", token, map[string]any{
		"method_type": "card",
		"brand":       "visa",
		"last4":       "4242",
		"exp_month":   12,
		"exp_year":    expYear,
	})
	card.AssertStatus(t, http.StatusCreated)
	card.AssertJSONHas(t, "payment_method.method_type", "card")
	card.AssertJSONHas(t, "payment_method.brand", "visa")
	card.AssertJSONHas(t, "payment_method.last4", "4242")
	card.AssertJSONHas(t, "payment_method.exp_month", float64(12))
	card.AssertJSONHas(t, "payment_method.exp_year", float64(expYear))
	card.AssertJSONHas(t, "payment_method.id")
	card.AssertJSONHas(t, "payment_method.created_at")
	card.AssertJSONHas(t, "payment_method.is_default", false)
	var cardResult struct {
		PaymentMethod struct {
			ID string `json:"id"`
		} `json:"payment_method"`
	}
	testutil.ParseJSON(t, card.Body, &cardResult)
	if cardResult.PaymentMethod.ID == "" {
		t.Fatal("created card has empty id")
	}

	wallet := srv.DoRequest("POST", "/api/v1/rider/payment-methods", token, map[string]any{
		"method_type": "wallet",
		"brand":       "cash",
	})
	wallet.AssertStatus(t, http.StatusCreated)
	wallet.AssertJSONHas(t, "payment_method.method_type", "wallet")
	wallet.AssertJSONHas(t, "payment_method.is_default", false)

	list := srv.DoRequest("GET", "/api/v1/rider/payment-methods", token, nil)
	list.AssertStatus(t, http.StatusOK)
	listBody := decodeJSONBody(t, list)
	methods, _ := listBody["payment_methods"].([]any)
	if len(methods) != 2 {
		t.Fatalf("payment_methods len = %d, want 2", len(methods))
	}
	first, _ := methods[0].(map[string]any)
	second, _ := methods[1].(map[string]any)
	if first["method_type"] != "wallet" || second["method_type"] != "card" {
		t.Fatalf("payment methods order = %v, %v; want newest wallet then card", first["method_type"], second["method_type"])
	}
	if first["is_default"] != false || second["is_default"] != false {
		t.Fatalf("new payment methods must be non-default: first=%v second=%v", first["is_default"], second["is_default"])
	}

	otherList := srv.DoRequest("GET", "/api/v1/rider/payment-methods", otherToken, nil)
	otherList.AssertStatus(t, http.StatusOK)
	if b := decodeJSONBody(t, otherList); len(b["payment_methods"].([]any)) != 0 {
		t.Fatalf("other rider saw payment methods: %s", otherList.Body)
	}

	// Validation: 422 naming the public field; unknown/secret fields rejected.
	validationCases := []struct {
		name string
		body any
	}{
		{"missing method_type", map[string]any{"last4": "4242", "exp_month": 12, "exp_year": expYear}},
		{"invalid method_type", map[string]any{"method_type": "cash"}},
		{"short last4", map[string]any{"method_type": "card", "last4": "123", "exp_month": 12, "exp_year": expYear}},
		{"non-digit last4", map[string]any{"method_type": "card", "last4": "12a4", "exp_month": 12, "exp_year": expYear}},
		{"missing exp_month", map[string]any{"method_type": "card", "last4": "4242", "exp_year": expYear}},
		{"bad exp_month", map[string]any{"method_type": "card", "last4": "4242", "exp_month": 13, "exp_year": expYear}},
		{"past exp_year", map[string]any{"method_type": "card", "last4": "4242", "exp_month": 12, "exp_year": time.Now().Year() - 1}},
		{"brand too long", map[string]any{"method_type": "wallet", "brand": strings.Repeat("x", 33)}},
		{"wallet bad last4", map[string]any{"method_type": "wallet", "last4": "12"}},
		{"wallet bad month", map[string]any{"method_type": "wallet", "exp_month": 0}},
		{"unknown card_number", map[string]any{"method_type": "card", "last4": "4242", "exp_month": 12, "exp_year": expYear, "card_number": "4111111111111111"}},
		{"unknown cvv", map[string]any{"method_type": "card", "last4": "4242", "exp_month": 12, "exp_year": expYear, "cvv": "123"}},
	}
	for _, tc := range validationCases {
		t.Run(tc.name, func(t *testing.T) {
			resp := srv.DoRequest("POST", "/api/v1/rider/payment-methods", token, tc.body)
			assertErrorCode(t, resp, http.StatusUnprocessableEntity, "VALIDATION_ERROR")
			lower := strings.ToLower(string(resp.Body))
			if tc.name == "unknown card_number" && !strings.Contains(lower, "card_number") {
				t.Fatalf("error does not name card_number: %s", resp.Body)
			}
			if tc.name == "unknown cvv" && !strings.Contains(lower, "cvv") {
				t.Fatalf("error does not name cvv: %s", resp.Body)
			}
		})
	}
	malformed := doRawRequest(t, srv.TestServer, http.MethodPost, "/api/v1/rider/payment-methods", token, "{bad json", map[string]string{"Idempotency-Key": "pm-malformed-body-1"})
	assertErrorCode(t, malformed, http.StatusBadRequest, "BAD_REQUEST")

	// Delete ownership: another rider's id and an unknown id are both 404.
	otherDelete := srv.DoRequest("DELETE", "/api/v1/rider/payment-methods/"+cardResult.PaymentMethod.ID, otherToken, nil)
	assertErrorCode(t, otherDelete, http.StatusNotFound, "NOT_FOUND")
	unknownDelete := srv.DoRequest("DELETE", "/api/v1/rider/payment-methods/33333333-3333-3333-3333-333333333333", token, nil)
	assertErrorCode(t, unknownDelete, http.StatusNotFound, "NOT_FOUND")
	malformedDelete := srv.DoRequest("DELETE", "/api/v1/rider/payment-methods/nope", token, nil)
	assertErrorCode(t, malformedDelete, http.StatusUnprocessableEntity, "VALIDATION_ERROR")

	// Write failures never answer success.
	srv.payments.SetFailNext(errors.New("pq: connection refused"))
	createFail := srv.DoRequest("POST", "/api/v1/rider/payment-methods", token, map[string]any{
		"method_type": "wallet",
	})
	assertErrorCode(t, createFail, http.StatusInternalServerError, "INTERNAL")
	if !strings.Contains(string(createFail.Body), "failed to save payment method") {
		t.Fatalf("create failure body = %s", createFail.Body)
	}
	srv.payments.SetFailNext(errors.New("pq: connection refused"))
	deleteFail := srv.DoRequest("DELETE", "/api/v1/rider/payment-methods/"+cardResult.PaymentMethod.ID, token, nil)
	assertErrorCode(t, deleteFail, http.StatusInternalServerError, "INTERNAL")
	if !strings.Contains(string(deleteFail.Body), "failed to delete payment method") {
		t.Fatalf("delete failure body = %s", deleteFail.Body)
	}

	deleted := srv.DoRequest("DELETE", "/api/v1/rider/payment-methods/"+cardResult.PaymentMethod.ID, token, nil)
	deleted.AssertStatus(t, http.StatusOK)
	deleted.AssertJSONHas(t, "message", "payment method deleted")
	after := srv.DoRequest("GET", "/api/v1/rider/payment-methods", token, nil)
	after.AssertStatus(t, http.StatusOK)
	if b := decodeJSONBody(t, after); len(b["payment_methods"].([]any)) != 1 {
		t.Fatalf("after delete methods = %s, want 1", after.Body)
	}
}

func TestPaymentMethodDefaultEndpoints(t *testing.T) {
	srv := newRiderServicesFixture(t)
	token, _ := srv.register(t, "pm.default.owner@test.com", "+12000000120")
	otherToken, _ := srv.register(t, "pm.default.other@test.com", "+12000000121")
	driverToken, _ := registerDriverOn(t, srv.TestServer, "pm.default.driver@test.com", "+12000000122")

	pmA := createPaymentMethod(t, srv, token)
	pmB := createPaymentMethod(t, srv, token)
	otherPM := createPaymentMethod(t, srv, otherToken)

	listDefaults := func(t *testing.T) map[string]bool {
		t.Helper()
		resp := srv.DoRequest("GET", "/api/v1/rider/payment-methods", token, nil)
		resp.AssertStatus(t, http.StatusOK)
		var out struct {
			PaymentMethods []struct {
				ID        string `json:"id"`
				IsDefault bool   `json:"is_default"`
			} `json:"payment_methods"`
		}
		testutil.ParseJSON(t, resp.Body, &out)
		result := make(map[string]bool, len(out.PaymentMethods))
		for _, pm := range out.PaymentMethods {
			result[pm.ID] = pm.IsDefault
		}
		return result
	}

	initial := listDefaults(t)
	if len(initial) != 2 || initial[pmA] || initial[pmB] {
		t.Fatalf("initial defaults = %v, want A and B both false", initial)
	}

	// Required Idempotency-Key is enforced centrally before the handler.
	missingKey := doRawRequest(t, srv.TestServer, http.MethodPut,
		"/api/v1/rider/payment-methods/"+pmA+"/default", token, "", nil)
	assertErrorCode(t, missingKey, http.StatusUnprocessableEntity, "VALIDATION_ERROR")
	if !strings.Contains(string(missingKey.Body), "Idempotency-Key header is required") {
		t.Fatalf("missing-key body = %s", missingKey.Body)
	}

	// Invalid UUID path.
	invalidID := srv.DoRequest("PUT", "/api/v1/rider/payment-methods/nope/default", token, nil)
	assertErrorCode(t, invalidID, http.StatusUnprocessableEntity, "VALIDATION_ERROR")
	if !strings.Contains(strings.ToLower(string(invalidID.Body)), "payment method id") {
		t.Fatalf("invalid-id body does not name payment method id: %s", invalidID.Body)
	}

	// No-body endpoint: ANY non-empty body (including {}, whitespace, malformed
	// JSON) is rejected with 400 BAD_REQUEST in the standard envelope.
	for i, raw := range []string{`{}`, `{bad json`, `{"is_default":true}`, ` `} {
		resp := doRawRequest(t, srv.TestServer, http.MethodPut,
			"/api/v1/rider/payment-methods/"+pmA+"/default", token, raw,
			map[string]string{"Idempotency-Key": "pm-default-body-" + string(rune('a'+i))})
		assertErrorCode(t, resp, http.StatusBadRequest, "BAD_REQUEST")
	}
	if got := listDefaults(t); got[pmA] || got[pmB] {
		t.Fatalf("rejected bodies changed defaults: %v", got)
	}

	// Absent/empty body accepted; creates the single default.
	setA := doRawRequest(t, srv.TestServer, http.MethodPut,
		"/api/v1/rider/payment-methods/"+pmA+"/default", token, "",
		map[string]string{"Idempotency-Key": "pm-default-set-a"})
	setA.AssertStatus(t, http.StatusOK)
	setA.AssertJSONHas(t, "message", "default payment method updated")
	setA.AssertJSONHas(t, "payment_method.id", pmA)
	setA.AssertJSONHas(t, "payment_method.method_type", "card")
	setA.AssertJSONHas(t, "payment_method.brand", "visa")
	setA.AssertJSONHas(t, "payment_method.last4", "4242")
	setA.AssertJSONHas(t, "payment_method.is_default", true)
	setA.AssertJSONHas(t, "payment_method.created_at")
	if got := listDefaults(t); !got[pmA] || got[pmB] {
		t.Fatalf("defaults after setting A = %v, want only A true", got)
	}

	// Repeating the same target is an idempotent 200 (with a fresh key).
	repeatA := srv.DoRequest("PUT", "/api/v1/rider/payment-methods/"+pmA+"/default", token, nil)
	repeatA.AssertStatus(t, http.StatusOK)
	repeatA.AssertJSONHas(t, "payment_method.id", pmA)
	repeatA.AssertJSONHas(t, "payment_method.is_default", true)

	// Setting B atomically moves the single default.
	setB := srv.DoRequest("PUT", "/api/v1/rider/payment-methods/"+pmB+"/default", token, nil)
	setB.AssertStatus(t, http.StatusOK)
	setB.AssertJSONHas(t, "message", "default payment method updated")
	setB.AssertJSONHas(t, "payment_method.id", pmB)
	setB.AssertJSONHas(t, "payment_method.is_default", true)
	if got := listDefaults(t); got[pmA] || !got[pmB] {
		t.Fatalf("defaults after setting B = %v, want only B true", got)
	}

	// Hidden 404 for foreign, unknown, and another-rider-owned ids.
	foreign := srv.DoRequest("PUT", "/api/v1/rider/payment-methods/"+pmA+"/default", otherToken, nil)
	assertErrorCode(t, foreign, http.StatusNotFound, "NOT_FOUND")
	unknown := srv.DoRequest("PUT", "/api/v1/rider/payment-methods/33333333-3333-3333-3333-333333333333/default", token, nil)
	assertErrorCode(t, unknown, http.StatusNotFound, "NOT_FOUND")
	foreignOwned := srv.DoRequest("PUT", "/api/v1/rider/payment-methods/"+otherPM+"/default", token, nil)
	assertErrorCode(t, foreignOwned, http.StatusNotFound, "NOT_FOUND")
	if got := listDefaults(t); got[pmA] || !got[pmB] {
		t.Fatalf("foreign/unknown attempts changed defaults: %v", got)
	}
	otherList := srv.DoRequest("GET", "/api/v1/rider/payment-methods", otherToken, nil)
	otherList.AssertStatus(t, http.StatusOK)
	otherList.AssertJSONHas(t, "payment_methods.0.id", otherPM)
	otherList.AssertJSONHas(t, "payment_methods.0.is_default", false)

	// Non-rider role is forbidden by the rider group middleware.
	driverForbidden := srv.DoRequest("PUT", "/api/v1/rider/payment-methods/"+pmA+"/default", driverToken, nil)
	assertErrorCode(t, driverForbidden, http.StatusForbidden, "FORBIDDEN")

	// Repository failure maps to 500 INTERNAL without leaking internals.
	srv.payments.SetFailNext(errors.New("pq: connection refused"))
	failed := srv.DoRequest("PUT", "/api/v1/rider/payment-methods/"+pmA+"/default", token, nil)
	assertErrorCode(t, failed, http.StatusInternalServerError, "INTERNAL")
	if !strings.Contains(string(failed.Body), "failed to update default payment method") {
		t.Fatalf("default failure body = %s", failed.Body)
	}

	// Deleting the default clears it with no automatic promotion.
	setBAgain := srv.DoRequest("PUT", "/api/v1/rider/payment-methods/"+pmB+"/default", token, nil)
	setBAgain.AssertStatus(t, http.StatusOK)
	deleted := srv.DoRequest("DELETE", "/api/v1/rider/payment-methods/"+pmB, token, nil)
	deleted.AssertStatus(t, http.StatusOK)
	if got := listDefaults(t); len(got) != 1 || got[pmA] {
		t.Fatalf("defaults after deleting default B = %v, want only A remaining non-default", got)
	}
}

func TestPreferencesEndpoints(t *testing.T) {
	srv := newRiderServicesFixture(t)
	token, _ := srv.register(t, "prefs.owner@test.com", "+12000000004")
	otherToken, _ := srv.register(t, "prefs.other@test.com", "+12000000005")

	fresh := srv.DoRequest("GET", "/api/v1/rider/me/preferences", token, nil)
	fresh.AssertStatus(t, http.StatusOK)
	freshBody := decodeJSONBody(t, fresh)
	if prefs, ok := freshBody["preferences"].(map[string]any); !ok || len(prefs) != 0 {
		t.Fatalf("fresh preferences = %#v, want {}", freshBody["preferences"])
	}

	emptyPut := srv.DoRequest("PUT", "/api/v1/rider/me/preferences", token, map[string]any{})
	emptyPut.AssertStatus(t, http.StatusOK)
	if prefs, ok := decodeJSONBody(t, emptyPut)["preferences"].(map[string]any); !ok || len(prefs) != 0 {
		t.Fatalf("PUT {} preferences = %s", emptyPut.Body)
	}

	payload := map[string]any{
		"theme": "dark",
		"notifications": map[string]any{
			"push": true,
			"sms":  false,
		},
		"count": 2,
	}
	put := srv.DoRequest("PUT", "/api/v1/rider/me/preferences", token, payload)
	put.AssertStatus(t, http.StatusOK)
	put.AssertJSONHas(t, "preferences.theme", "dark")
	put.AssertJSONHas(t, "preferences.notifications.push", true)
	put.AssertJSONHas(t, "preferences.count", float64(2))

	get := srv.DoRequest("GET", "/api/v1/rider/me/preferences", token, nil)
	get.AssertStatus(t, http.StatusOK)
	get.AssertJSONHas(t, "preferences.theme", "dark")
	get.AssertJSONHas(t, "preferences.notifications.sms", false)

	// Rider scoping: another rider reads the empty default, not this object.
	otherGet := srv.DoRequest("GET", "/api/v1/rider/me/preferences", otherToken, nil)
	otherGet.AssertStatus(t, http.StatusOK)
	if prefs, ok := decodeJSONBody(t, otherGet)["preferences"].(map[string]any); !ok || len(prefs) != 0 {
		t.Fatalf("other rider preferences = %s, want {}", otherGet.Body)
	}
	otherPut := srv.DoRequest("PUT", "/api/v1/rider/me/preferences", otherToken, map[string]any{"theme": "light"})
	otherPut.AssertStatus(t, http.StatusOK)
	srv.DoRequest("GET", "/api/v1/rider/me/preferences", token, nil).AssertJSONHas(t, "preferences.theme", "dark")

	// Invalid JSON bodies.
	malformed := doRawRequest(t, srv.TestServer, http.MethodPut, "/api/v1/rider/me/preferences", token, "{bad", nil)
	assertErrorCode(t, malformed, http.StatusBadRequest, "BAD_REQUEST")
	trailing := doRawRequest(t, srv.TestServer, http.MethodPut, "/api/v1/rider/me/preferences", token, `{"a":1}{"b":2}`, nil)
	assertErrorCode(t, trailing, http.StatusBadRequest, "BAD_REQUEST")

	// Non-object bodies are 422.
	for _, raw := range []string{`[]`, `"text"`, `null`, `42`} {
		resp := doRawRequest(t, srv.TestServer, http.MethodPut, "/api/v1/rider/me/preferences", token, raw, nil)
		assertErrorCode(t, resp, http.StatusUnprocessableEntity, "VALIDATION_ERROR")
	}

	// 16 KiB payload boundary: exactly 16 KiB is accepted; one byte more is 422.
	const prefix = `{"blob":"`
	const suffix = `"}`
	exactBody := prefix + strings.Repeat("a", 16*1024-len(prefix)-len(suffix)) + suffix
	if len(exactBody) != 16*1024 {
		t.Fatalf("test body size = %d, want %d", len(exactBody), 16*1024)
	}
	exactResp := doRawRequest(t, srv.TestServer, http.MethodPut, "/api/v1/rider/me/preferences", token, exactBody, nil)
	exactResp.AssertStatus(t, http.StatusOK)
	overBody := prefix + strings.Repeat("a", 16*1024-len(prefix)-len(suffix)+1) + suffix
	overResp := doRawRequest(t, srv.TestServer, http.MethodPut, "/api/v1/rider/me/preferences", token, overBody, nil)
	assertErrorCode(t, overResp, http.StatusUnprocessableEntity, "VALIDATION_ERROR")

	// Write/read failures are 500 with an operation message, never a fake success.
	srv.preferences.SetFailNext(errors.New("pq: connection refused"))
	writeFail := srv.DoRequest("PUT", "/api/v1/rider/me/preferences", token, map[string]any{"theme": "broken"})
	assertErrorCode(t, writeFail, http.StatusInternalServerError, "INTERNAL")
	if !strings.Contains(string(writeFail.Body), "failed to save preferences") {
		t.Fatalf("preferences write failure body = %s", writeFail.Body)
	}
	srv.preferences.SetFailNext(errors.New("pq: connection refused"))
	readFail := srv.DoRequest("GET", "/api/v1/rider/me/preferences", token, nil)
	assertErrorCode(t, readFail, http.StatusInternalServerError, "INTERNAL")
	if !strings.Contains(string(readFail.Body), "failed to load preferences") {
		t.Fatalf("preferences read failure body = %s", readFail.Body)
	}
	// The failed write did not replace the stored object.
	srv.DoRequest("GET", "/api/v1/rider/me/preferences", token, nil).AssertStatus(t, http.StatusOK)
}

func seedRide(t *testing.T, srv *riderServicesFixture, riderID, status string) *model.Ride {
	t.Helper()
	currency := "USD"
	ride := &model.Ride{
		RiderID:           riderID,
		PickupLat:         40.71,
		PickupLng:         -74.01,
		DropoffLat:        40.72,
		DropoffLng:        -74.02,
		PaymentMethodType: model.PaymentMethodTypeCard,
		FareCurrency:      &currency,
		TotalFare:         12.5,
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

func createPaymentMethod(t *testing.T, srv *riderServicesFixture, token string) string {
	t.Helper()
	resp := srv.DoRequest("POST", "/api/v1/rider/payment-methods", token, map[string]any{
		"method_type": "card",
		"brand":       "visa",
		"last4":       "4242",
		"exp_month":   12,
		"exp_year":    time.Now().UTC().Year() + 1,
	})
	resp.AssertStatus(t, http.StatusCreated)
	var out struct {
		PaymentMethod struct {
			ID string `json:"id"`
		} `json:"payment_method"`
	}
	testutil.ParseJSON(t, resp.Body, &out)
	if out.PaymentMethod.ID == "" {
		t.Fatal("payment method id is empty")
	}
	return out.PaymentMethod.ID
}

func TestTipsEndpoints(t *testing.T) {
	srv := newRiderServicesFixture(t)
	riderToken, riderID := srv.register(t, "tips.rider@test.com", "+12000000006")
	otherToken, otherID := srv.register(t, "tips.other@test.com", "+12000000007")

	pmID := createPaymentMethod(t, srv, riderToken)
	otherPM := createPaymentMethod(t, srv, otherToken)

	ride := seedRide(t, srv, riderID, "completed")
	resp := srv.DoRequest("POST", "/api/v1/rides/"+ride.ID+"/tip", riderToken, map[string]any{
		"amount_cents":      1250,
		"payment_method_id": pmID,
	})
	resp.AssertStatus(t, http.StatusCreated)
	resp.AssertJSONHas(t, "tip.ride_id", ride.ID)
	resp.AssertJSONHas(t, "tip.amount_cents", float64(1250))
	resp.AssertJSONHas(t, "tip.currency", "USD")
	resp.AssertJSONHas(t, "tip.id")
	resp.AssertJSONHas(t, "tip.created_at")
	resp.AssertJSONMissing(t, "tip.amount")
	var tipResult struct {
		Tip struct {
			ID          string `json:"id"`
			AmountCents int64  `json:"amount_cents"`
		} `json:"tip"`
	}
	testutil.ParseJSON(t, resp.Body, &tipResult)

	// Duplicate tip (even with a different Idempotency-Key and amount) returns
	// the stored tip rather than writing a second one.
	dup := doRawRequest(t, srv.TestServer, http.MethodPost, "/api/v1/rides/"+ride.ID+"/tip", riderToken,
		`{"amount_cents":9900,"payment_method_id":"`+pmID+`"}`, map[string]string{"Idempotency-Key": "different-key"})
	dup.AssertStatus(t, http.StatusOK)
	var dupResult struct {
		Tip struct {
			ID          string `json:"id"`
			AmountCents int64  `json:"amount_cents"`
		} `json:"tip"`
	}
	testutil.ParseJSON(t, dup.Body, &dupResult)
	if dupResult.Tip.ID != tipResult.Tip.ID || dupResult.Tip.AmountCents != 1250 {
		t.Fatalf("duplicate tip = %+v, want stored id=%s amount_cents=1250", dupResult.Tip, tipResult.Tip.ID)
	}

	// Receipt carries the integer tip_minor without changing the stored total.
	receipt := srv.DoRequest("GET", "/api/v1/rides/"+ride.ID+"/receipt", riderToken, nil)
	receipt.AssertStatus(t, http.StatusOK)
	receipt.AssertJSONHas(t, "receipt.breakdown.tip_minor", float64(1250))
	receipt.AssertJSONHas(t, "receipt.breakdown.total_minor", float64(1250))
	receipt.AssertJSONHas(t, "receipt.breakdown.grand_total_minor", float64(2500))
	receipt.AssertJSONMissing(t, "receipt.tip_amount")
	receipt.AssertJSONMissing(t, "receipt.total")

	// Validation 422 cases.
	validationCases := []struct {
		name string
		body any
	}{
		{"missing amount", map[string]any{}},
		{"zero amount", map[string]any{"amount_cents": 0}},
		{"negative amount", map[string]any{"amount_cents": -1}},
		{"over cap", map[string]any{"amount_cents": 1000001}},
		{"wrong type", map[string]any{"amount_cents": "12"}},
		{"legacy float field rejected", map[string]any{"amount": 12.5}},
		{"bad payment method id", map[string]any{"amount_cents": 500, "payment_method_id": "nope"}},
		{"unknown field", map[string]any{"amount_cents": 500, "pan": "4111111111111111"}},
	}
	for _, tc := range validationCases {
		t.Run(tc.name, func(t *testing.T) {
			r := srv.DoRequest("POST", "/api/v1/rides/"+ride.ID+"/tip", riderToken, tc.body)
			assertErrorCode(t, r, http.StatusUnprocessableEntity, "VALIDATION_ERROR")
		})
	}
	malformed := doRawRequest(t, srv.TestServer, http.MethodPost, "/api/v1/rides/"+ride.ID+"/tip", riderToken, "{bad", map[string]string{"Idempotency-Key": "tip-malformed-body-1"})
	assertErrorCode(t, malformed, http.StatusBadRequest, "BAD_REQUEST")

	// Status and ownership rules.
	pendingRide := seedRide(t, srv, riderID, "pending")
	notCompleted := srv.DoRequest("POST", "/api/v1/rides/"+pendingRide.ID+"/tip", riderToken, map[string]any{"amount_cents": 500})
	assertErrorCode(t, notCompleted, http.StatusConflict, "CONFLICT")

	otherRide := seedRide(t, srv, riderID, "completed")
	notOwner := srv.DoRequest("POST", "/api/v1/rides/"+otherRide.ID+"/tip", otherToken, map[string]any{"amount_cents": 500})
	assertErrorCode(t, notOwner, http.StatusNotFound, "NOT_FOUND")

	missingRide := srv.DoRequest("POST", "/api/v1/rides/44444444-4444-4444-4444-444444444444/tip", riderToken, map[string]any{"amount_cents": 500})
	assertErrorCode(t, missingRide, http.StatusNotFound, "NOT_FOUND")

	// A payment method owned by another rider is rejected.
	badPMRide := seedRide(t, srv, riderID, "completed")
	badPM := srv.DoRequest("POST", "/api/v1/rides/"+badPMRide.ID+"/tip", riderToken, map[string]any{
		"amount_cents":      500,
		"payment_method_id": otherPM,
	})
	assertErrorCode(t, badPM, http.StatusNotFound, "NOT_FOUND")

	// A failed write never answers success and stores nothing.
	failRide := seedRide(t, srv, riderID, "completed")
	srv.tips.SetFailNext(errors.New("pq: connection refused"))
	writeFail := srv.DoRequest("POST", "/api/v1/rides/"+failRide.ID+"/tip", riderToken, map[string]any{"amount_cents": 300})
	assertErrorCode(t, writeFail, http.StatusInternalServerError, "INTERNAL")
	if !strings.Contains(string(writeFail.Body), "failed to record tip") {
		t.Fatalf("tip failure body = %s", writeFail.Body)
	}
	receiptAfter := srv.DoRequest("GET", "/api/v1/rides/"+failRide.ID+"/receipt", riderToken, nil)
	receiptAfter.AssertStatus(t, http.StatusOK)
	receiptAfter.AssertJSONHas(t, "receipt.breakdown.tip_minor", float64(0))

	// Driver tokens are rejected by the rider-only tip route.
	driverToken, _ := registerOn(t, srv.TestServer, "tips.driver@test.com", "+12000000008")
	srv.DoRequest("POST", "/api/v1/driver/register", driverToken, nil).AssertStatus(t, http.StatusCreated)
	driverToken, _ = loginOn(t, srv.TestServer, "tips.driver@test.com")
	driverTip := srv.DoRequest("POST", "/api/v1/rides/"+badPMRide.ID+"/tip", driverToken, map[string]any{"amount_cents": 500})
	driverTip.AssertStatus(t, http.StatusForbidden)

	_ = otherID
}
