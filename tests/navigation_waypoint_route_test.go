package tests

import (
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"

	"ride-hailing-api/internal/config"
	"ride-hailing-api/internal/repository"
	"ride-hailing-api/internal/router"
	"ride-hailing-api/internal/routing"
	"ride-hailing-api/tests/testutil"
)

type waypointRouteResponse struct {
	Polyline []struct {
		Lat float64 `json:"lat"`
		Lng float64 `json:"lng"`
	} `json:"polyline"`
	TotalDistanceM   float64 `json:"total_distance_m"`
	TotalDurationS   float64 `json:"total_duration_s"`
	TotalAscentM     float64 `json:"total_ascent_m"`
	TotalDescentM    float64 `json:"total_descent_m"`
	ElevationAware   bool    `json:"elevation_aware"`
	IsEstimate       bool    `json:"is_estimate"`
	SnappedWaypoints []struct {
		RawLat     float64  `json:"raw_lat"`
		RawLng     float64  `json:"raw_lng"`
		SnappedLat *float64 `json:"snapped_lat"`
		SnappedLng *float64 `json:"snapped_lng"`
	} `json:"snapped_waypoints"`
}

func decodeWaypointRoute(t *testing.T, body []byte) waypointRouteResponse {
	t.Helper()
	var out waypointRouteResponse
	if err := json.Unmarshal(body, &out); err != nil {
		t.Fatalf("decode route response: %v (body=%s)", err, body)
	}
	return out
}

func waypointStart() (float64, float64, float64, float64) {
	return 40.7128, -74.0060, 40.7580, -73.9855
}

func waypointRouteBody(stops []map[string]interface{}) map[string]interface{} {
	return estimateBody(stops)
}

func assertPolylineVisitsWaypoints(t *testing.T, got waypointRouteResponse, want [][2]float64) {
	t.Helper()
	pos := 0
	for _, w := range want {
		found := false
		for pos < len(got.Polyline) {
			p := got.Polyline[pos]
			pos++
			if p.Lat == w[0] && p.Lng == w[1] {
				found = true
				break
			}
		}
		if !found {
			t.Fatalf("polyline %+v does not pass through waypoint (%v,%v) in visit order", got.Polyline, w[0], w[1])
		}
	}
}

