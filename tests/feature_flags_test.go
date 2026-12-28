package tests

import (
	"errors"
	"net/http"
	"testing"

	"ride-hailing-api/internal/config"
	"ride-hailing-api/internal/features"
	"ride-hailing-api/internal/model"
	"ride-hailing-api/internal/repository"
	"ride-hailing-api/internal/router"
)

func TestVersionEndpointExposesFeatureFlags(t *testing.T) {
	flags := features.NewInMemoryFlags(config.FeatureFlags{}, map[string]map[string]bool{
		features.FeatureTips:      {"cr-sj": true},
		features.FeaturePGRouting: {"cr-sj": false},
	})
	srv := newRiderServicesFixtureWithOptions(t, router.WithFeatureFlags(flags))

	resp := srv.DoRequest("GET", "/api/v1/version", "", nil)
	resp.AssertStatus(t, http.StatusOK)
	resp.AssertJSONHas(t, "version", "0.1.0")
	resp.AssertJSONHas(t, "features.tips.enabled", false)
	resp.AssertJSONHas(t, "features.tips.regions.cr-sj", true)
	resp.AssertJSONHas(t, "features.pgrouting.enabled", false)
	resp.AssertJSONHas(t, "features.pgrouting.regions.cr-sj", false)

	// Public route with ?region_id= also reports the resolved value.
	withRegion := srv.DoRequest("GET", "/api/v1/version?region_id=cr-sj", "", nil)
	withRegion.AssertStatus(t, http.StatusOK)
	withRegion.AssertJSONHas(t, "features.tips.region_id", "cr-sj")
	withRegion.AssertJSONHas(t, "features.tips.region_enabled", true)
	withRegion.AssertJSONHas(t, "features.pgrouting.region_enabled", false)
}

func TestVersionEndpointReportsGlobalDefaultsAndRegionDisableOverride(t *testing.T) {
	flags := features.NewInMemoryFlags(config.FeatureFlags{TipsEnabled: true, PGRoutingEnabled: true}, map[string]map[string]bool{
		features.FeatureTips: {"cr-sj": false},
	})
	srv := newRiderServicesFixtureWithOptions(t, router.WithFeatureFlags(flags))

	resp := srv.DoRequest("GET", "/api/v1/version?region_id=cr-sj", "", nil)
	resp.AssertStatus(t, http.StatusOK)
	resp.AssertJSONHas(t, "features.tips.enabled", true)
	resp.AssertJSONHas(t, "features.tips.regions.cr-sj", false)
	resp.AssertJSONHas(t, "features.tips.region_enabled", false)
	resp.AssertJSONHas(t, "features.pgrouting.enabled", true)
	resp.AssertJSONHas(t, "features.pgrouting.region_enabled", true)
}

func seedCompletedRideWithRegion(t *testing.T, srv *riderServicesFixture, riderID, regionID string) *model.Ride {
	t.Helper()
	currency := "USD"
	ride := &model.Ride{
		RiderID:      riderID,
		PickupLat:    40.71,
		PickupLng:    -74.01,
		DropoffLat:   40.72,
		DropoffLng:   -74.02,
		FareCurrency: &currency,
		TotalFare:    12.5,
	}
	if regionID != "" {
		region := regionID
		ride.FareRegionID = &region
	}
	if err := srv.RideRepo.CreateRide(ride); err != nil {
		t.Fatalf("seed ride: %v", err)
	}
	if err := srv.RideRepo.UpdateRideStatus(ride.ID, "completed", nil); err != nil {
		t.Fatalf("complete ride: %v", err)
	}
	return ride
}

func TestTipsDisabledReturns404BeforeAnyWrite(t *testing.T) {
	flags := features.NewInMemoryFlags(config.FeatureFlags{TipsEnabled: false}, nil)
	srv := newRiderServicesFixtureWithOptions(t, router.WithFeatureFlags(flags))
	token, riderID := srv.register(t, "flags.tips.off@test.com", "+12000002001")

	ride := seedCompletedRideWithRegion(t, srv, riderID, "")
	resp := srv.DoRequest("POST", "/api/v1/rides/"+ride.ID+"/tip", token, map[string]any{"amount": 5})
	assertErrorCode(t, resp, http.StatusNotFound, "NOT_FOUND")
	if _, err := srv.tips.FindTipByRideID(ride.ID); !errors.Is(err, repository.ErrNotFound) {
		t.Fatalf("disabled tips wrote a tip or returned unexpected error: %v", err)
	}
}

func TestTipsRegionOverrideTrueWhileGlobalOff(t *testing.T) {
	flags := features.NewInMemoryFlags(config.FeatureFlags{TipsEnabled: false}, map[string]map[string]bool{
		features.FeatureTips: {"cr-sj": true},
	})
	srv := newRiderServicesFixtureWithOptions(t, router.WithFeatureFlags(flags))
	token, riderID := srv.register(t, "flags.tips.region-on@test.com", "+12000002002")

	ride := seedCompletedRideWithRegion(t, srv, riderID, "cr-sj")
	resp := srv.DoRequest("POST", "/api/v1/rides/"+ride.ID+"/tip", token, map[string]any{"amount": 5})
	resp.AssertStatus(t, http.StatusCreated)
	resp.AssertJSONHas(t, "tip.ride_id", ride.ID)
}

func TestTipsRegionOverrideFalseWhileGlobalOn(t *testing.T) {
	flags := features.NewInMemoryFlags(config.FeatureFlags{TipsEnabled: true}, map[string]map[string]bool{
		features.FeatureTips: {"cr-sj": false},
	})
	srv := newRiderServicesFixtureWithOptions(t, router.WithFeatureFlags(flags))
	token, riderID := srv.register(t, "flags.tips.region-off@test.com", "+12000002003")

	ride := seedCompletedRideWithRegion(t, srv, riderID, "cr-sj")
	resp := srv.DoRequest("POST", "/api/v1/rides/"+ride.ID+"/tip", token, map[string]any{"amount": 5})
	assertErrorCode(t, resp, http.StatusNotFound, "NOT_FOUND")
	if _, err := srv.tips.FindTipByRideID(ride.ID); !errors.Is(err, repository.ErrNotFound) {
		t.Fatalf("disabled tips wrote a tip or returned unexpected error: %v", err)
	}
}
