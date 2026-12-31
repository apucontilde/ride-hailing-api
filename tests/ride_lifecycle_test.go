package tests

import (
	"fmt"
	"net/http"
	"testing"
	"time"

	"github.com/gorilla/websocket"

	"ride-hailing-api/internal/cursor"
	"ride-hailing-api/tests/testutil"
)

func TestRideRequestCreatesPending(t *testing.T) {
	ts.PostJSON("/api/v1/auth/register", map[string]string{
		"email":    "rider.ride@test.com",
		"phone":    "+1010101010",
		"password": "SecurePass1",
	})
	loginResp := ts.PostJSON("/api/v1/auth/login", map[string]string{
		"email":    "rider.ride@test.com",
		"password": "SecurePass1",
	})
	var loginResult struct {
		AccessToken string `json:"access_token"`
	}
	testutil.ParseJSON(t, loginResp.Body, &loginResult)

	resp := ts.DoRequest("POST", "/api/v1/rides", loginResult.AccessToken, map[string]any{
		"payment_method_type": "cash",
		"pickup_lat":          40.7128,
		"pickup_lng":          -74.0060,
		"dropoff_lat":         40.7580,
		"dropoff_lng":         -73.9855,
	})
	resp.AssertStatus(t, http.StatusCreated)
	resp.AssertJSONHas(t, "ride.status", "pending")
	resp.AssertJSONHas(t, "ride.id")
}

// TestRideShowsInDriverOptions covers the "waiting for a driver" loop
// (US-6) and the driver's ride-offer screen (US-D5/US-D6).
func TestRideShowsInDriverOptions(t *testing.T) {
	riderToken := registerAndLogin(t, "rider.life.901@test.com", "+7901000001")
	driverToken := registerDriver(t, "driver.life.901@test.com", "+7901000002")

	// Go online with a live location so dispatch can find the driver (US-D4).
	pickupLat, pickupLng, dropoffLat, dropoffLng, driverLat, driverLng := lifeCoords(t, 901)
	ts.DoRequest("PUT", "/api/v1/geo/driver/location", driverToken, map[string]float64{
		"lat": driverLat, "lng": driverLng, "heading": 0, "speed": 0,
	}).AssertStatus(t, http.StatusNoContent)

	// Only drivers with a live /ws connection receive offers (US-6 notes).
	driverConn := ts.DialWS(t, driverToken)
	defer func() { _ = driverConn.Close() }()

	createResp := ts.DoRequest("POST", "/api/v1/rides", riderToken, map[string]any{
		"payment_method_type": "cash",
		"pickup_lat":          pickupLat,
		"pickup_lng":          pickupLng,
		"dropoff_lat":         dropoffLat,
		"dropoff_lng":         dropoffLng,
	})
	createResp.AssertStatus(t, http.StatusCreated)

	var createResult struct {
		Ride struct{ ID string } `json:"ride"`
	}
	testutil.ParseJSON(t, createResp.Body, &createResult)
	rideID := createResult.Ride.ID

	// The driver is offered the pending ride over WebSocket.
	offer := testutil.ReadWSMessage(t, driverConn)
	if offer["type"] != "ride.offer" {
		t.Fatalf("expected type 'ride.offer', got %v", offer["type"])
	}
	offerData := offer["data"].(map[string]interface{})
	if offerData["ride_id"] != rideID {
		t.Errorf("expected offer ride_id %s, got %v", rideID, offerData["ride_id"])
	}

	// Object authorization: until this driver is assigned to the ride, the
	// direct ride read is hidden (404) so an unassigned driver cannot probe a
	// pending ride by id; the offer itself arrives over the WebSocket.
	detailResp := ts.DoRequest("GET", "/api/v1/driver/rides/"+rideID, driverToken, nil)
	detailResp.AssertStatus(t, http.StatusNotFound)

	// US-6 polling fallback: rides/current reflects the live request while searching.
	currentResp := ts.DoRequest("GET", "/api/v1/rides/current", riderToken, nil)
	currentResp.AssertStatus(t, http.StatusOK)
	currentResp.AssertJSONHas(t, "ride.id", rideID)

	// Decline so the dispatcher's offer loop finishes instead of lingering
	// (dispatch then marks the ride no_driver_available, per US-6).
	if err := driverConn.WriteJSON(map[string]interface{}{
		"type": "ride.decline",
		"data": map[string]string{"ride_id": rideID},
	}); err != nil {
		t.Fatalf("failed to send ride.decline: %v", err)
	}
}