// TestNavigationWaypointRouteMultiStop is the feature contract: one POST with
// an ordered stop list returns the existing route shape (no legs[]) over the
// whole itinerary in visit order (polyline through each waypoint, additive
// snapped_waypoints), with no-store.
func TestNavigationWaypointRouteMultiStop(t *testing.T) {
	token := registerAndLogin(t, "rider.wp.route@test.com", "+18005550101")
	pLat, pLng, dLat, dLng := waypointStart()
	stops := []map[string]interface{}{
		{"lat": 9.935, "lng": -84.077},
		{"lat": 9.938, "lng": -84.070},
	}

	resp := ts.DoRequest("POST", "/api/v1/navigation/route", token, waypointRouteBody(stops))
	resp.AssertStatus(t, http.StatusOK)
	if got := resp.Header.Get("Cache-Control"); got != "no-store" {
		t.Fatalf("Cache-Control = %q, want no-store", got)
	}
	if got := resp.Header.Get("ETag"); got != "" {
		t.Fatalf("ETag = %q, want none on a no-store read-only route", got)
	}

	route := decodeWaypointRoute(t, resp.Body)
	if route.IsEstimate {
		t.Fatal("a covered mock itinerary must not be flagged is_estimate")
	}
	// Three 5000 m mock legs.
	if route.TotalDistanceM != 15000 || route.TotalDurationS != float64(3*(5000/11)) {
		t.Fatalf("totals = %.0f m / %.0f s, want 15000 m / %d s", route.TotalDistanceM, route.TotalDurationS, 3*(5000/11))
	}
	if route.TotalAscentM != 0 || route.TotalDescentM != 0 || route.ElevationAware {
		t.Fatalf("elevation fields = %v/%v/%v, want 0/0/false", route.TotalAscentM, route.TotalDescentM, route.ElevationAware)
	}
	assertPolylineVisitsWaypoints(t, route, [][2]float64{
		{pLat, pLng},
		{9.935, -84.077},
		{9.938, -84.070},
		{dLat, dLng},
	})
	if len(route.SnappedWaypoints) != 4 {
		t.Fatalf("snapped_waypoints = %+v, want pickup, two stops, dropoff in order", route.SnappedWaypoints)
	}
	wantWaypoints := [][2]float64{
		{pLat, pLng}, {9.935, -84.077}, {9.938, -84.070}, {dLat, dLng},
	}
	for i, want := range wantWaypoints {
		wp := route.SnappedWaypoints[i]
		if wp.RawLat != want[0] || wp.RawLng != want[1] {
			t.Errorf("snapped_waypoints[%d] raw = (%v,%v), want (%v,%v)", i, wp.RawLat, wp.RawLng, want[0], want[1])
		}
		if wp.SnappedLat == nil || wp.SnappedLng == nil || *wp.SnappedLat != wp.RawLat || *wp.SnappedLng != wp.RawLng {
			t.Errorf("snapped_waypoints[%d] = %+v, want mock identity snap equal to raw", i, wp)
		}
	}

	// Response carries the existing route fields only: never legs[].
	var raw map[string]json.RawMessage
	if err := json.Unmarshal(resp.Body, &raw); err != nil {
		t.Fatalf("decode raw route: %v", err)
	}
	if _, ok := raw["legs"]; ok {
		t.Fatalf("route response must not expose legs[]: %s", resp.Body)
	}
	for _, key := range []string{"polyline", "total_distance_m", "total_duration_s", "total_ascent_m", "total_descent_m", "elevation_aware", "is_estimate", "snapped_waypoints"} {
		if _, ok := raw[key]; !ok {
			t.Errorf("route response missing %q: %s", key, resp.Body)
		}
	}
	if len(raw) != 8 {
		t.Errorf("route response has %d keys, want the 7 existing route fields plus additive snapped_waypoints: %s", len(raw), resp.Body)
	}
}

// Zero stops through POST must be byte-for-byte equivalent in shape/values to
// the legacy GET two-point route.
func TestNavigationWaypointRouteZeroStopsMatchesGET(t *testing.T) {
	token := registerAndLogin(t, "rider.wp.zero@test.com", "+18005550102")
	pLat, pLng, dLat, dLng := waypointStart()

	getResp := ts.DoRequest("GET", fmt.Sprintf(
		"/api/v1/navigation/route?from_lat=%f&from_lng=%f&to_lat=%f&to_lng=%f",
		pLat, pLng, dLat, dLng), token, nil)
	getResp.AssertStatus(t, http.StatusOK)
	getRoute := decodeWaypointRoute(t, getResp.Body)

	postResp := ts.DoRequest("POST", "/api/v1/navigation/route", token, waypointRouteBody(nil))
	postResp.AssertStatus(t, http.StatusOK)
	postRoute := decodeWaypointRoute(t, postResp.Body)
	if !reflect.DeepEqual(getRoute, postRoute) {
		t.Fatalf("zero-stop POST differs from GET:\n GET  = %+v\n POST = %+v", getRoute, postRoute)
	}
}

