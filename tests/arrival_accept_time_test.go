package tests

import (
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
	"time"

	"github.com/gorilla/websocket"

	"ride-hailing-api/internal/config"
	"ride-hailing-api/internal/router"
	"ride-hailing-api/internal/service/push"
	"ride-hailing-api/tests/testutil"
)

// newAcceptTimeTestServer is newArrivalTestServer plus the fare/earnings/
// promotion mocks needed to create a ride through POST /rides.
func newAcceptTimeTestServer(t *testing.T, provider push.Provider) (*testutil.TestServer, *testutil.MockDeviceTokenRepo) {
	t.Helper()
	cfg := config.Load()
	cfg.RateLimitRegister = 9999
	cfg.RateLimitLogin = 9999
	cfg.RateLimitGeneral = 9999
	cfg.RateLimitRide = 9999

	userRepo := testutil.NewMockUserRepo()
	rideRepo := testutil.NewMockRideRepo()
	geoRepo := testutil.NewMockGeoRepo()
	navRepo := testutil.NewMockNavigationRepo()
	placesRepo := testutil.NewMockPlacesRepo()
	deviceRepo := testutil.NewMockDeviceTokenRepo()
	feedbackRepo := testutil.NewMockFeedbackRepo()
	earningsRepo := testutil.NewMockEarningsRepo()
	promotionsRepo := testutil.NewMockPromotionRepo()

	r := router.SetupWithRepos(cfg, userRepo, rideRepo, geoRepo, navRepo, placesRepo, nil,
		router.WithDeviceTokenRepository(deviceRepo),
		router.WithFeedbackRepository(feedbackRepo),
		router.WithFareRepository(testutil.NewMockFareRepo()),
		router.WithEarningsRepository(earningsRepo),
		router.WithPromotionRepository(promotionsRepo),
		router.WithPushProvider(provider),
	)
	srv := &testutil.TestServer{
		Server:         httptest.NewServer(r),
		Config:         cfg,
		AuthTokens:     map[string]string{},
		UserRepo:       userRepo,
		RideRepo:       rideRepo,
		GeoRepo:        geoRepo,
		PlacesRepo:     placesRepo,
		DeviceRepo:     deviceRepo,
		FeedbackRepo:   feedbackRepo,
		EarningsRepo:   earningsRepo,
		PromotionsRepo: promotionsRepo,
	}
	t.Cleanup(srv.Close)
	return srv, deviceRepo
}

// End-to-end coverage for api_plans/STATUS.md [arrival]:
// accept-time arrival evaluates once from the last fresh driver_positions fix
// after the accepted broadcast, never fails the accept, and never duplicates
// driver_arrived against the landed CAS.

type acceptTimeFixture struct {
	riderToken  string
	driverToken string
	driverID    string
	rideID      string
	riderConn   *websocket.Conn
	driverConn  *websocket.Conn
}

func setupAcceptTimeOffer(t *testing.T, srv *testutil.TestServer, riderEmail, riderPhone, driverEmail, driverPhone string) *acceptTimeFixture {
	t.Helper()
	riderToken, _ := registerOn(t, srv, riderEmail, riderPhone)
	driverToken, driverID := registerDriverOn(t, srv, driverEmail, driverPhone)

	driverConn := srv.DialWS(t, driverToken)
	t.Cleanup(func() { _ = driverConn.Close() })
	riderConn := srv.DialWS(t, riderToken)
	t.Cleanup(func() { _ = riderConn.Close() })

	srv.DoRequest("PUT", "/api/v1/driver/me/status", driverToken,
		map[string]string{"status": "online"}).AssertStatus(t, http.StatusOK)
	putLatLng(t, srv, driverToken, arrivalFixLat, arrivalPickupLng)

	createResp := srv.DoRequest("POST", "/api/v1/rides", riderToken, map[string]any{
		"payment_method_type": "cash",
		"pickup_lat":          arrivalPickupLat,
		"pickup_lng":          arrivalPickupLng,
		"dropoff_lat":         40.8,
		"dropoff_lng":         -73.9,
	})
	createResp.AssertStatus(t, http.StatusCreated)
	var created struct {
		Ride struct {
			ID string `json:"id"`
		} `json:"ride"`
	}
	testutil.ParseJSON(t, createResp.Body, &created)

	pending := testutil.ReadWSMessage(t, riderConn)
	if pending["type"] != "ride.updated" ||
		pending["data"].(map[string]interface{})["status"] != "pending" {
		t.Fatalf("rider pending frame = %+v, want ride.updated pending", pending)
	}
	offer, err := testutil.TryReadWSMessage(driverConn, 5*time.Second)
	if err != nil || offer == nil {
		t.Fatalf("expected ride.offer within 5s, got %v (err=%v)", offer, err)
	}
	if offer["type"] != "ride.offer" {
		t.Fatalf("driver first frame = %v, want ride.offer", offer["type"])
	}
	return &acceptTimeFixture{
		riderToken:  riderToken,
		driverToken: driverToken,
		driverID:    driverID,
		rideID:      created.Ride.ID,
		riderConn:   riderConn,
		driverConn:  driverConn,
	}
}