// TestDriverAcceptsRide covers US-6 (search → accepted) and US-D6.
func TestDriverAcceptsRide(t *testing.T) {
	_, _, _, rideID, accepted := setupAcceptedRide(t, 902)
	if rideID == "" {
		t.Fatal("expected a ride id")
	}

	if accepted["ride_id"] != rideID {
		t.Errorf("expected accepted ride_id %s, got %v", rideID, accepted["ride_id"])
	}
	if accepted["status"] != "accepted" {
		t.Errorf("expected status 'accepted', got %v", accepted["status"])
	}
	if accepted["eta_seconds"] != float64(454) {
		t.Errorf("expected eta_seconds 454 (mock route 5000m/11mps), got %v", accepted["eta_seconds"])
	}
	driver := accepted["driver"].(map[string]interface{})
	if driver["id"] == "" {
		t.Error("expected driver.id to be non-empty")
	}
	if driver["first_name"] != "Test" {
		t.Errorf("expected driver.first_name 'Test', got %v", driver["first_name"])
	}
	vehicle := driver["vehicle"].(map[string]interface{})
	if vehicle["make"] == "" || vehicle["plate_number"] == "" {
		t.Error("expected driver.vehicle to carry make and plate_number")
	}
}

// TestRiderReceivesDriverUpdates covers US-7: seeing the matched driver's
// live location once the trip is accepted.
func TestRiderReceivesDriverUpdates(t *testing.T) {
	riderConn, riderToken, driverToken, rideID, accepted := setupAcceptedRide(t, 903)

	driverInfo := accepted["driver"].(map[string]interface{})
	driverID, _ := driverInfo["id"].(string)
	if driverID == "" {
		t.Fatalf("expected accepted payload to carry driver.id, got %v", driverInfo["id"])
	}

	// Driver streams a location update; the rider receives driver.location.
	locResp := ts.DoRequest("PUT", "/api/v1/geo/driver/location", driverToken, map[string]float64{
		"lat":     40.7150,
		"lng":     -74.0080,
		"heading": 180,
		"speed":   25.5,
	})
	locResp.AssertStatus(t, http.StatusNoContent)

	msg := testutil.ReadWSMessage(t, riderConn)
	if msg["type"] != "driver.location" {
		t.Errorf("expected type 'driver.location', got %v", msg["type"])
	}
	data := msg["data"].(map[string]interface{})
	if data["ride_id"] != rideID {
		t.Errorf("expected ride_id %s, got %v", rideID, data["ride_id"])
	}
	if lat, ok := data["lat"].(float64); !ok || lat != 40.7150 {
		t.Errorf("expected lat 40.7150, got %v", data["lat"])
	}
	if lng, ok := data["lng"].(float64); !ok || lng != -74.0080 {
		t.Errorf("expected lng -74.0080, got %v", data["lng"])
	}

	// US-7 polling fallback: GET /drivers/:id/location returns the position.
	pollResp := ts.DoRequest("GET", "/api/v1/drivers/"+driverID+"/location", riderToken, nil)
	pollResp.AssertStatus(t, http.StatusOK)
	pollResp.AssertJSONHas(t, "lat", 40.7150)
	pollResp.AssertJSONHas(t, "lng", -74.0080)
}

// TestDriverArrivesAtPickup covers US-8 / US-D8.
func TestDriverArrivesAtPickup(t *testing.T) {
	riderConn, _, driverToken, rideID, _ := setupAcceptedRide(t, 904)

	advResp := ts.DoRequest("PUT", "/api/v1/driver/rides/"+rideID+"/status", driverToken, map[string]string{
		"status": "driver_arrived",
	})
	advResp.AssertStatus(t, http.StatusOK)

	msg := testutil.ReadWSMessage(t, riderConn)
	if msg["type"] != "ride.updated" {
		t.Errorf("expected type 'ride.updated', got %v", msg["type"])
	}
	data := msg["data"].(map[string]interface{})
	if data["status"] != "driver_arrived" {
		t.Errorf("expected status 'driver_arrived', got %v", data["status"])
	}
	if data["ride_id"] != rideID {
		t.Errorf("expected ride_id %s, got %v", rideID, data["ride_id"])
	}
}

