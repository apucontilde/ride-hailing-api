package tests

import (
	"net/http"
	"testing"
	"time"

	"ride-hailing-api/tests/testutil"
)

func TestDriverRideQueue(t *testing.T) {
	ts.PostJSON("/api/v1/auth/register", map[string]string{
		"email":    "driver.queue@test.com",
		"phone":    "+2626262626",
		"password": "SecurePass1",
	})
	loginResp := ts.PostJSON("/api/v1/auth/login", map[string]string{
		"email":    "driver.queue@test.com",
		"password": "SecurePass1",
	})
	var loginResult struct {
		AccessToken string `json:"access_token"`
	}
	testutil.ParseJSON(t, loginResp.Body, &loginResult)
	token := loginResult.AccessToken

	ts.DoRequest("POST", "/api/v1/driver/register", token, nil)

	// Re-login after driver registration to get a JWT with role="driver"
	loginResp = ts.PostJSON("/api/v1/auth/login", map[string]string{
		"email":    "driver.queue@test.com",
		"password": "SecurePass1",
	})
	testutil.ParseJSON(t, loginResp.Body, &loginResult)
	token = loginResult.AccessToken

	resp := ts.DoRequest("GET", "/api/v1/driver/rides/queue", token, nil)
	resp.AssertStatus(t, http.StatusOK)
	resp.AssertJSONHas(t, "queue")
}

func TestDriverAcceptAlreadyTaken(t *testing.T) {
	srv := testutil.NewStrictTestServer(t)
	if srv == nil {
		return
	}
	defer srv.Close()

	const seed = 930
	riderToken := strictRider(t, srv, seed)
	driver1Token := strictDriver(t, srv, seed)
	driver2Token := strictDriver(t, srv, seed+1)
	pickupLat, pickupLng, dropoffLat, dropoffLng, driverLat, driverLng := offerCoords(seed)

	srv.DoRequest("PUT", "/api/v1/driver/me/status", driver1Token,
		map[string]string{"status": "online"}).AssertStatus(t, http.StatusOK)
	srv.DoRequest("PUT", "/api/v1/geo/driver/location", driver1Token, map[string]float64{
		"lat": driverLat, "lng": driverLng, "heading": 0, "speed": 0,
	}).AssertStatus(t, http.StatusNoContent)
	driver1Conn := srv.DialWS(t, driver1Token)
	defer func() { _ = driver1Conn.Close() }()

	createResp := srv.DoRequest("POST", "/api/v1/rides", riderToken, map[string]any{
		"payment_method_type": "cash",
		"pickup_lat":          pickupLat, "pickup_lng": pickupLng,
		"dropoff_lat": dropoffLat, "dropoff_lng": dropoffLng,
	})
	createResp.AssertStatus(t, http.StatusCreated)
	var createResult struct {
		Ride struct{ ID string } `json:"ride"`
	}
	testutil.ParseJSON(t, createResp.Body, &createResult)
	rideID := createResult.Ride.ID

	offer, err := testutil.TryReadWSMessage(driver1Conn, 5*time.Second)
	if err != nil || offer == nil || offer["type"] != "ride.offer" {
		t.Fatalf("expected ride.offer for driver1, got %v (err=%v)", offer, err)
	}

	srv.DoRequest("POST", "/api/v1/driver/rides/"+rideID+"/accept", driver1Token, nil).
		AssertStatus(t, http.StatusOK)

	// A driver without a live offer cannot accept (no force-assign hole): the
	// offered driver already consumed the offer, so driver2 gets 404.
	secondAccept := srv.DoRequest("POST", "/api/v1/driver/rides/"+rideID+"/accept", driver2Token, nil)
	secondAccept.AssertStatus(t, http.StatusNotFound)
	secondAccept.AssertJSONHas(t, "error.code", "NOT_FOUND")
	secondAccept.AssertJSONHas(t, "error.message", "no active offer for this ride")
}
