package tests

import (
	"net/http"
	"testing"
	"time"

	"ride-hailing-api/tests/testutil"
)

func TestWSRiderReceivesRideCreated(t *testing.T) {
	ts.PostJSON("/api/v1/auth/register", map[string]string{
		"email":    "ws.created@test.com",
		"phone":    "+9191919191",
		"password": "SecurePass1",
	})
	loginResp := ts.PostJSON("/api/v1/auth/login", map[string]string{
		"email":    "ws.created@test.com",
		"password": "SecurePass1",
	})
	var loginResult struct {
		AccessToken string `json:"access_token"`
	}
	testutil.ParseJSON(t, loginResp.Body, &loginResult)
	token := loginResult.AccessToken

	conn := ts.DialWS(t, token)
	defer func() { _ = conn.Close() }()

	createResp := ts.DoRequest("POST", "/api/v1/rides", token, map[string]any{
		"payment_method_type": "cash",
		"pickup_lat":          40.7128,
		"pickup_lng":          -74.0060,
		"dropoff_lat":         40.7580,
		"dropoff_lng":         -73.9855,
	})
	createResp.AssertStatus(t, http.StatusCreated)

	msg := testutil.ReadWSMessage(t, conn)
	if msg["type"] != "ride.updated" {
		t.Errorf("expected type 'ride.updated', got %v", msg["type"])
	}
	data := msg["data"].(map[string]interface{})
	if data["status"] != "pending" {
		t.Errorf("expected status 'pending', got %v", data["status"])
	}
	if data["ride_id"] == "" {
		t.Error("expected ride_id to be non-empty")
	}
	if data["version"] != float64(1) {
		t.Errorf("expected create frame version 1, got %v", data["version"])
	}
}

func TestWSRiderReceivesDriverAccept(t *testing.T) {
	srv := testutil.NewStrictTestServer(t)
	if srv == nil {
		return
	}
	defer srv.Close()

	const seed = 932
	riderToken := strictRider(t, srv, seed)
	driverToken := strictDriver(t, srv, seed)
	pickupLat, pickupLng, dropoffLat, dropoffLng, driverLat, driverLng := offerCoords(seed)

	srv.DoRequest("PUT", "/api/v1/driver/me/status", driverToken,
		map[string]string{"status": "online"}).AssertStatus(t, http.StatusOK)
	srv.DoRequest("PUT", "/api/v1/geo/driver/location", driverToken, map[string]float64{
		"lat": driverLat, "lng": driverLng, "heading": 0, "speed": 0,
	}).AssertStatus(t, http.StatusNoContent)

	driverConn := srv.DialWS(t, driverToken)
	defer func() { _ = driverConn.Close() }()
	conn := srv.DialWS(t, riderToken)
	defer func() { _ = conn.Close() }()

	createResp := srv.DoRequest("POST", "/api/v1/rides", riderToken, map[string]any{
		"payment_method_type": "cash",
		"pickup_lat":          pickupLat, "pickup_lng": pickupLng,
		"dropoff_lat": dropoffLat, "dropoff_lng": dropoffLng,
	})
	createResp.AssertStatus(t, http.StatusCreated)

	msg := testutil.ReadWSMessage(t, conn)
	if msg["type"] != "ride.updated" {
		t.Errorf("expected type 'ride.updated', got %v", msg["type"])
	}
	data := msg["data"].(map[string]interface{})
	if data["status"] != "pending" {
		t.Errorf("expected status 'pending', got %v", data["status"])
	}

	var createResult struct {
		Ride struct{ ID string } `json:"ride"`
	}
	testutil.ParseJSON(t, createResp.Body, &createResult)

	offer, err := testutil.TryReadWSMessage(driverConn, 5*time.Second)
	if err != nil || offer == nil || offer["type"] != "ride.offer" {
		t.Fatalf("expected ride.offer for driver, got %v (err=%v)", offer, err)
	}

	acceptResp := srv.DoRequest("POST", "/api/v1/driver/rides/"+createResult.Ride.ID+"/accept", driverToken, nil)
	acceptResp.AssertStatus(t, http.StatusOK)

	msg = testutil.ReadWSMessage(t, conn)
	if msg["type"] != "ride.updated" {
		t.Errorf("expected type 'ride.updated', got %v", msg["type"])
	}
	data = msg["data"].(map[string]interface{})
	if data["status"] != "accepted" {
		t.Errorf("expected status 'accepted', got %v", data["status"])
	}
	if data["ride_id"] != createResult.Ride.ID {
		t.Errorf("expected ride_id %s, got %v", createResult.Ride.ID, data["ride_id"])
	}
	if data["version"] != float64(2) {
		t.Errorf("expected accept frame version 2, got %v", data["version"])
	}

	destResp := srv.DoRequest("PUT", "/api/v1/rides/"+createResult.Ride.ID+"/destination", riderToken,
		map[string]any{"lat": dropoffLat + 0.001, "lng": dropoffLng + 0.001, "address": "Updated Destination"})
	destResp.AssertStatus(t, http.StatusOK)

	msg = testutil.ReadWSMessage(t, conn)
	if msg["type"] != "ride.updated" {
		t.Errorf("expected type 'ride.updated', got %v", msg["type"])
	}
	data = msg["data"].(map[string]interface{})
	if data["status"] != "accepted" {
		t.Errorf("expected destination frame status 'accepted', got %v", data["status"])
	}
	if data["version"] != float64(3) {
		t.Errorf("expected destination frame version 3, got %v", data["version"])
	}

	statusResp := srv.DoRequest("PUT", "/api/v1/driver/rides/"+createResult.Ride.ID+"/status", driverToken,
		map[string]string{"status": "driver_arrived"})
	statusResp.AssertStatus(t, http.StatusOK)

	msg = testutil.ReadWSMessage(t, conn)
	if msg["type"] != "ride.updated" {
		t.Errorf("expected type 'ride.updated', got %v", msg["type"])
	}
	data = msg["data"].(map[string]interface{})
	if data["status"] != "driver_arrived" {
		t.Errorf("expected status 'driver_arrived', got %v", data["status"])
	}
	if data["version"] != float64(4) {
		t.Errorf("expected status frame version 4, got %v", data["version"])
	}
}