// TestRideStartsAndUpdates covers US-8 / US-D9 (in_progress).
func TestRideStartsAndUpdates(t *testing.T) {
	riderConn, _, driverToken, rideID, _ := setupAcceptedRide(t, 905)

	// US-8: driver_arrived first, then in_progress.
	for _, status := range []string{"driver_arrived", "in_progress"} {
		advResp := ts.DoRequest("PUT", "/api/v1/driver/rides/"+rideID+"/status", driverToken, map[string]string{
			"status": status,
		})
		advResp.AssertStatus(t, http.StatusOK)

		msg := testutil.ReadWSMessage(t, riderConn)
		if msg["type"] != "ride.updated" {
			t.Errorf("expected type 'ride.updated', got %v", msg["type"])
		}
		data := msg["data"].(map[string]interface{})
		if data["status"] != status {
			t.Errorf("expected status %q, got %v", status, data["status"])
		}
		if data["ride_id"] != rideID {
			t.Errorf("expected ride_id %s, got %v", rideID, data["ride_id"])
		}
	}
}

// TestRideFinishes covers US-9 / US-D9 (completed + fare + receipt).
func TestRideFinishes(t *testing.T) {
	riderConn, riderToken, driverToken, rideID, _ := setupAcceptedRide(t, 906)

	// US-8/US-9: walk through driver_arrived → in_progress → completed.
	for _, status := range []string{"driver_arrived", "in_progress", "completed"} {
		advResp := ts.DoRequest("PUT", "/api/v1/driver/rides/"+rideID+"/status", driverToken, map[string]string{
			"status": status,
		})
		advResp.AssertStatus(t, http.StatusOK)

		msg := testutil.ReadWSMessage(t, riderConn)
		if msg["type"] != "ride.updated" {
			t.Fatalf("expected type 'ride.updated', got %v", msg["type"])
		}
		data := msg["data"].(map[string]interface{})
		if data["status"] != status {
			t.Fatalf("expected status %q, got %v", status, data["status"])
		}
		if status == "completed" {
			fare := data["fare"].(map[string]interface{})
			if _, ok := fare["total"].(float64); !ok {
				t.Errorf("expected completed event to carry fare.total, got %v", fare["total"])
			}
			if fare["base_fare"] == nil {
				t.Error("expected completed event to carry fare.base_fare")
			}
		}
	}

	receiptResp := ts.DoRequest("GET", "/api/v1/rides/"+rideID+"/receipt", riderToken, nil)
	receiptResp.AssertStatus(t, http.StatusOK)
	receiptResp.AssertJSONHas(t, "receipt.breakdown.total_minor")
	receiptResp.AssertJSONMissing(t, "receipt.base_fare")
	receiptResp.AssertJSONMissing(t, "receipt.total")
}

// registerAndLogin creates a rider account and returns its access token.
func registerAndLogin(t *testing.T, email, phone string) string {
	t.Helper()
	regResp := ts.PostJSON("/api/v1/auth/register", map[string]string{
		"email":    email,
		"phone":    phone,
		"password": "SecurePass1",
	})
	regResp.AssertStatus(t, http.StatusCreated)
	return loginToken(t, email)
}

func loginToken(t *testing.T, email string) string {
	t.Helper()
	loginResp := ts.PostJSON("/api/v1/auth/login", map[string]string{
		"email":    email,
		"password": "SecurePass1",
	})
	var loginResult struct {
		AccessToken string `json:"access_token"`
	}
	testutil.ParseJSON(t, loginResp.Body, &loginResult)
	return loginResult.AccessToken
}

// registerDriver creates a driver account and returns a JWT with role="driver".
func registerDriver(t *testing.T, email, phone string) string {
	t.Helper()
	token := registerAndLogin(t, email, phone)
	ts.DoRequest("POST", "/api/v1/driver/register", token, nil).AssertStatus(t, http.StatusCreated)
	return loginToken(t, email)
}