// POST /navigation/route shares the exact coordinate/stops validation and cap
// of POST /rides and POST /estimates/price: malformed JSON 400, invalid
// coordinates/stops/cap 422, unauthenticated 401, and no Idempotency-Key
// required for this read-only route.
func TestNavigationWaypointRouteValidation(t *testing.T) {
	token := registerAndLogin(t, "rider.wp.val@test.com", "+18005550103")

	t.Run("requires bearer auth", func(t *testing.T) {
		resp := ts.DoRequest("POST", "/api/v1/navigation/route", "", waypointRouteBody(nil))
		resp.AssertStatus(t, http.StatusUnauthorized)
	})

	t.Run("malformed JSON is 400", func(t *testing.T) {
		resp := ts.DoRequest("POST", "/api/v1/navigation/route", token, "not an object")
		resp.AssertStatus(t, http.StatusBadRequest)
		if code := decodeErrorBody(t, resp.Body).Error.Code; code != "BAD_REQUEST" {
			t.Errorf("code = %q, want BAD_REQUEST", code)
		}
	})

	t.Run("missing coordinate is 422", func(t *testing.T) {
		body := waypointRouteBody(nil)
		delete(body, "pickup_lat")
		resp := ts.DoRequest("POST", "/api/v1/navigation/route", token, body)
		resp.AssertStatus(t, http.StatusUnprocessableEntity)
	})

	t.Run("out-of-range coordinate is 422", func(t *testing.T) {
		body := waypointRouteBody(nil)
		body["dropoff_lat"] = 999.0
		resp := ts.DoRequest("POST", "/api/v1/navigation/route", token, body)
		resp.AssertStatus(t, http.StatusUnprocessableEntity)
		if code := decodeErrorBody(t, resp.Body).Error.Code; code != "VALIDATION_ERROR" {
			t.Errorf("code = %q, want VALIDATION_ERROR", code)
		}
	})

	t.Run("missing stop coordinate is 422 naming the stop", func(t *testing.T) {
		body := waypointRouteBody([]map[string]interface{}{{"lng": -74.0}})
		resp := ts.DoRequest("POST", "/api/v1/navigation/route", token, body)
		resp.AssertStatus(t, http.StatusUnprocessableEntity)
		if msg := decodeErrorBody(t, resp.Body).Error.Message; msg != "Invalid Latitude in stop 1" {
			t.Errorf("message = %q, want the stop-naming sentence", msg)
		}
	})

	t.Run("out-of-range stop is 422", func(t *testing.T) {
		body := waypointRouteBody([]map[string]interface{}{{"lat": 91.0, "lng": -74.0}})
		resp := ts.DoRequest("POST", "/api/v1/navigation/route", token, body)
		resp.AssertStatus(t, http.StatusUnprocessableEntity)
		if msg := decodeErrorBody(t, resp.Body).Error.Message; !strings.Contains(msg, "stop 1: latitude out of range") {
			t.Errorf("message = %q, want latitude out of range", msg)
		}
	})

	t.Run("client destination stop is rejected 422", func(t *testing.T) {
		body := waypointRouteBody([]map[string]interface{}{{"kind": "destination", "lat": 40.72, "lng": -74.0}})
		resp := ts.DoRequest("POST", "/api/v1/navigation/route", token, body)
		resp.AssertStatus(t, http.StatusUnprocessableEntity)
		if msg := decodeErrorBody(t, resp.Body).Error.Message; !strings.Contains(msg, "final destination") {
			t.Errorf("message = %q, want destination-sentinel rejection", msg)
		}
	})

	t.Run("above shared stop cap is 422", func(t *testing.T) {
		resp := ts.DoRequest("POST", "/api/v1/navigation/route", token, waypointRouteBody(nStops(9)))
		resp.AssertStatus(t, http.StatusUnprocessableEntity)
		got := decodeErrorBody(t, resp.Body)
		if got.Error.Code != "VALIDATION_ERROR" || got.Error.Message != "a trip can have at most 8 stops" {
			t.Errorf("error = %+v, want VALIDATION_ERROR / cap sentence", got.Error)
		}
	})

	t.Run("at shared stop cap succeeds", func(t *testing.T) {
		resp := ts.DoRequest("POST", "/api/v1/navigation/route", token, waypointRouteBody(nStops(8)))
		resp.AssertStatus(t, http.StatusOK)
	})
}

