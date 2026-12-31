package tests

import (
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"ride-hailing-api/internal/config"
	"ride-hailing-api/internal/model"
	"ride-hailing-api/internal/router"
	"ride-hailing-api/tests/testutil"
)

type authzPaymentFixture struct {
	*testutil.TestServer
	payments *testutil.MockPaymentMethodRepo
	tips     *testutil.MockTipRepo
}

func newAuthzPaymentFixture(t *testing.T) *authzPaymentFixture {
	t.Helper()
	cfg := config.Load()
	cfg.RateLimitRegister = 9999
	cfg.RateLimitLogin = 9999
	cfg.RateLimitGeneral = 99999
	cfg.RateLimitRide = 99999
	// Tips are opt-in and default off; this fixture exercises the enabled path.
	cfg.Features.TipsEnabled = true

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
	rideRepo.SetPaymentMethodRepository(payments)
	rideRepo.SetActiveAttemptChecker(attempts.HasActiveAttempt)
	payments.SetInUseChecker(func(id string) bool {
		return rideRepo.PaymentMethodInUse(id) || attempts.HasActiveAttemptForMethod(id)
	})
	preferences := testutil.NewMockPreferencesRepo()
	tips := testutil.NewMockTipRepo(rideRepo, payments)
	fareRepo := testutil.NewMockFareRepo()

	r := router.SetupWithRepos(cfg, userRepo, rideRepo, geoRepo, navRepo, placesRepo, nil,
		router.WithDeviceTokenRepository(deviceRepo),
		router.WithFeedbackRepository(feedbackRepo),
		router.WithFareRepository(fareRepo),
		router.WithEarningsRepository(earningsRepo),
		router.WithPaymentMethodRepository(payments),
		router.WithPaymentAttemptRepository(attempts),
		router.WithPreferencesRepository(preferences),
		router.WithTipRepository(tips),
	)
	srv := &testutil.TestServer{
		Server:       httptest.NewServer(r),
		Config:       cfg,
		AuthTokens:   make(map[string]string),
		UserRepo:     userRepo,
		RideRepo:     rideRepo,
		GeoRepo:      geoRepo,
		PlacesRepo:   placesRepo,
		DeviceRepo:   deviceRepo,
		FeedbackRepo: feedbackRepo,
		EarningsRepo: earningsRepo,
		FareRepo:     fareRepo,
	}
	t.Cleanup(srv.Close)
	return &authzPaymentFixture{
		TestServer: srv,
		payments:   payments,
		tips:       tips,
	}
}

func authzRegisterUser(t *testing.T, srv *testutil.TestServer, email, phone string) (string, string) {
	t.Helper()
	resp := srv.DoRequest("POST", "/api/v1/auth/register", "", map[string]string{
		"email":    email,
		"phone":    phone,
		"password": "SecurePass1",
	})
	resp.AssertStatus(t, http.StatusCreated)
	return authzLoginUser(t, srv, email)
}

func authzLoginUser(t *testing.T, srv *testutil.TestServer, email string) (string, string) {
	t.Helper()
	resp := srv.DoRequest("POST", "/api/v1/auth/login", "", map[string]string{
		"email":    email,
		"password": "SecurePass1",
	})
	resp.AssertStatus(t, http.StatusOK)
	var out struct {
		AccessToken string `json:"access_token"`
		User        struct {
			ID string `json:"id"`
		} `json:"user"`
	}
	testutil.ParseJSON(t, resp.Body, &out)
	if out.AccessToken == "" || out.User.ID == "" {
		t.Fatalf("login response missing token/user id: %s", resp.Body)
	}
	return out.AccessToken, out.User.ID
}

func authzRegisterDriver(t *testing.T, srv *testutil.TestServer, email, phone string) (string, string) {
	t.Helper()
	token, _ := authzRegisterUser(t, srv, email, phone)
	srv.DoRequest("POST", "/api/v1/driver/register", token, nil).AssertStatus(t, http.StatusCreated)
	return authzLoginUser(t, srv, email)
}