// setupAcceptedRide walks a ride from request to accepted over the WebSocket
// (US-D6 primary path) and returns the established state for the lifecycle
// tests. It books a no-stop ride; setupAcceptedRideWithStops books an ordered
// itinerary and is otherwise identical.
func setupAcceptedRide(t *testing.T, seed int) (*websocket.Conn, string, string, string, map[string]interface{}) {
	t.Helper()
	return setupAcceptedRideWithStops(t, seed, nil)
}

// setupAcceptedRideWithStops is setupAcceptedRide for a ride with intermediate
// stops, so the completion recompute can be exercised on a waypoint trip.
func setupAcceptedRideWithStops(t *testing.T, seed int, stops []map[string]interface{}) (*websocket.Conn, string, string, string, map[string]interface{}) {
	t.Helper()
	riderToken := registerAndLogin(t, fmt.Sprintf("rider.life.%d@test.com", seed), fmt.Sprintf("+7%d0001", seed))
	driverToken := registerDriver(t, fmt.Sprintf("driver.life.%d@test.com", seed), fmt.Sprintf("+7%d0002", seed))

	// Driver sets up their profile so the accept payload carries real info (US-D3).
	ts.DoRequest("PUT", "/api/v1/driver/me", driverToken, map[string]string{
		"first_name": "Test",
		"last_name":  "Driver",
	}).AssertStatus(t, http.StatusOK)

	// Online + broadcasting location so dispatch finds them (US-D4).
	pickupLat, pickupLng, dropoffLat, dropoffLng, driverLat, driverLng := lifeCoords(t, seed)
	ts.DoRequest("PUT", "/api/v1/geo/driver/location", driverToken, map[string]float64{
		"lat": driverLat, "lng": driverLng, "heading": 0, "speed": 0,
	}).AssertStatus(t, http.StatusNoContent)

	// Live /ws connections: required for the driver to be offered the ride.
	riderConn := ts.DialWS(t, riderToken)
	t.Cleanup(func() { _ = riderConn.Close() })
	driverConn := ts.DialWS(t, driverToken)
	t.Cleanup(func() { _ = driverConn.Close() })

	createBody := map[string]interface{}{
		"payment_method_type": "cash",
		"pickup_lat":          pickupLat,
		"pickup_lng":          pickupLng,
		"dropoff_lat":         dropoffLat,
		"dropoff_lng":         dropoffLng,
	}
	if stops != nil {
		createBody["stops"] = stops
	}
	createResp := ts.DoRequest("POST", "/api/v1/rides", riderToken, createBody)
	createResp.AssertStatus(t, http.StatusCreated)
	var createResult struct {
		Ride struct{ ID string } `json:"ride"`
	}
	testutil.ParseJSON(t, createResp.Body, &createResult)
	rideID := createResult.Ride.ID

	// Rider sees the pending push (US-5).
	msg := testutil.ReadWSMessage(t, riderConn)
	if msg["type"] != "ride.updated" || msg["data"].(map[string]interface{})["status"] != "pending" {
		t.Fatalf("expected pending ride.updated push, got %v", msg)
	}

	// The driver receives the offer and accepts over WebSocket (US-D5/US-D6).
	offer := testutil.ReadWSMessage(t, driverConn)
	if offer["type"] != "ride.offer" {
		t.Fatalf("expected ride.offer, got %v", offer["type"])
	}
	if err := driverConn.WriteJSON(map[string]interface{}{
		"type": "ride.accept",
		"data": map[string]string{"ride_id": rideID},
	}); err != nil {
		t.Fatalf("failed to send ride.accept: %v", err)
	}

	msg = testutil.ReadWSMessage(t, riderConn)
	if msg["type"] != "ride.updated" {
		t.Fatalf("expected ride.updated, got %v", msg["type"])
	}
	accepted := msg["data"].(map[string]interface{})
	if accepted["status"] != "accepted" {
		t.Fatalf("expected status 'accepted', got %v", accepted["status"])
	}

	return riderConn, riderToken, driverToken, rideID, accepted
}

