package tests

import (
	"errors"
	"net/http"
	"strings"
	"testing"

	"ride-hailing-api/internal/config"
	"ride-hailing-api/internal/features"
	"ride-hailing-api/internal/model"
	"ride-hailing-api/internal/repository"
	"ride-hailing-api/internal/router"
	"ride-hailing-api/tests/testutil"
)

func TestVersionEndpointExposesGlobalFeatureFlags(t *testing.T) {
	flags := features.NewFlags(config.FeatureFlags{})
	srv := newRiderServicesFixtureWithOptions(t, router.WithFeatureFlags(flags))

	resp := srv.DoRequest("GET", "/api/v1/version", "", nil)
	resp.AssertStatus(t, http.StatusOK)
	resp.AssertJSONHas(t, "version", "0.1.0")
	resp.AssertJSONHas(t, "features.tips.enabled", false)
	resp.AssertJSONHas(t, "features.pgrouting.enabled", false)
	resp.AssertJSONHas(t, "features.promotions.enabled", false)
	resp.AssertJSONHas(t, "features.arrival_geofence.enabled", false)

	// Feature flags are global-only; a region_id query parameter is ignored.
	withRegion := srv.DoRequest("GET", "/api/v1/version?region_id=cr-sj", "", nil)
	withRegion.AssertStatus(t, http.StatusOK)
	withRegion.AssertJSONHas(t, "features.tips.enabled", false)
	withRegion.AssertJSONHas(t, "features.promotions.enabled", false)
	withRegion.AssertJSONHas(t, "features.arrival_geofence.enabled", false)
}

func TestVersionEndpointReportsGlobalEnabledFlags(t *testing.T) {
	flags := features.NewFlags(config.FeatureFlags{
		TipsEnabled:            true,
		PGRoutingEnabled:       true,
		PromotionsEnabled:      true,
		ArrivalGeofenceEnabled: true,
	})
	srv := newRiderServicesFixtureWithOptions(t, router.WithFeatureFlags(flags))

	resp := srv.DoRequest("GET", "/api/v1/version?region_id=cr-sj", "", nil)
	resp.AssertStatus(t, http.StatusOK)
	resp.AssertJSONHas(t, "features.tips.enabled", true)
	resp.AssertJSONHas(t, "features.pgrouting.enabled", true)
	resp.AssertJSONHas(t, "features.promotions.enabled", true)
	resp.AssertJSONHas(t, "features.arrival_geofence.enabled", true)
}

func seedCompletedRideWithRegion(t *testing.T, srv *riderServicesFixture, riderID, regionID string) *model.Ride {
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
	if regionID != "" {
		region := regionID
		ride.FareRegionID = &region
	}
	if err := srv.RideRepo.CreateRide(ride); err != nil {
		t.Fatalf("seed ride: %v", err)
	}
	testutil.SeedRideBreakdown(srv.FareRepo, ride)
	if err := srv.RideRepo.UpdateRideStatus(ride.ID, "completed", nil); err != nil {
		t.Fatalf("complete ride: %v", err)
	}
	return ride
}

func TestTipsDisabledReturns404BeforeAnyWrite(t *testing.T) {
	flags := features.NewFlags(config.FeatureFlags{TipsEnabled: false})
	srv := newRiderServicesFixtureWithOptions(t, router.WithFeatureFlags(flags))
	token, riderID := srv.register(t, "flags.tips.off@test.com", "+12000002001")

	ride := seedCompletedRideWithRegion(t, srv, riderID, "")
	resp := srv.DoRequest("POST", "/api/v1/rides/"+ride.ID+"/tip", token, map[string]any{"amount_cents": 500})
	assertErrorCode(t, resp, http.StatusNotFound, "NOT_FOUND")
	if _, err := srv.tips.FindTipByRideID(ride.ID); !errors.Is(err, repository.ErrNotFound) {
		t.Fatalf("disabled tips wrote a tip or returned unexpected error: %v", err)
	}
}