func authzSeedRide(t *testing.T, srv *testutil.TestServer, riderID, status string) *model.Ride {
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

func authzCreatePaymentMethod(t *testing.T, srv *testutil.TestServer, token string) string {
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

func authzAssertErrorCode(t *testing.T, resp *testutil.TestResponse, status int, code string) {
	t.Helper()
	resp.AssertStatus(t, status)
	resp.AssertJSONHas(t, "error.code", code)
}

func TestAuthzTipObjectAuthorization(t *testing.T) {
	srv := newAuthzPaymentFixture(t)
	ownerToken, ownerID := authzRegisterUser(t, srv.TestServer, "authz.tip.owner@test.com", "+12000001001")
	otherToken, _ := authzRegisterUser(t, srv.TestServer, "authz.tip.other@test.com", "+12000001002")
	driverToken, _ := authzRegisterDriver(t, srv.TestServer, "authz.tip.driver@test.com", "+12000001003")

	completedRide := authzSeedRide(t, srv.TestServer, ownerID, "completed")
	allowed := srv.DoRequest("POST", "/api/v1/rides/"+completedRide.ID+"/tip", ownerToken, map[string]any{"amount_cents": 500})
	allowed.AssertStatus(t, http.StatusCreated)
	allowed.AssertJSONHas(t, "tip.ride_id", completedRide.ID)
	allowed.AssertJSONHas(t, "tip.amount_cents", float64(500))
	allowed.AssertJSONHas(t, "tip.currency", "USD")

	foreignRide := authzSeedRide(t, srv.TestServer, ownerID, "completed")
	foreign := srv.DoRequest("POST", "/api/v1/rides/"+foreignRide.ID+"/tip", otherToken, map[string]any{"amount_cents": 500})
	authzAssertErrorCode(t, foreign, http.StatusNotFound, "NOT_FOUND")

	pendingRide := authzSeedRide(t, srv.TestServer, ownerID, "pending")
	notCompleted := srv.DoRequest("POST", "/api/v1/rides/"+pendingRide.ID+"/tip", ownerToken, map[string]any{"amount_cents": 500})
	authzAssertErrorCode(t, notCompleted, http.StatusConflict, "CONFLICT")

	driverRide := authzSeedRide(t, srv.TestServer, ownerID, "completed")
	driverBlocked := srv.DoRequest("POST", "/api/v1/rides/"+driverRide.ID+"/tip", driverToken, map[string]any{"amount_cents": 500})
	authzAssertErrorCode(t, driverBlocked, http.StatusForbidden, "FORBIDDEN")

	missing := srv.DoRequest("POST", "/api/v1/rides/44444444-4444-4444-4444-444444444444/tip", ownerToken, map[string]any{"amount_cents": 500})
	authzAssertErrorCode(t, missing, http.StatusNotFound, "NOT_FOUND")
}

func TestAuthzPaymentMethodDeleteAuthorization(t *testing.T) {
	srv := newAuthzPaymentFixture(t)
	ownerToken, _ := authzRegisterUser(t, srv.TestServer, "authz.pm.owner@test.com", "+12000001004")
	foreignToken, _ := authzRegisterUser(t, srv.TestServer, "authz.pm.foreign@test.com", "+12000001005")

	pmID := authzCreatePaymentMethod(t, srv.TestServer, ownerToken)

	foreignDelete := srv.DoRequest("DELETE", "/api/v1/rider/payment-methods/"+pmID, foreignToken, nil)
	authzAssertErrorCode(t, foreignDelete, http.StatusNotFound, "NOT_FOUND")

	unknownDelete := srv.DoRequest("DELETE", "/api/v1/rider/payment-methods/33333333-3333-3333-3333-333333333333", ownerToken, nil)
	authzAssertErrorCode(t, unknownDelete, http.StatusNotFound, "NOT_FOUND")

	list := srv.DoRequest("GET", "/api/v1/rider/payment-methods", ownerToken, nil)
	list.AssertStatus(t, http.StatusOK)
	list.AssertJSONHas(t, "payment_methods.0.id", pmID)

	ownerDelete := srv.DoRequest("DELETE", "/api/v1/rider/payment-methods/"+pmID, ownerToken, nil)
	ownerDelete.AssertStatus(t, http.StatusOK)
	ownerDelete.AssertJSONHas(t, "message", "payment method deleted")
}