// lifeCoords returns ride + driver coordinates unique to a seed so that
// drivers left over from earlier lifecycle tests stay outside the dispatch
// search radius (which grows up to 10 km) instead of stealing the current
// ride's offer.
func lifeCoords(t *testing.T, seed int) (pickupLat, pickupLng, dropoffLat, dropoffLng, driverLat, driverLng float64) {
	t.Helper()
	offset := float64(seed-900) * 0.5
	pickupLat = 40.7128 + offset
	pickupLng = -74.0060
	dropoffLat = 40.7580 + offset
	dropoffLng = -73.9855
	// ~222 m from the pickup: inside the dispatch search radius but outside the
	// 80 m accept-time arrival geofence (api_plans/STATUS.md [arrival]),
	// so accept lands on "accepted" and the lifecycle tests drive driver_arrived
	// through the explicit advance path.
	driverLat = pickupLat + 0.002
	driverLng = pickupLng
	return pickupLat, pickupLng, dropoffLat, dropoffLng, driverLat, driverLng
}

func TestRideCancelBeforeAccept(t *testing.T) {
	ts.PostJSON("/api/v1/auth/register", map[string]string{
		"email":    "rider.cancel@test.com",
		"phone":    "+1212121212",
		"password": "SecurePass1",
	})
	loginResp := ts.PostJSON("/api/v1/auth/login", map[string]string{
		"email":    "rider.cancel@test.com",
		"password": "SecurePass1",
	})
	var loginResult struct {
		AccessToken string `json:"access_token"`
	}
	testutil.ParseJSON(t, loginResp.Body, &loginResult)
	token := loginResult.AccessToken

	createResp := ts.DoRequest("POST", "/api/v1/rides", token, map[string]any{
		"payment_method_type": "cash",
		"pickup_lat":          40.7128,
		"pickup_lng":          -74.0060,
		"dropoff_lat":         40.7580,
		"dropoff_lng":         -73.9855,
	})
	var createResult struct {
		Ride struct {
			ID        string    `json:"id"`
			UpdatedAt time.Time `json:"updated_at"`
		} `json:"ride"`
	}
	testutil.ParseJSON(t, createResp.Body, &createResult)

	resp := ts.DoRequest("POST", "/api/v1/rides/"+createResult.Ride.ID+"/cancel", token, map[string]string{"reason_code": "other"})
	resp.AssertStatus(t, http.StatusOK)
	resp.AssertJSONHas(t, "ride.status", "cancelled")
	resp.AssertJSONHas(t, "ride.cancelled_at")
	var cancelResult struct {
		Ride struct {
			UpdatedAt time.Time `json:"updated_at"`
		} `json:"ride"`
	}
	testutil.ParseJSON(t, resp.Body, &cancelResult)
	if !cancelResult.Ride.UpdatedAt.After(createResult.Ride.UpdatedAt) {
		t.Fatalf("cancel updated_at = %v, want after create updated_at %v",
			cancelResult.Ride.UpdatedAt, createResult.Ride.UpdatedAt)
	}
}

func TestRideCurrentReturnsNullWhenIdle(t *testing.T) {
	ts.PostJSON("/api/v1/auth/register", map[string]string{
		"email":    "rider.idle@test.com",
		"phone":    "+1313131313",
		"password": "SecurePass1",
	})
	loginResp := ts.PostJSON("/api/v1/auth/login", map[string]string{
		"email":    "rider.idle@test.com",
		"password": "SecurePass1",
	})
	var loginResult struct {
		AccessToken string `json:"access_token"`
	}
	testutil.ParseJSON(t, loginResp.Body, &loginResult)

	resp := ts.DoRequest("GET", "/api/v1/rides/current", loginResult.AccessToken, nil)
	resp.AssertStatus(t, http.StatusOK)

	// The name claims null: assert the value, not merely the presence of the key.
	var current struct {
		Ride interface{} `json:"ride"`
	}
	testutil.ParseJSON(t, resp.Body, &current)
	if current.Ride != nil {
		t.Errorf("ride = %v, want null when the rider has no active ride", current.Ride)
	}
}