func countEvents(srv *testutil.TestServer, rideID, toStatus string) int {
	n := 0
	for _, ev := range srv.RideRepo.EventsForRide(rideID) {
		if ev.ToStatus == toStatus {
			n++
		}
	}
	return n
}

func assertRideUpdateStatus(t *testing.T, msg map[string]interface{}, want string) {
	t.Helper()
	if msg["type"] != "ride.updated" {
		t.Fatalf("frame type = %v, want ride.updated", msg["type"])
	}
	if got := msg["data"].(map[string]interface{})["status"]; got != want {
		t.Fatalf("ride.updated status = %v, want %q", got, want)
	}
}

// assertFramesEndWithAccepted verifies the rider/driver get accepted but no
// driver_arrived frame follows for a non-arriving accept.
func assertAcceptedWithoutArrival(t *testing.T, f *acceptTimeFixture) {
	t.Helper()
	assertRideUpdateStatus(t, testutil.ReadWSMessage(t, f.riderConn), "accepted")
	assertRideUpdateStatus(t, testutil.ReadWSMessage(t, f.driverConn), "accepted")
	for name, conn := range map[string]*websocket.Conn{"rider": f.riderConn, "driver": f.driverConn} {
		if extra, _ := testutil.TryReadWSMessage(conn, 250*time.Millisecond); extra != nil {
			t.Fatalf("%s got unexpected frame after accepted: %+v", name, extra)
		}
	}
}

func TestAcceptTimeArrivalAdvancesWithoutLocationPut(t *testing.T) {
	provider := newSpyPushProvider()
	srv, _ := newAcceptTimeTestServer(t, provider)
	f := setupAcceptTimeOffer(t, srv,
		"arrival.accept.rider@test.com", "+5200000031",
		"arrival.accept.driver@test.com", "+5200000032")

	resp := srv.DoRequest("POST", "/api/v1/driver/rides/"+f.rideID+"/accept", f.driverToken, nil)
	resp.AssertStatus(t, http.StatusOK)
	resp.AssertJSONHas(t, "message", "ride accepted")

	// Both parties see accepted then driver_arrived: D3=A wire order.
	assertRideUpdateStatus(t, testutil.ReadWSMessage(t, f.riderConn), "accepted")
	assertRideUpdateStatus(t, testutil.ReadWSMessage(t, f.riderConn), "driver_arrived")
	assertRideUpdateStatus(t, testutil.ReadWSMessage(t, f.driverConn), "accepted")
	assertRideUpdateStatus(t, testutil.ReadWSMessage(t, f.driverConn), "driver_arrived")

	if got := rideStatus(t, srv, f.rideID); got != "driver_arrived" {
		t.Fatalf("persisted status = %q, want driver_arrived", got)
	}
	if got := countEvents(srv, f.rideID, "driver_arrived"); got != 1 {
		t.Fatalf("driver_arrived events = %d, want 1", got)
	}
	if n := provider.count(); n != 0 {
		t.Fatalf("pushes = %d, want 0 for connected parties", n)
	}

	// A subsequent client PUT after accept-time arrival must not emit a second
	// driver_arrived event or broadcast.
	putLatLng(t, srv, f.driverToken, arrivalFixLat, arrivalPickupLng)
	extra := testutil.ReadWSMessage(t, f.riderConn)
	if extra["type"] != "driver.location" {
		t.Fatalf("post-arrival PUT emitted %v, want only driver.location", extra["type"])
	}
	if next, _ := testutil.TryReadWSMessage(f.riderConn, 250*time.Millisecond); next != nil {
		t.Fatalf("post-arrival PUT emitted extra frame: %+v", next)
	}
	if got := countEvents(srv, f.rideID, "driver_arrived"); got != 1 {
		t.Fatalf("driver_arrived events after PUT = %d, want 1", got)
	}
	if got := rideStatus(t, srv, f.rideID); got != "driver_arrived" {
		t.Fatalf("status after PUT = %q, want driver_arrived", got)
	}
}

func TestAcceptTimeArrivalStaleFixLeavesAccepted(t *testing.T) {
	provider := newSpyPushProvider()
	srv, _ := newAcceptTimeTestServer(t, provider)
	f := setupAcceptTimeOffer(t, srv,
		"arrival.accept.stale.rider@test.com", "+5200000033",
		"arrival.accept.stale.driver@test.com", "+5200000034")

	srv.GeoRepo.AgeDriverPosition(f.driverID, 61*time.Second)
	resp := srv.DoRequest("POST", "/api/v1/driver/rides/"+f.rideID+"/accept", f.driverToken, nil)
	resp.AssertStatus(t, http.StatusOK)
	resp.AssertJSONHas(t, "message", "ride accepted")

	assertAcceptedWithoutArrival(t, f)
	if got := rideStatus(t, srv, f.rideID); got != "accepted" {
		t.Fatalf("status with stale fix = %q, want accepted", got)
	}
	if got := countEvents(srv, f.rideID, "driver_arrived"); got != 0 {
		t.Fatalf("driver_arrived events with stale fix = %d, want 0", got)
	}
}