func TestWSRiderReceivesCancel(t *testing.T) {
	ts.PostJSON("/api/v1/auth/register", map[string]string{
		"email":    "ws.cancel.rider@test.com",
		"phone":    "+9494949494",
		"password": "SecurePass1",
	})
	loginResp := ts.PostJSON("/api/v1/auth/login", map[string]string{
		"email":    "ws.cancel.rider@test.com",
		"password": "SecurePass1",
	})
	var loginResult struct {
		AccessToken string `json:"access_token"`
	}
	testutil.ParseJSON(t, loginResp.Body, &loginResult)
	token := loginResult.AccessToken

	conn := ts.DialWS(t, token)
	defer func() { _ = conn.Close() }()

	createResp := ts.DoRequest("POST", "/api/v1/rides", token, map[string]any{
		"payment_method_type": "cash",
		"pickup_lat":          40.7128,
		"pickup_lng":          -74.0060,
		"dropoff_lat":         40.7580,
		"dropoff_lng":         -73.9855,
	})
	createResp.AssertStatus(t, http.StatusCreated)

	var createResult struct {
		Ride struct{ ID string } `json:"ride"`
	}
	testutil.ParseJSON(t, createResp.Body, &createResult)

	msg := testutil.ReadWSMessage(t, conn)
	if msg["type"] != "ride.updated" {
		t.Errorf("expected type 'ride.updated', got %v", msg["type"])
	}
	data := msg["data"].(map[string]interface{})
	if data["status"] != "pending" {
		t.Errorf("expected status 'pending', got %v", data["status"])
	}

	cancelResp := ts.DoRequest("POST", "/api/v1/rides/"+createResult.Ride.ID+"/cancel", token, map[string]string{"reason_code": "other"})
	cancelResp.AssertStatus(t, http.StatusOK)

	msg = testutil.ReadWSMessage(t, conn)
	if msg["type"] != "ride.updated" {
		t.Errorf("expected type 'ride.updated', got %v", msg["type"])
	}
	data = msg["data"].(map[string]interface{})
	if data["status"] != "cancelled" {
		t.Errorf("expected status 'cancelled', got %v", data["status"])
	}
	if data["cancelled_by"] != "rider" {
		t.Errorf("expected cancelled_by 'rider', got %v", data["cancelled_by"])
	}
	if data["version"] == nil {
		t.Error("expected cancel frame to carry the authoritative ride version")
	}
}