func TestRideRequestRejectsMissingFields(t *testing.T) {
	ts.PostJSON("/api/v1/auth/register", map[string]string{
		"email":    "rider.missing@test.com",
		"phone":    "+1414141414",
		"password": "SecurePass1",
	})
	loginResp := ts.PostJSON("/api/v1/auth/login", map[string]string{
		"email":    "rider.missing@test.com",
		"password": "SecurePass1",
	})
	var loginResult struct {
		AccessToken string `json:"access_token"`
	}
	testutil.ParseJSON(t, loginResp.Body, &loginResult)

	resp := ts.DoRequest("POST", "/api/v1/rides", loginResult.AccessToken, map[string]string{})
	resp.AssertStatus(t, http.StatusUnprocessableEntity)
}

func TestRideHistoryPagination(t *testing.T) {
	token := registerAndLogin(t, "rider.pages@test.com", "+1515151515")

	const numRides = 3
	createdIDs := make([]string, 0, numRides)
	for i := 0; i < numRides; i++ {
		createResp := ts.DoRequest("POST", "/api/v1/rides", token, map[string]any{
			"payment_method_type": "cash",
			"pickup_lat":          40.7128,
			"pickup_lng":          -74.0060,
			"dropoff_lat":         40.7580,
			"dropoff_lng":         -73.9855,
		})
		createResp.AssertStatus(t, http.StatusCreated)
		var createResult struct {
			Ride struct {
				ID string `json:"id"`
			} `json:"ride"`
		}
		testutil.ParseJSON(t, createResp.Body, &createResult)
		createdIDs = append(createdIDs, createResult.Ride.ID)
	}

	type historyResponse struct {
		Rides []struct {
			ID string `json:"id"`
		} `json:"rides"`
		Stops      map[string]interface{} `json:"stops"`
		NextCursor string                 `json:"next_cursor"`
		HasMore    bool                   `json:"has_more"`
	}

	// Default limit returns all rides newest first, with cursor metadata and
	// no legacy page fields.
	resp := ts.DoRequest("GET", "/api/v1/rides/history", token, nil)
	resp.AssertStatus(t, http.StatusOK)
	var all historyResponse
	testutil.ParseJSON(t, resp.Body, &all)
	if len(all.Rides) != numRides {
		t.Fatalf("default history returned %d rides, want %d", len(all.Rides), numRides)
	}
	if all.Rides[0].ID != createdIDs[numRides-1] {
		t.Errorf("newest ride = %s, want %s", all.Rides[0].ID, createdIDs[numRides-1])
	}
	if all.HasMore || all.NextCursor != "" || len(all.Stops) != numRides {
		t.Fatalf("default history has_more=%v cursor=%q stops=%d", all.HasMore, all.NextCursor, len(all.Stops))
	}
	assertCursorMeta(t, resp.Body, false, false)

	// Walk pages with limit=1: no duplicate or skipped rides, final page omits
	// next_cursor and sets has_more=false.
	var cursorValue string
	seen := map[string]bool{}
	for page := 1; page <= numRides; page++ {
		url := "/api/v1/rides/history?limit=1"
		if cursorValue != "" {
			url += "&cursor=" + cursorValue
		}
		p := ts.DoRequest("GET", url, token, nil)
		p.AssertStatus(t, http.StatusOK)
		var body historyResponse
		testutil.ParseJSON(t, p.Body, &body)
		if len(body.Rides) != 1 {
			t.Fatalf("page %d returned %d rides, want 1", page, len(body.Rides))
		}
		if seen[body.Rides[0].ID] {
			t.Fatalf("page %d duplicated ride %s", page, body.Rides[0].ID)
		}
		seen[body.Rides[0].ID] = true
		if page < numRides {
			if !body.HasMore || body.NextCursor == "" {
				t.Fatalf("page %d has_more=%v cursor=%q, want more + cursor", page, body.HasMore, body.NextCursor)
			}
			assertCursorMeta(t, p.Body, true, true)
		} else {
			if body.HasMore || body.NextCursor != "" {
				t.Fatalf("final page has_more=%v cursor=%q, want false/empty", body.HasMore, body.NextCursor)
			}
			assertCursorMeta(t, p.Body, false, false)
		}
		cursorValue = body.NextCursor
	}
	if len(seen) != numRides {
		t.Fatalf("walked %d distinct rides, want %d (gap)", len(seen), numRides)
	}

	// Invalid limit/cursor are 422 VALIDATION_ERROR without the legacy fields.
	for _, q := range []string{"?limit=0", "?limit=-1", "?limit=abc"} {
		bad := ts.DoRequest("GET", "/api/v1/rides/history"+q, token, nil)
		assertValidationError(t, bad, http.StatusUnprocessableEntity, "Invalid limit")
	}
	for _, badCursor := range []string{"not-a-cursor", cursor.Encode(time.Now().UTC(), "not-a-uuid")} {
		bad := ts.DoRequest("GET", "/api/v1/rides/history?cursor="+badCursor, token, nil)
		assertValidationError(t, bad, http.StatusUnprocessableEntity, "Invalid cursor")
	}

	// Empty driver history is an empty final page with rides [] (never null)
	// and stops {} (never null).
	driverToken := registerDriver(t, "driver.pages@test.com", "+1515151516")
	driverResp := ts.DoRequest("GET", "/api/v1/driver/rides/history", driverToken, nil)
	driverResp.AssertStatus(t, http.StatusOK)
	obj := decodeJSONObject(t, driverResp.Body)
	if string(obj["rides"]) != "[]" {
		t.Errorf("empty driver history rides = %s, want []", obj["rides"])
	}
	if string(obj["stops"]) != "{}" {
		t.Errorf("empty driver history stops = %s, want {}", obj["stops"])
	}
	assertCursorMeta(t, driverResp.Body, false, false)
}