func TestAcceptTimeArrivalMissingFixLeavesAccepted(t *testing.T) {
	provider := newSpyPushProvider()
	srv, _ := newAcceptTimeTestServer(t, provider)
	f := setupAcceptTimeOffer(t, srv,
		"arrival.accept.nofix.rider@test.com", "+5200000035",
		"arrival.accept.nofix.driver@test.com", "+5200000036")

	if !srv.GeoRepo.RemoveDriverPosition(f.driverID) {
		t.Fatal("failed to remove seeded driver position")
	}
	resp := srv.DoRequest("POST", "/api/v1/driver/rides/"+f.rideID+"/accept", f.driverToken, nil)
	resp.AssertStatus(t, http.StatusOK)
	resp.AssertJSONHas(t, "message", "ride accepted")

	assertAcceptedWithoutArrival(t, f)
	if got := rideStatus(t, srv, f.rideID); got != "accepted" {
		t.Fatalf("status with no position row = %q, want accepted", got)
	}
	if got := countEvents(srv, f.rideID, "driver_arrived"); got != 0 {
		t.Fatalf("driver_arrived events with no position row = %d, want 0", got)
	}
}

// collectRideUpdateStatuses reads frames until the expected ride.updated
// statuses have each been observed once and returns the ordered statuses.
func collectRideUpdateStatuses(t *testing.T, conn *websocket.Conn, want ...string) []string {
	t.Helper()
	seen := make([]string, 0, len(want))
	remaining := make(map[string]int, len(want))
	for _, s := range want {
		remaining[s]++
	}
	deadline := time.Now().Add(3 * time.Second)
	for len(remaining) > 0 {
		wait := time.Until(deadline)
		if wait <= 0 {
			t.Fatalf("timed out waiting for ride.updated statuses %v; saw %v", want, seen)
		}
		msg, err := testutil.TryReadWSMessage(conn, wait)
		if err != nil {
			t.Fatalf("websocket read: %v (saw %v)", err, seen)
		}
		if msg == nil {
			t.Fatalf("timed out waiting for ride.updated statuses %v; saw %v", want, seen)
		}
		if msg["type"] != "ride.updated" {
			continue
		}
		status := msg["data"].(map[string]interface{})["status"].(string)
		seen = append(seen, status)
		if remaining[status] > 0 {
			remaining[status]--
			if remaining[status] == 0 {
				delete(remaining, status)
			}
		}
	}
	return seen
}

func TestAcceptTimeArrivalConcurrentWithPutSingleWinnerE2E(t *testing.T) {
	provider := newSpyPushProvider()
	srv, _ := newAcceptTimeTestServer(t, provider)
	f := setupAcceptTimeOffer(t, srv,
		"arrival.accept.race.rider@test.com", "+5200000037",
		"arrival.accept.race.driver@test.com", "+5200000038")

	start := make(chan struct{})
	var wg sync.WaitGroup
	var acceptStatus int
	wg.Add(2)
	go func() {
		defer wg.Done()
		<-start
		resp := srv.DoRequest("POST", "/api/v1/driver/rides/"+f.rideID+"/accept", f.driverToken, nil)
		acceptStatus = resp.StatusCode
	}()
	go func() {
		defer wg.Done()
		<-start
		resp := srv.DoRequest("PUT", "/api/v1/geo/driver/location", f.driverToken, map[string]float64{
			"lat": arrivalFixLat, "lng": arrivalPickupLng, "heading": 0, "speed": 5,
		})
		if resp.StatusCode != http.StatusNoContent {
			t.Errorf("PUT location status = %d, want 204", resp.StatusCode)
		}
	}()
	close(start)
	wg.Wait()

	if acceptStatus != http.StatusOK {
		t.Fatalf("accept status = %d, want 200", acceptStatus)
	}
	riderStatuses := collectRideUpdateStatuses(t, f.riderConn, "accepted", "driver_arrived")
	driverStatuses := collectRideUpdateStatuses(t, f.driverConn, "accepted", "driver_arrived")
	if len(riderStatuses) != 2 || len(driverStatuses) != 2 {
		t.Fatalf("ride.updated statuses rider=%v driver=%v, want exactly one accepted and one driver_arrived each",
			riderStatuses, driverStatuses)
	}
	if next, _ := testutil.TryReadWSMessage(f.riderConn, 250*time.Millisecond); next != nil {
		if next["type"] == "ride.updated" {
			t.Fatalf("duplicate ride.updated after race on rider: %+v", next)
		}
	}
	if got := rideStatus(t, srv, f.rideID); got != "driver_arrived" {
		t.Fatalf("status = %q, want driver_arrived", got)
	}
	if got := countEvents(srv, f.rideID, "driver_arrived"); got != 1 {
		t.Fatalf("driver_arrived events = %d, want exactly 1", got)
	}
	if n := provider.count(); n != 0 {
		t.Fatalf("pushes = %d, want 0 for connected parties", n)
	}
}