// A hard leg failure stays 500 INTERNAL with the generic public sentence; the
// detailed cause (leg/region/vertex/DB) stays only in the server log.
func TestNavigationWaypointRouteHardFailureIsGeneric500(t *testing.T) {
	srv := testutil.NewTestServerWithNav(t, testutil.NewFailingNavigationRepo(
		errors.New("pq: road network query failed")))
	defer srv.Close()

	srv.DoRequest("POST", "/api/v1/auth/register", "", map[string]string{
		"email":    "rider.wp.fail@test.com",
		"phone":    "+18005550104",
		"password": "SecurePass1",
	})
	srv.LoginAsRider("rider.wp.fail@test.com", "SecurePass1")

	resp := srv.DoRequest("POST", "/api/v1/navigation/route", srv.AuthTokens["rider"],
		waypointRouteBody(nStops(2)))
	resp.AssertStatus(t, http.StatusInternalServerError)
	got := decodeErrorBody(t, resp.Body)
	if got.Error.Code != "INTERNAL" || got.Error.Message != "failed to calculate route" {
		t.Fatalf("error = %+v, want INTERNAL / generic route sentence", got.Error)
	}
	for _, leak := range []string{"pq:", "road network query failed", "itinerary leg", "vertex="} {
		if strings.Contains(string(resp.Body), leak) {
			t.Errorf("public body leaks internal cause %q: %s", leak, resp.Body)
		}
	}
}

// Any estimated leg (here an uncovered pin on every leg) collapses the WHOLE
// itinerary to one straight-line estimate: all-straight polyline through every
// waypoint, summed straight-line totals, no elevation, is_estimate=true.
func TestNavigationWaypointRouteUncoveredIsWholeItineraryEstimate(t *testing.T) {
	srv := testutil.NewTestServerWithNav(t, testutil.NewFailingNavigationRepo(
		fmt.Errorf("%w: pin beyond snap radius", repository.ErrPinUncovered)))
	defer srv.Close()

	srv.DoRequest("POST", "/api/v1/auth/register", "", map[string]string{
		"email":    "rider.wp.est@test.com",
		"phone":    "+18005550105",
		"password": "SecurePass1",
	})
	srv.LoginAsRider("rider.wp.est@test.com", "SecurePass1")
	token := srv.AuthTokens["rider"]

	stops := []map[string]interface{}{
		{"lat": 9.935, "lng": -84.077},
		{"lat": 9.938, "lng": -84.070},
	}
	resp := srv.DoRequest("POST", "/api/v1/navigation/route", token, waypointRouteBody(stops))
	resp.AssertStatus(t, http.StatusOK)
	route := decodeWaypointRoute(t, resp.Body)

	if !route.IsEstimate {
		t.Fatal("an uncovered itinerary must be flagged is_estimate")
	}
	if route.TotalAscentM != 0 || route.TotalDescentM != 0 || route.ElevationAware {
		t.Fatalf("estimate elevation = %v/%v/%v, want 0/0/false",
			route.TotalAscentM, route.TotalDescentM, route.ElevationAware)
	}
	pLat, pLng, dLat, dLng := waypointStart()
	waypoints := [][2]float64{
		{pLat, pLng},
		{9.935, -84.077},
		{9.938, -84.070},
		{dLat, dLng},
	}
	if len(route.Polyline) != len(waypoints) {
		t.Fatalf("straight estimate polyline points = %d, want one per waypoint %d: %+v",
			len(route.Polyline), len(waypoints), route.Polyline)
	}
	wantDistance, wantDuration := 0, 0
	for i, p := range route.Polyline {
		if p.Lat != waypoints[i][0] || p.Lng != waypoints[i][1] {
			t.Errorf("polyline[%d] = (%v,%v), want waypoint (%v,%v)", i, p.Lat, p.Lng, waypoints[i][0], waypoints[i][1])
		}
		if i+1 < len(waypoints) {
			leg := int(math.Round(routing.HaversineMeters(
				waypoints[i][0], waypoints[i][1], waypoints[i+1][0], waypoints[i+1][1])))
			wantDistance += leg
			wantDuration += leg / 11
		}
	}
	if int(route.TotalDistanceM) != wantDistance || int(route.TotalDurationS) != wantDuration {
		t.Fatalf("estimate totals = %.0f m / %.0f s, want %d m / %d s",
			route.TotalDistanceM, route.TotalDurationS, wantDistance, wantDuration)
	}

	// Price parity on the same uncovered itinerary: every estimate is an
	// estimate with one leg per consecutive waypoint pair whose sums match the
	// route totals exactly.
	var priced struct {
		Estimates []struct {
			IsEstimate bool `json:"is_estimate"`
			Legs       []struct {
				DistanceM int `json:"distance_m"`
				DurationS int `json:"duration_s"`
			} `json:"legs"`
		} `json:"estimates"`
	}
	priceResp := srv.DoRequest("POST", "/api/v1/estimates/price", token, waypointRouteBody(stops))
	priceResp.AssertStatus(t, http.StatusOK)
	testutil.ParseJSON(t, priceResp.Body, &priced)
	if len(priced.Estimates) != 3 {
		t.Fatalf("estimates = %d, want 3", len(priced.Estimates))
	}
	for i, est := range priced.Estimates {
		if !est.IsEstimate {
			t.Errorf("estimate[%d] must be is_estimate on uncovered itinerary", i)
		}
		if len(est.Legs) != 3 {
			t.Fatalf("estimate[%d] legs = %d, want 3", i, len(est.Legs))
		}
		dist, dur := 0, 0
		for _, leg := range est.Legs {
			dist += leg.DistanceM
			dur += leg.DurationS
		}
		if dist != wantDistance || dur != wantDuration {
			t.Errorf("estimate[%d] legs sum %d m/%d s, route says %d m/%d s", i, dist, dur, wantDistance, wantDuration)
		}
	}
}