func TestTipsGlobalOnAllowsAnyRideRegion(t *testing.T) {
	flags := features.NewFlags(config.FeatureFlags{TipsEnabled: true})
	srv := newRiderServicesFixtureWithOptions(t, router.WithFeatureFlags(flags))
	token, riderID := srv.register(t, "flags.tips.on@test.com", "+12000002002")

	ride := seedCompletedRideWithRegion(t, srv, riderID, "cr-sj")
	resp := srv.DoRequest("POST", "/api/v1/rides/"+ride.ID+"/tip", token, map[string]any{"amount_cents": 500})
	resp.AssertStatus(t, http.StatusCreated)
	resp.AssertJSONHas(t, "tip.ride_id", ride.ID)
	resp.AssertJSONHas(t, "tip.amount_cents", float64(500))
}

func newPromotionsFeatureFixture(t *testing.T, flags features.Resolver) *riderServicesFixture {
	t.Helper()
	promotions := testutil.NewMockPromotionRepo()
	srv := newRiderServicesFixtureWithOptions(t,
		router.WithFeatureFlags(flags),
		router.WithPromotionRepository(promotions),
	)
	srv.PromotionsRepo = promotions
	return srv
}

func TestPromotionsDisabledByDefaultReturns404BeforeAnyWrite(t *testing.T) {
	flags := features.NewFlags(config.FeatureFlags{})
	srv := newPromotionsFeatureFixture(t, flags)
	token, _ := srv.register(t, "flags.promotions.off@test.com", "+12000002101")
	seedPromotion(srv.TestServer, nil)

	list := srv.DoRequest("GET", "/api/v1/promotions?region_id=cr-sj", token, nil)
	assertErrorCode(t, list, http.StatusNotFound, "NOT_FOUND")
	if !strings.Contains(string(list.Body), "promotions are not available") {
		t.Fatalf("disabled promotions list body = %s", list.Body)
	}
	apply := srv.DoRequest("POST", "/api/v1/promotions/apply", token, map[string]any{
		"code": "WELCOME5", "region_id": "cr-sj", "currency": "USD", "fare_cents": 1000,
	})
	assertErrorCode(t, apply, http.StatusNotFound, "NOT_FOUND")
	if !strings.Contains(string(apply.Body), "promotions are not available") {
		t.Fatalf("disabled promotions apply body = %s", apply.Body)
	}
}

func TestPromotionsGlobalOnAllowsEveryRegion(t *testing.T) {
	flags := features.NewFlags(config.FeatureFlags{PromotionsEnabled: true})
	srv := newPromotionsFeatureFixture(t, flags)
	token, _ := srv.register(t, "flags.promotions.on@test.com", "+12000002102")
	seedPromotion(srv.TestServer, nil)

	list := srv.DoRequest("GET", "/api/v1/promotions?region_id=cr-sj", token, nil)
	list.AssertStatus(t, http.StatusOK)
	if !strings.Contains(string(list.Body), "WELCOME5") {
		t.Fatalf("promotions list body = %s", list.Body)
	}
	apply := srv.DoRequest("POST", "/api/v1/promotions/apply", token, map[string]any{
		"code": "WELCOME5", "region_id": "cr-sj", "currency": "USD", "fare_cents": 1000,
	})
	apply.AssertStatus(t, http.StatusOK)
	apply.AssertJSONHas(t, "redeemed", false)
	apply.AssertJSONHas(t, "discount_cents", float64(500))
	apply.AssertJSONHas(t, "final_fare_cents", float64(500))
}

func TestAdminPromotionsFeatureGateAndNoRegionOverrides(t *testing.T) {
	off := newAdminOpsFixture(t, router.WithFeatureFlags(features.NewFlags(config.FeatureFlags{})))
	adminToken := mintRoleToken(t, off.Config.JWTSecret, "admin-promo-off", "admin")
	resp := off.DoRequest("GET", "/api/v1/admin/promotions", adminToken, nil)
	assertErrorCode(t, resp, http.StatusNotFound, "NOT_FOUND")
	// Per-region feature override routes are removed (global-only flags now).
	override := off.DoRequest("PUT", "/api/v1/admin/features/promotions/regions/cr-sj", adminToken,
		map[string]any{"enabled": true, "reason": "global-only test"})
	override.AssertStatus(t, http.StatusNotFound)

	on := newAdminOpsFixture(t, router.WithFeatureFlags(features.NewFlags(config.FeatureFlags{PromotionsEnabled: true})))
	adminToken = mintRoleToken(t, on.Config.JWTSecret, "admin-promo-on", "admin")
	resp = on.DoRequest("GET", "/api/v1/admin/promotions", adminToken, nil)
	resp.AssertStatus(t, http.StatusOK)
}