// TestRideHistoryLegacyPaginationRejected pins the hard cutover guard on both
// history routes: page/per_page are always 422 VALIDATION_ERROR, even when
// supplied alongside valid cursor parameters.
func TestRideHistoryLegacyPaginationRejected(t *testing.T) {
	riderToken := registerAndLogin(t, "rider.history.legacy@test.com", "+1515151517")
	driverToken := registerDriver(t, "driver.history.legacy@test.com", "+1515151518")
	validCursor := cursor.Encode(time.Date(2026, 12, 28, 0, 0, 0, 0, time.UTC), "11111111-1111-1111-1111-111111111111")

	routes := []struct {
		path  string
		token string
	}{
		{"/api/v1/rides/history", riderToken},
		{"/api/v1/driver/rides/history", driverToken},
	}
	queries := []string{
		"?page=1",
		"?per_page=20",
		"?page=2&limit=1",
		"?per_page=10&cursor=" + validCursor,
		"?page=1&per_page=20&limit=5&cursor=" + validCursor,
	}
	for _, route := range routes {
		for _, q := range queries {
			resp := ts.DoRequest("GET", route.path+q, route.token, nil)
			assertValidationError(t, resp, http.StatusUnprocessableEntity, "Use limit and cursor for pagination")
		}
	}
}

func TestRideTipWithoutStoreFailsClosed(t *testing.T) {
	ts.PostJSON("/api/v1/auth/register", map[string]string{
		"email":    "rider.tip@test.com",
		"phone":    "+1616161616",
		"password": "SecurePass1",
	})
	loginResp := ts.PostJSON("/api/v1/auth/login", map[string]string{
		"email":    "rider.tip@test.com",
		"password": "SecurePass1",
	})
	var loginResult struct {
		AccessToken string `json:"access_token"`
	}
	testutil.ParseJSON(t, loginResp.Body, &loginResult)

	createResp := ts.DoRequest("POST", "/api/v1/rides", loginResult.AccessToken, map[string]any{
		"payment_method_type": "cash",
		"pickup_lat":          40.7128,
		"pickup_lng":          -74.006,
		"dropoff_lat":         40.758,
		"dropoff_lng":         -73.9855,
	})
	var createResult struct {
		Ride struct{ ID string } `json:"ride"`
	}
	testutil.ParseJSON(t, createResp.Body, &createResult)

	// The shared db-less harness does not inject a tip store; the endpoint must
	// fail closed instead of claiming the old payment-integration stub.
	resp := ts.DoRequest("POST", "/api/v1/rides/"+createResult.Ride.ID+"/tip", loginResult.AccessToken, map[string]int64{"amount_cents": 500})
	resp.AssertStatus(t, http.StatusInternalServerError)
	resp.AssertJSONHas(t, "error.code", "INTERNAL")
}