// Covered route-vs-price parity: same waypoints yield the same aggregate
// distance/duration and is_estimate on the new route response and every
// estimate class, with one price leg per consecutive waypoint pair.
func TestNavigationWaypointRouteMatchesPriceParity(t *testing.T) {
	token := registerAndLogin(t, "rider.wp.parity@test.com", "+18005550106")
	stops := []map[string]interface{}{
		{"lat": 40.7200, "lng": -74.0000},
		{"lat": 40.7300, "lng": -73.9950},
	}
	body := waypointRouteBody(stops)

	routeResp := ts.DoRequest("POST", "/api/v1/navigation/route", token, body)
	routeResp.AssertStatus(t, http.StatusOK)
	route := decodeWaypointRoute(t, routeResp.Body)

	var priced struct {
		Estimates []struct {
			IsEstimate bool `json:"is_estimate"`
			Legs       []struct {
				DistanceM int `json:"distance_m"`
				DurationS int `json:"duration_s"`
			} `json:"legs"`
		} `json:"estimates"`
	}
	priceResp := ts.DoRequest("POST", "/api/v1/estimates/price", token, body)
	priceResp.AssertStatus(t, http.StatusOK)
	testutil.ParseJSON(t, priceResp.Body, &priced)
	if len(priced.Estimates) != 3 {
		t.Fatalf("estimates = %d, want 3", len(priced.Estimates))
	}
	for i, est := range priced.Estimates {
		if est.IsEstimate != route.IsEstimate {
			t.Errorf("estimate[%d] is_estimate = %v, route = %v", i, est.IsEstimate, route.IsEstimate)
		}
		if len(est.Legs) != len(stops)+1 {
			t.Fatalf("estimate[%d] legs = %d, want %d", i, len(est.Legs), len(stops)+1)
		}
		dist, dur := 0, 0
		for _, leg := range est.Legs {
			dist += leg.DistanceM
			dur += leg.DurationS
		}
		if float64(dist) != route.TotalDistanceM || float64(dur) != route.TotalDurationS {
			t.Errorf("estimate[%d] leg sums = %d m/%d s, route totals = %.0f m/%.0f s",
				i, dist, dur, route.TotalDistanceM, route.TotalDurationS)
		}
	}
}

// countingNavRepo wraps the standard mock and counts repository route calls so
// a test can prove POST /estimates/price composes the itinerary once (not once
// per vehicle class).
type countingNavRepo struct {
	*testutil.MockNavigationRepo
	routeCalls int
}

func (r *countingNavRepo) RouteInRegion(regionID, datasource string, fromLat, fromLng, toLat, toLng float64) ([]repository.RouteResult, error) {
	r.routeCalls++
	return r.MockNavigationRepo.RouteInRegion(regionID, datasource, fromLat, fromLng, toLat, toLng)
}

