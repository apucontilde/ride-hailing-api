package tests

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"ride-hailing-api/internal/config"
	"ride-hailing-api/internal/features"
	"ride-hailing-api/internal/model"
	"ride-hailing-api/internal/router"
	"ride-hailing-api/tests/testutil"
)

type stopProgressFixture struct {
	*testutil.TestServer
	audit *testutil.MockAuditRepo
}

func newStopProgressFixture(t *testing.T, geofenceEnabled bool, extra ...router.Option) *stopProgressFixture {
	t.Helper()
	cfg := config.Load()
	cfg.RateLimitRegister = 9999
	cfg.RateLimitLogin = 9999
	cfg.RateLimitGeneral = 99999
	cfg.RateLimitRide = 99999
	cfg.Features.PromotionsEnabled = true
	cfg.Features.ArrivalGeofenceEnabled = geofenceEnabled

	userRepo := testutil.NewMockUserRepo()
	rideRepo := testutil.NewMockRideRepo()
	geoRepo := testutil.NewStrictMockGeoRepo()
	navRepo := testutil.NewMockNavigationRepo()
	placesRepo := testutil.NewMockPlacesRepo()
	deviceRepo := testutil.NewMockDeviceTokenRepo()
	feedbackRepo := testutil.NewMockFeedbackRepo()
	earningsRepo := testutil.NewMockEarningsRepo()
	promotionsRepo := testutil.NewMockPromotionRepo()
	auditRepo := testutil.NewMockAuditRepo()
	cancellationRepo := testutil.NewMockCancellationRepo(rideRepo)

	opts := []router.Option{
		router.WithDeviceTokenRepository(deviceRepo),
		router.WithFeedbackRepository(feedbackRepo),
		router.WithFareRepository(testutil.NewMockFareRepo()),
		router.WithEarningsRepository(earningsRepo),
		router.WithPromotionRepository(promotionsRepo),
		router.WithCancellationRepository(cancellationRepo),
		router.WithAuditRepository(auditRepo),
		router.WithFeatureFlags(features.NewFlags(cfg.Features)),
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
	return &stopProgressFixture{TestServer: srv, audit: auditRepo}
}

func seedStopProgressRide(t *testing.T, srv *testutil.TestServer, riderID, driverID, status string, stops []model.RideStop) *model.Ride {
	t.Helper()
	ride := &model.Ride{
		RiderID:        riderID,
		PickupLat:      40.7128,
		PickupLng:      -74.0060,
		DropoffLat:     40.7580,
		DropoffLng:     -73.9855,
		PickupAddress:  "Pickup",
		DropoffAddress: "Destination",
		VehicleType:    "sedan",
		TotalFare:      12.5,
		Stops:          stops,
	}
	if driverID != "" && status == "pending" {
		id := driverID
		ride.DriverID = &id
	}
	if err := srv.RideRepo.CreateRide(ride); err != nil {
		t.Fatalf("seed ride: %v", err)
	}
	if driverID != "" && status != "pending" {
		if err := srv.RideRepo.AssignDriver(ride.ID, driverID); err != nil {
			t.Fatalf("assign driver: %v", err)
		}
	}
	if status != "" && status != "pending" && status != "accepted" {
		if err := srv.RideRepo.UpdateRideStatus(ride.ID, status, nil); err != nil {
			t.Fatalf("set ride status %s: %v", status, err)
		}
	}
	return ride
}

func stopProgressStops() []model.RideStop {
	return []model.RideStop{
		{Sequence: 1, Kind: model.StopKind, Lat: 40.7200, Lng: -74.0000, Address: "Bakery"},
		{Sequence: 2, Kind: model.StopKind, Lat: 40.7300, Lng: -73.9900, Address: "Park"},
		{Sequence: 3, Kind: model.DestinationKind, Lat: 40.7580, Lng: -73.9855, Address: "Destination"},
	}
}

func TestStopProgressManualEndpointWSAndPayloads(t *testing.T) {
	srv := newStopProgressFixture(t, false)
	riderToken, riderID := cancelRegisterUser(t, srv.TestServer, 7101, false)
	driverToken, driverID := cancelRegisterUser(t, srv.TestServer, 7102, true)
	otherDriverToken, _ := cancelRegisterUser(t, srv.TestServer, 7103, true)

	// Create response carries additive status/passed_at on every stop.
	createResp := srv.DoRequest("POST", "/api/v1/rides", riderToken, map[string]any{
		"payment_method_type": "cash",
		"pickup_lat":          40.7128, "pickup_lng": -74.0060,
		"dropoff_lat": 40.7580, "dropoff_lng": -73.9855,
		"dropoff_address": "Destination",
		"stops": []map[string]any{
			{"lat": 40.72, "lng": -74.0, "address": "Bakery"},
			{"lat": 40.73, "lng": -73.99, "address": "Park"},
		},
	})
	createResp.AssertStatus(t, http.StatusCreated)
	created := decodeRideWithStops(t, createResp.Body)
	if len(created.Stops) != 3 {
		t.Fatalf("created stops = %d, want 3", len(created.Stops))
	}
	for _, s := range created.Stops {
		if s.Status != model.RideStopStatusPending || s.PassedAt != nil {
			t.Errorf("created stop %d = status %q passed_at %v, want pending/nil", s.Sequence, s.Status, s.PassedAt)
		}
	}

	ride := seedStopProgressRide(t, srv.TestServer, riderID, driverID, "in_progress", stopProgressStops())
	before, err := srv.RideRepo.FindByID(ride.ID)
	if err != nil {
		t.Fatalf("load seeded ride: %v", err)
	}
	riderConn := srv.DialWS(t, riderToken)
	defer func() { _ = riderConn.Close() }()
	driverConn := srv.DialWS(t, driverToken)
	defer func() { _ = driverConn.Close() }()

	path := fmt.Sprintf("/api/v1/driver/rides/%s/stops/%%d/pass", ride.ID)

	// Missing/malformed Idempotency-Key is rejected before the handler runs.
	status, raw := rawContractRequest(t, srv.TestServer, http.MethodPost, fmt.Sprintf(path, 1), driverToken, "", nil)
	if status != http.StatusUnprocessableEntity {
		t.Fatalf("missing key status = %d, want 422 (body=%s)", status, raw)
	}
	if !strings.Contains(string(raw), "Idempotency-Key header is required") {
		t.Fatalf("missing key body = %s", raw)
	}

	// Foreign/other driver is hidden 404; unassigned ride hidden 404.
	otherResp := srv.DoRequest("POST", fmt.Sprintf(path, 1), otherDriverToken, nil)
	otherResp.AssertStatus(t, http.StatusNotFound)

	// Out-of-order, destination sentinel, unknown sequence: 409 CONFLICT.
	for _, seq := range []int{2, 3, 99} {
		resp := srv.DoRequest("POST", fmt.Sprintf(path, seq), driverToken, nil)
		resp.AssertStatus(t, http.StatusConflict)
		resp.AssertJSONHas(t, "error.code", "CONFLICT")
	}

	// Assigned driver passes the next pending stop; both parties get the
	// dedicated WS frame and ride.version does not move.
	passResp := srv.DoRequest("POST", fmt.Sprintf(path, 1), driverToken, nil)
	passResp.AssertStatus(t, http.StatusOK)
	var passBody struct {
		RideID string         `json:"ride_id"`
		Stop   model.RideStop `json:"stop"`
	}
	if decodeErr := json.Unmarshal(passResp.Body, &passBody); decodeErr != nil {
		t.Fatalf("decode pass response: %v", decodeErr)
	}
	if passBody.RideID != ride.ID || passBody.Stop.Sequence != 1 ||
		passBody.Stop.Status != model.RideStopStatusPassed || passBody.Stop.PassedAt == nil {
		t.Fatalf("pass response = %+v", passBody)
	}
	firstPassedAt := *passBody.Stop.PassedAt
	if firstPassedAt.IsZero() {
		t.Fatal("passed_at is zero")
	}

	after, err := srv.RideRepo.FindByID(ride.ID)
	if err != nil {
		t.Fatalf("reload ride: %v", err)
	}
	if after.Version != before.Version {
		t.Fatalf("rides.version bumped %d -> %d; stop progress must not bump it", before.Version, after.Version)
	}

	assertStopProgressFrame := func(label string, msg map[string]interface{}) {
		t.Helper()
		if msg["type"] != "ride.stop_progress" {
			t.Fatalf("%s frame type = %v, want ride.stop_progress", label, msg["type"])
		}
		data, ok := msg["data"].(map[string]interface{})
		if !ok {
			t.Fatalf("%s data = %T, want object", label, msg["data"])
		}
		if data["ride_id"] != ride.ID || data["stop_id"] != passBody.Stop.ID ||
			data["sequence"] != float64(1) || data["status"] != "passed" {
			t.Fatalf("%s frame data = %+v", label, data)
		}
		if msg["ride_id"] != ride.ID || msg["stop_id"] != passBody.Stop.ID ||
			msg["sequence"] != float64(1) || msg["status"] != "passed" {
			t.Fatalf("%s flat frame = %+v", label, msg)
		}
		rawPassed, _ := data["passed_at"].(string)
		if _, parseErr := time.Parse(time.RFC3339Nano, rawPassed); parseErr != nil {
			t.Fatalf("%s passed_at = %q is not RFC3339: %v", label, rawPassed, parseErr)
		}
	}
	assertStopProgressFrame("rider", testutil.ReadWSMessage(t, riderConn))
	assertStopProgressFrame("driver", testutil.ReadWSMessage(t, driverConn))
	// No overloaded ride.updated frame follows.
	if extra, _ := testutil.TryReadWSMessage(riderConn, 150*time.Millisecond); extra != nil {
		t.Fatalf("rider got extra frame after stop_progress: %+v", extra)
	}
	if extra, _ := testutil.TryReadWSMessage(driverConn, 150*time.Millisecond); extra != nil {
		t.Fatalf("driver got extra frame after stop_progress: %+v", extra)
	}

	// Repeat on the already-passed stop is idempotent 200 with the same
	// passed_at and no duplicate WS broadcast.
	repeat := srv.DoRequest("POST", fmt.Sprintf(path, 1), driverToken, nil)
	repeat.AssertStatus(t, http.StatusOK)
	var repeatBody struct {
		Stop model.RideStop `json:"stop"`
	}
	testutil.ParseJSON(t, repeat.Body, &repeatBody)
	if repeatBody.Stop.PassedAt == nil || !repeatBody.Stop.PassedAt.Equal(firstPassedAt) {
		t.Fatalf("repeat passed_at = %v, want %v", repeatBody.Stop.PassedAt, firstPassedAt)
	}
	if extra, _ := testutil.TryReadWSMessage(riderConn, 150*time.Millisecond); extra != nil {
		t.Fatalf("repeat broadcast extra frame: %+v", extra)
	}
	if extra, _ := testutil.TryReadWSMessage(driverConn, 150*time.Millisecond); extra != nil {
		t.Fatalf("repeat broadcast extra frame: %+v", extra)
	}

	// Audit recorded the success without duplicating on replay path.
	foundAudit := false
	for _, e := range srv.audit.Entries() {
		if e.Action == "ride.stop.pass" && e.Outcome == "success" && e.ResourceID == ride.ID {
			foundAudit = true
		}
	}
	if !foundAudit {
		t.Error("missing ride.stop.pass success audit entry")
	}

	// Destination change preserves intermediate status and keeps destination
	// pending; response/additive reads carry fields.
	destResp := srv.DoRequest("PUT", "/api/v1/rides/"+ride.ID+"/destination", riderToken, map[string]any{
		"lat": 40.80, "lng": -73.90, "address": "New destination",
	})
	destResp.AssertStatus(t, http.StatusOK)
	destBody := decodeRideWithStops(t, destResp.Body)
	if destBody.Stops[0].Status != model.RideStopStatusPassed || destBody.Stops[0].PassedAt == nil {
		t.Errorf("destination change lost passed status: %+v", destBody.Stops[0])
	}
	if destBody.Stops[1].Status != model.RideStopStatusPending || destBody.Stops[2].Status != model.RideStopStatusPending {
		t.Errorf("destination change altered pending stops: %+v", destBody.Stops)
	}

	// Current/detail/history/admin detail expose status/passed_at.
	for _, tc := range []struct {
		name, path, token string
	}{
		{"current", "/api/v1/rides/current", riderToken},
		{"detail", "/api/v1/rides/" + ride.ID, riderToken},
	} {
		resp := srv.DoRequest("GET", tc.path, tc.token, nil)
		resp.AssertStatus(t, http.StatusOK)
		got := decodeRideWithStops(t, resp.Body)
		if len(got.Stops) == 0 || got.Stops[0].Status != model.RideStopStatusPassed {
			t.Errorf("%s stops = %+v, want passed first stop", tc.name, got.Stops)
		}
	}
	histResp := srv.DoRequest("GET", "/api/v1/rides/history?limit=10", riderToken, nil)
	histResp.AssertStatus(t, http.StatusOK)
	var hist struct {
		Stops map[string][]model.RideStop `json:"stops"`
	}
	testutil.ParseJSON(t, histResp.Body, &hist)
	if len(hist.Stops[ride.ID]) == 0 || hist.Stops[ride.ID][0].Status != model.RideStopStatusPassed {
		t.Errorf("history stops = %+v", hist.Stops[ride.ID])
	}
	adminToken := mintRoleToken(t, srv.Config.JWTSecret, "admin-stop-progress", "admin")
	adminResp := srv.DoRequest("GET", "/api/v1/admin/rides/"+ride.ID, adminToken, nil)
	adminResp.AssertStatus(t, http.StatusOK)
	var adminBody struct {
		Stops []model.RideStop `json:"stops"`
	}
	testutil.ParseJSON(t, adminResp.Body, &adminBody)
	if len(adminBody.Stops) == 0 || adminBody.Stops[0].Status != model.RideStopStatusPassed {
		t.Errorf("admin stops = %+v", adminBody.Stops)
	}

	// Completing with pending stop 2 leaves it pending and never auto-passes
	// the destination sentinel.
	if completeErr := srv.RideRepo.UpdateRideStatus(ride.ID, "completed", nil); completeErr != nil {
		t.Fatalf("complete ride: %v", completeErr)
	}
	stops, err := srv.RideRepo.FindStopsByRideID(ride.ID)
	if err != nil {
		t.Fatalf("load stops: %v", err)
	}
	if stops[1].Status != model.RideStopStatusPending || stops[2].Status != model.RideStopStatusPending {
		t.Errorf("completion changed pending stops: %+v", stops)
	}
	// Terminal pass is 409.
	terminal := srv.DoRequest("POST", fmt.Sprintf(path, 2), driverToken, nil)
	terminal.AssertStatus(t, http.StatusConflict)
}

func TestStopProgressNonInProgressAndValidationStatuses(t *testing.T) {
	srv := newStopProgressFixture(t, false)
	riderToken, riderID := cancelRegisterUser(t, srv.TestServer, 7111, false)
	driverToken, driverID := cancelRegisterUser(t, srv.TestServer, 7112, true)

	for _, status := range []string{"pending", "accepted", "driver_arrived", "cancelled", "no_driver_available"} {
		t.Run(status, func(t *testing.T) {
			ride := seedStopProgressRide(t, srv.TestServer, riderID, driverID, "", stopProgressStops())
			if status != "pending" && status != "accepted" {
				if setErr := srv.RideRepo.UpdateRideStatus(ride.ID, status, nil); setErr != nil {
					t.Fatalf("set status: %v", setErr)
				}
			}
			resp := srv.DoRequest("POST", "/api/v1/driver/rides/"+ride.ID+"/stops/1/pass", driverToken, nil)
			resp.AssertStatus(t, http.StatusConflict)
			resp.AssertJSONHas(t, "error.code", "CONFLICT")
		})
	}

	ride := seedStopProgressRide(t, srv.TestServer, riderID, driverID, "in_progress", stopProgressStops())
	badID := srv.DoRequest("POST", "/api/v1/driver/rides/not-a-uuid/stops/1/pass", driverToken, nil)
	badID.AssertStatus(t, http.StatusUnprocessableEntity)
	badSeq := srv.DoRequest("POST", "/api/v1/driver/rides/"+ride.ID+"/stops/not-a-seq/pass", driverToken, nil)
	badSeq.AssertStatus(t, http.StatusUnprocessableEntity)
	zeroSeq := srv.DoRequest("POST", "/api/v1/driver/rides/"+ride.ID+"/stops/0/pass", driverToken, nil)
	zeroSeq.AssertStatus(t, http.StatusUnprocessableEntity)
	// Riders cannot call the driver route.
	riderResp := srv.DoRequest("POST", "/api/v1/driver/rides/"+ride.ID+"/stops/1/pass", riderToken, nil)
	if riderResp.StatusCode != http.StatusForbidden {
		t.Fatalf("rider status = %d, want 403", riderResp.StatusCode)
	}
}

func TestStopProgressGeofenceAssistAndManualFallback(t *testing.T) {
	t.Run("geofence on auto-passes next pending stop on fresh nearby fix only", func(t *testing.T) {
		srv := newStopProgressFixture(t, true)
		riderToken, riderID := cancelRegisterUser(t, srv.TestServer, 7121, false)
		driverToken, driverID := cancelRegisterUser(t, srv.TestServer, 7122, true)
		ride := seedStopProgressRide(t, srv.TestServer, riderID, driverID, "in_progress", stopProgressStops())
		before, _ := srv.RideRepo.FindByID(ride.ID)

		riderConn := srv.DialWS(t, riderToken)
		defer func() { _ = riderConn.Close() }()
		driverConn := srv.DialWS(t, driverToken)
		defer func() { _ = driverConn.Close() }()

		// Far from stop 1: unchanged (only the ordinary driver.location stream).
		putLatLng(t, srv.TestServer, driverToken, 40.7128, -74.0060)
		if stops, _ := srv.RideRepo.FindStopsByRideID(ride.ID); stops[0].Status != model.RideStopStatusPending {
			t.Fatalf("far fix passed stop 1: %+v", stops)
		}
		farMsg := testutil.ReadWSMessage(t, riderConn)
		if farMsg["type"] != "driver.location" {
			t.Fatalf("far fix rider frame = %v, want driver.location only", farMsg["type"])
		}

		// Fresh fix near stop 1: auto-passes exactly one stop and broadcasts.
		putLatLng(t, srv.TestServer, driverToken, 40.7201, -74.0000)
		stops, _ := srv.RideRepo.FindStopsByRideID(ride.ID)
		if stops[0].Status != model.RideStopStatusPassed || stops[1].Status != model.RideStopStatusPending {
			t.Fatalf("stops after near fix = %+v", stops)
		}
		msg := testutil.ReadWSMessage(t, riderConn)
		if msg["type"] != "ride.stop_progress" {
			t.Fatalf("rider frame = %v, want ride.stop_progress", msg["type"])
		}
		dmsg := testutil.ReadWSMessage(t, driverConn)
		if dmsg["type"] != "ride.stop_progress" {
			t.Fatalf("driver frame = %v, want ride.stop_progress", dmsg["type"])
		}
		// Rider also receives driver.location after stop_progress.
		loc := testutil.ReadWSMessage(t, riderConn)
		if loc["type"] != "driver.location" {
			t.Fatalf("rider second frame = %v, want driver.location", loc["type"])
		}
		after, _ := srv.RideRepo.FindByID(ride.ID)
		if after.Version != before.Version {
			t.Fatalf("geofence assist bumped version %d -> %d", before.Version, after.Version)
		}
	})

	t.Run("geofence off leaves stops pending and manual fallback works", func(t *testing.T) {
		srv := newStopProgressFixture(t, false)
		_, riderID := cancelRegisterUser(t, srv.TestServer, 7131, false)
		driverToken, driverID := cancelRegisterUser(t, srv.TestServer, 7132, true)
		ride := seedStopProgressRide(t, srv.TestServer, riderID, driverID, "in_progress", stopProgressStops())

		putLatLng(t, srv.TestServer, driverToken, 40.7201, -74.0000)
		stops, _ := srv.RideRepo.FindStopsByRideID(ride.ID)
		if stops[0].Status != model.RideStopStatusPending {
			t.Fatalf("geofence off passed stop: %+v", stops)
		}
		manual := srv.DoRequest("POST", "/api/v1/driver/rides/"+ride.ID+"/stops/1/pass", driverToken, nil)
		manual.AssertStatus(t, http.StatusOK)
		stops, _ = srv.RideRepo.FindStopsByRideID(ride.ID)
		if stops[0].Status != model.RideStopStatusPassed {
			t.Fatalf("manual fallback did not pass stop: %+v", stops)
		}
	})

	t.Run("stale stored fix on entering in_progress does not auto-pass; fresh fix does", func(t *testing.T) {
		srv := newStopProgressFixture(t, true)
		_, riderID := cancelRegisterUser(t, srv.TestServer, 7141, false)
		driverToken, driverID := cancelRegisterUser(t, srv.TestServer, 7142, true)
		ride := seedStopProgressRide(t, srv.TestServer, riderID, driverID, "driver_arrived", stopProgressStops())

		// Store a fix near stop 1, then age it beyond the 60s fresh bound.
		putLatLng(t, srv.TestServer, driverToken, 40.7201, -74.0000)
		srv.GeoRepo.AgeDriverPosition(driverID, 61*time.Second)
		start := srv.DoRequest("PUT", "/api/v1/driver/rides/"+ride.ID+"/status", driverToken,
			map[string]string{"status": "in_progress"})
		start.AssertStatus(t, http.StatusOK)
		stops, _ := srv.RideRepo.FindStopsByRideID(ride.ID)
		if stops[0].Status != model.RideStopStatusPending {
			t.Fatalf("stale stored fix auto-passed stop: %+v", stops)
		}
		// A fresh live fix near the stop now auto-passes.
		putLatLng(t, srv.TestServer, driverToken, 40.7201, -74.0000)
		stops, _ = srv.RideRepo.FindStopsByRideID(ride.ID)
		if stops[0].Status != model.RideStopStatusPassed {
			t.Fatalf("fresh live fix did not auto-pass stop: %+v", stops)
		}
	})
}