func (r *countingNavRepo) RouteInRegionEdges(regionID, datasource string, from, to routing.EdgeSnapResult) ([]repository.RouteResult, error) {
	r.routeCalls++
	return r.MockNavigationRepo.RouteInRegionEdges(regionID, datasource, from, to)
}

func newCountingNavServer(t *testing.T, nav repository.NavigationRepository) *testutil.TestServer {
	t.Helper()
	cfg := config.Load()
	cfg.RateLimitRegister = 9999
	cfg.RateLimitLogin = 9999
	cfg.RateLimitGeneral = 9999
	cfg.RateLimitRide = 9999
	cfg.Auth.DevIssueCodes = true
	cfg.Features.PromotionsEnabled = true

	userRepo := testutil.NewMockUserRepo()
	rideRepo := testutil.NewMockRideRepo()
	geoRepo := testutil.NewMockGeoRepo()
	placesRepo := testutil.NewMockPlacesRepo()
	deviceRepo := testutil.NewMockDeviceTokenRepo()
	feedbackRepo := testutil.NewMockFeedbackRepo()
	earningsRepo := testutil.NewMockEarningsRepo()
	promotionsRepo := testutil.NewMockPromotionRepo()
	fareRepo := testutil.NewMockFareRepo()

	r := router.SetupWithRepos(cfg, userRepo, rideRepo, geoRepo, nav, placesRepo, nil,
		router.WithDeviceTokenRepository(deviceRepo),
		router.WithFeedbackRepository(feedbackRepo),
		router.WithFareRepository(fareRepo),
		router.WithEarningsRepository(earningsRepo),
		router.WithPromotionRepository(promotionsRepo),
	)
	srv := &testutil.TestServer{
		Server:         httptest.NewServer(r),
		Config:         cfg,
		AuthTokens:     make(map[string]string),
		UserRepo:       userRepo,
		RideRepo:       rideRepo,
		GeoRepo:        geoRepo,
		PlacesRepo:     placesRepo,
		DeviceRepo:     deviceRepo,
		FeedbackRepo:   feedbackRepo,
		EarningsRepo:   earningsRepo,
		PromotionsRepo: promotionsRepo,
		FareRepo:       fareRepo,
	}
	t.Cleanup(srv.Close)
	return srv
}

// TestEstimatesPriceComposesItineraryOnce proves the pricing refactor: a
// multi-stop estimate prices all 3 vehicle classes from ONE GetItineraryRoute
// composition (2 legs => 2 repository route calls, never 3x2=6). The route
// endpoint likewise composes once for the same waypoints.
func TestEstimatesPriceComposesItineraryOnce(t *testing.T) {
	nav := &countingNavRepo{MockNavigationRepo: testutil.NewMockNavigationRepo()}
	srv := newCountingNavServer(t, nav)

	srv.DoRequest("POST", "/api/v1/auth/register", "", map[string]string{
		"email":    "rider.wp.once@test.com",
		"phone":    "+18005550107",
		"password": "SecurePass1",
	})
	srv.LoginAsRider("rider.wp.once@test.com", "SecurePass1")
	token := srv.AuthTokens["rider"]

	body := waypointRouteBody([]map[string]interface{}{{"lat": 40.7200, "lng": -74.0000}})

	routeResp := srv.DoRequest("POST", "/api/v1/navigation/route", token, body)
	routeResp.AssertStatus(t, http.StatusOK)
	if nav.routeCalls != 2 {
		t.Fatalf("route request repository calls = %d, want 2 (one stop = two legs)", nav.routeCalls)
	}

	nav.routeCalls = 0
	priceResp := srv.DoRequest("POST", "/api/v1/estimates/price", token, body)
	priceResp.AssertStatus(t, http.StatusOK)
	if nav.routeCalls != 2 {
		t.Fatalf("price request (3 vehicle classes, 1 stop) repository calls = %d, want 2 (composed once, not 3x2)", nav.routeCalls)
	}
}
