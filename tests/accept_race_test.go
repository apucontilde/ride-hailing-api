package tests

import (
	"database/sql"
	"fmt"
	"net/http"
	"testing"
	"time"

	"github.com/gorilla/websocket"

	"ride-hailing-api/internal/repository"
	"ride-hailing-api/tests/testutil"
)

type offerFixture struct {
	riderToken  string
	driverToken string
	driverID    string
	rideID      string
	riderConn   *websocket.Conn
	driverConn  *websocket.Conn
}

// setupOfferFixture drives the real offer path on an isolated strict server:
// driver online + fresh position + live socket, rider live socket, ride
// created, rider pending consumed and driver ride.offer consumed (so the offer
// is parked on the server).
func setupOfferFixture(t *testing.T, srv *testutil.TestServer, seed int) *offerFixture {
	t.Helper()
	riderToken := strictRider(t, srv, seed)
	driverToken := strictDriver(t, srv, seed)
	pickupLat, pickupLng, dropoffLat, dropoffLng, driverLat, driverLng := offerCoords(seed)

	srv.DoRequest("PUT", "/api/v1/driver/me/status", driverToken,
		map[string]string{"status": "online"}).AssertStatus(t, http.StatusOK)
	srv.DoRequest("PUT", "/api/v1/geo/driver/location", driverToken, map[string]float64{
		"lat": driverLat, "lng": driverLng, "heading": 0, "speed": 0,
	}).AssertStatus(t, http.StatusNoContent)

	driverConn := srv.DialWS(t, driverToken)
	t.Cleanup(func() { _ = driverConn.Close() })
	riderConn := srv.DialWS(t, riderToken)
	t.Cleanup(func() { _ = riderConn.Close() })

	createResp := srv.DoRequest("POST", "/api/v1/rides", riderToken, map[string]any{
		"payment_method_type": "cash",
		"pickup_lat":          pickupLat, "pickup_lng": pickupLng,
		"dropoff_lat": dropoffLat, "dropoff_lng": dropoffLng,
	})
	createResp.AssertStatus(t, http.StatusCreated)
	var created struct {
		Ride struct {
			ID string `json:"id"`
		} `json:"ride"`
	}
	testutil.ParseJSON(t, createResp.Body, &created)

	pending := testutil.ReadWSMessage(t, riderConn)
	if pending["type"] != "ride.updated" {
		t.Fatalf("rider first frame = %v, want ride.updated pending", pending["type"])
	}
	offer, err := testutil.TryReadWSMessage(driverConn, 5*time.Second)
	if err != nil || offer == nil {
		t.Fatalf("expected ride.offer within 5s, got %v (err=%v)", offer, err)
	}
	if offer["type"] != "ride.offer" {
		t.Fatalf("driver first frame = %v, want ride.offer", offer["type"])
	}

	driverID := ""
	if ids := srv.GeoRepo.DriverIDs(); len(ids) == 1 {
		driverID = ids[0]
	}
	return &offerFixture{
		riderToken:  riderToken,
		driverToken: driverToken,
		driverID:    driverID,
		rideID:      created.Ride.ID,
		riderConn:   riderConn,
		driverConn:  driverConn,
	}
}

func wsAcceptFrame(rideID string) map[string]interface{} {
	return map[string]interface{}{
		"type": "ride.accept",
		"data": map[string]string{"ride_id": rideID},
	}
}

func readWSFrameOfType(t *testing.T, conn *websocket.Conn, want string, within time.Duration) map[string]interface{} {
	t.Helper()
	deadline := time.Now().Add(within)
	var seen []string
	for {
		remaining := time.Until(deadline)
		if remaining <= 0 {
			t.Fatalf("did not receive %s within %s; saw %v", want, within, seen)
		}
		msg, err := testutil.TryReadWSMessage(conn, remaining)
		if err != nil {
			t.Fatalf("websocket read waiting for %s: %v (saw %v)", want, err, seen)
		}
		if msg == nil {
			t.Fatalf("timed out waiting for %s; saw %v", want, seen)
		}
		seen = append(seen, fmt.Sprint(msg["type"]))
		if msg["type"] == want {
			return msg
		}
	}
}

func assertAcceptFailedFrame(t *testing.T, msg map[string]interface{}, rideID, code, message string) {
	t.Helper()
	if msg["type"] != "ride.accept_failed" {
		t.Fatalf("type = %v, want ride.accept_failed", msg["type"])
	}
	data, ok := msg["data"].(map[string]interface{})
	if !ok {
		t.Fatalf("data = %T, want object", msg["data"])
	}
	if data["ride_id"] != rideID {
		t.Errorf("ride_id = %v, want %s", data["ride_id"], rideID)
	}
	if data["code"] != code {
		t.Errorf("code = %v, want %s", data["code"], code)
	}
	if data["message"] != message {
		t.Errorf("message = %v, want %q", data["message"], message)
	}
}

func assertOfferClosedFrame(t *testing.T, msg map[string]interface{}, rideID, reason string) {
	t.Helper()
	if msg["type"] != "ride.offer_closed" {
		t.Fatalf("type = %v, want ride.offer_closed", msg["type"])
	}
	data, ok := msg["data"].(map[string]interface{})
	if !ok {
		t.Fatalf("data = %T, want object", msg["data"])
	}
	if data["ride_id"] != rideID {
		t.Errorf("ride_id = %v, want %s", data["ride_id"], rideID)
	}
	if data["reason"] != reason {
		t.Errorf("reason = %v, want %q", data["reason"], reason)
	}
}

func TestWSAcceptExactlyOnceAndDuplicateFails(t *testing.T) {
	srv := testutil.NewStrictTestServer(t)
	if srv == nil {
		return
	}
	defer srv.Close()
	f := setupOfferFixture(t, srv, 970)

	if err := f.driverConn.WriteJSON(wsAcceptFrame(f.rideID)); err != nil {
		t.Fatalf("write WS accept: %v", err)
	}
	accepted := readWSFrameOfType(t, f.riderConn, "ride.updated", 3*time.Second)
	data := accepted["data"].(map[string]interface{})
	if data["status"] != "accepted" {
		t.Fatalf("rider accepted status = %v, want accepted", data["status"])
	}

	rideResp := srv.DoRequest("GET", "/api/v1/rides/"+f.rideID, f.riderToken, nil)
	rideResp.AssertStatus(t, http.StatusOK)
	rideResp.AssertJSONHas(t, "ride.status", "accepted")
	acceptedEvents := 0
	for _, ev := range srv.RideRepo.EventsForRide(f.rideID) {
		if ev.ToStatus == "accepted" {
			acceptedEvents++
		}
	}
	if acceptedEvents != 1 {
		t.Fatalf("accepted events = %d, want exactly 1", acceptedEvents)
	}

	// A second WS accept must not assign again or lie about success.
	if err := f.driverConn.WriteJSON(wsAcceptFrame(f.rideID)); err != nil {
		t.Fatalf("write duplicate WS accept: %v", err)
	}
	failed := readWSFrameOfType(t, f.driverConn, "ride.accept_failed", 3*time.Second)
	assertAcceptFailedFrame(t, failed, f.rideID, "OFFER_EXPIRED", "this offer has expired")
	acceptedEvents = 0
	for _, ev := range srv.RideRepo.EventsForRide(f.rideID) {
		if ev.ToStatus == "accepted" {
			acceptedEvents++
		}
	}
	if acceptedEvents != 1 {
		t.Fatalf("accepted events after duplicate = %d, want 1", acceptedEvents)
	}
}

func TestWSAcceptFailedFrameOnExpiredOffer(t *testing.T) {
	srv := testutil.NewStrictTestServer(t)
	if srv == nil {
		return
	}
	defer srv.Close()
	const seed = 971
	riderToken := strictRider(t, srv, seed)
	driverToken := strictDriver(t, srv, seed)
	driverConn := srv.DialWS(t, driverToken)
	defer func() { _ = driverConn.Close() }()

	createResp := srv.DoRequest("POST", "/api/v1/rides", riderToken, map[string]any{
		"payment_method_type": "cash",
		"pickup_lat":          40.7128, "pickup_lng": -74.0060,
		"dropoff_lat": 40.7580, "dropoff_lng": -73.9855,
	})
	createResp.AssertStatus(t, http.StatusCreated)
	var created struct {
		Ride struct {
			ID string `json:"id"`
		} `json:"ride"`
	}
	testutil.ParseJSON(t, createResp.Body, &created)

	if err := driverConn.WriteJSON(wsAcceptFrame(created.Ride.ID)); err != nil {
		t.Fatalf("write WS accept: %v", err)
	}
	failed := readWSFrameOfType(t, driverConn, "ride.accept_failed", 3*time.Second)
	assertAcceptFailedFrame(t, failed, created.Ride.ID, "OFFER_EXPIRED", "this offer has expired")
}

func TestWSAcceptFailedFrameNotOffered(t *testing.T) {
	srv := testutil.NewStrictTestServer(t)
	if srv == nil {
		return
	}
	defer srv.Close()
	f := setupOfferFixture(t, srv, 972)
	otherDriverToken := strictDriver(t, srv, 973)
	otherConn := srv.DialWS(t, otherDriverToken)
	defer func() { _ = otherConn.Close() }()

	if err := otherConn.WriteJSON(wsAcceptFrame(f.rideID)); err != nil {
		t.Fatalf("write WS accept from other driver: %v", err)
	}
	failed := readWSFrameOfType(t, otherConn, "ride.accept_failed", 3*time.Second)
	assertAcceptFailedFrame(t, failed, f.rideID, "NOT_OFFERED", "this offer was not sent to you")

	// The ride is still pending and the offered driver's offer is untouched.
	rideResp := srv.DoRequest("GET", "/api/v1/rides/"+f.rideID, f.riderToken, nil)
	rideResp.AssertStatus(t, http.StatusOK)
	rideResp.AssertJSONHas(t, "ride.status", "pending")

	acceptResp := srv.DoRequest("POST", "/api/v1/driver/rides/"+f.rideID+"/accept", f.driverToken, nil)
	acceptResp.AssertStatus(t, http.StatusOK)
	acceptResp.AssertJSONHas(t, "message", "ride accepted")
}

func TestWSAcceptFailedFrameRideNotPending(t *testing.T) {
	srv := testutil.NewStrictTestServer(t)
	if srv == nil {
		return
	}
	defer srv.Close()
	f := setupOfferFixture(t, srv, 974)

	// Simulate the cancel status write committing while the offer is still
	// parked (before withdrawal); acceptRide then loses the conditional write.
	if updated, err := srv.RideRepo.UpdateRideStatusFrom(
		f.rideID, []string{"pending"}, "cancelled", nil); err != nil || !updated {
		t.Fatalf("mark ride cancelled = (%v, %v), want (true, nil)", updated, err)
	}

	if err := f.driverConn.WriteJSON(wsAcceptFrame(f.rideID)); err != nil {
		t.Fatalf("write WS accept: %v", err)
	}
	failed := readWSFrameOfType(t, f.driverConn, "ride.accept_failed", 3*time.Second)
	assertAcceptFailedFrame(t, failed, f.rideID, "RIDE_NOT_PENDING", "this ride is no longer available")

	// On a non-pending failure the accepting driver also gets a terminal
	// ride.updated with the current status (it was sent before accept_failed,
	// so read it tolerantly).
	rideResp := srv.DoRequest("GET", "/api/v1/rides/"+f.rideID, f.riderToken, nil)
	rideResp.AssertStatus(t, http.StatusOK)
	rideResp.AssertJSONHas(t, "ride.status", "cancelled")
}

func TestWSOfferClosedOnRiderCancelAndOfferedDriverNotified(t *testing.T) {
	srv := testutil.NewStrictTestServer(t)
	if srv == nil {
		return
	}
	defer srv.Close()
	f := setupOfferFixture(t, srv, 975)

	cancelResp := srv.DoRequest("POST", "/api/v1/rides/"+f.rideID+"/cancel", f.riderToken, map[string]string{"reason_code": "other"})
	cancelResp.AssertStatus(t, http.StatusOK)
	cancelResp.AssertJSONHas(t, "ride.status", "cancelled")
	cancelResp.AssertJSONHas(t, "ride.cancelled_at")

	closed := readWSFrameOfType(t, f.driverConn, "ride.offer_closed", 3*time.Second)
	assertOfferClosedFrame(t, closed, f.rideID, "cancelled")

	updated := readWSFrameOfType(t, f.driverConn, "ride.updated", 3*time.Second)
	data := updated["data"].(map[string]interface{})
	if data["status"] != "cancelled" {
		t.Errorf("driver terminal status = %v, want cancelled", data["status"])
	}
	if data["cancelled_by"] != "rider" {
		t.Errorf("cancelled_by = %v, want rider", data["cancelled_by"])
	}
	if data["ride_id"] != f.rideID {
		t.Errorf("ride_id = %v, want %s", data["ride_id"], f.rideID)
	}
}

func TestWSCancelAfterAcceptReachesAssignedDriver(t *testing.T) {
	srv := testutil.NewStrictTestServer(t)
	if srv == nil {
		return
	}
	defer srv.Close()
	f := setupOfferFixture(t, srv, 976)

	acceptResp := srv.DoRequest("POST", "/api/v1/driver/rides/"+f.rideID+"/accept", f.driverToken, nil)
	acceptResp.AssertStatus(t, http.StatusOK)
	// Consume the accepted broadcast from the driver socket.
	accepted := readWSFrameOfType(t, f.driverConn, "ride.updated", 3*time.Second)
	if accepted["data"].(map[string]interface{})["status"] != "accepted" {
		t.Fatalf("expected accepted broadcast, got %v", accepted)
	}

	cancelResp := srv.DoRequest("POST", "/api/v1/rides/"+f.rideID+"/cancel", f.riderToken, map[string]string{"reason_code": "other"})
	cancelResp.AssertStatus(t, http.StatusOK)
	cancelResp.AssertJSONHas(t, "ride.status", "cancelled")
	if f.driverID != "" {
		cancelResp.AssertJSONHas(t, "ride.driver_id", f.driverID)
	}

	updated := readWSFrameOfType(t, f.driverConn, "ride.updated", 3*time.Second)
	data := updated["data"].(map[string]interface{})
	if data["status"] != "cancelled" || data["cancelled_by"] != "rider" {
		t.Errorf("assigned driver cancel broadcast = %v", data)
	}
}

func TestAcceptRideHandlerStatuses(t *testing.T) {
	t.Run("malformed id 422", func(t *testing.T) {
		srv := testutil.NewStrictTestServer(t)
		if srv == nil {
			return
		}
		defer srv.Close()
		driverToken := strictDriver(t, srv, 977)
		resp := srv.DoRequest("POST", "/api/v1/driver/rides/not-a-uuid/accept", driverToken, nil)
		resp.AssertStatus(t, http.StatusUnprocessableEntity)
		resp.AssertJSONHas(t, "error.code", "VALIDATION_ERROR")
		resp.AssertJSONHas(t, "error.message", "invalid ride id")
	})

	t.Run("no offer 404", func(t *testing.T) {
		srv := testutil.NewStrictTestServer(t)
		if srv == nil {
			return
		}
		defer srv.Close()
		riderToken := strictRider(t, srv, 978)
		driverToken := strictDriver(t, srv, 978)
		createResp := srv.DoRequest("POST", "/api/v1/rides", riderToken, map[string]any{
			"payment_method_type": "cash",
			"pickup_lat":          40.7128, "pickup_lng": -74.0060,
			"dropoff_lat": 40.7580, "dropoff_lng": -73.9855,
		})
		createResp.AssertStatus(t, http.StatusCreated)
		var created struct {
			Ride struct {
				ID string `json:"id"`
			} `json:"ride"`
		}
		testutil.ParseJSON(t, createResp.Body, &created)

		resp := srv.DoRequest("POST", "/api/v1/driver/rides/"+created.Ride.ID+"/accept", driverToken, nil)
		resp.AssertStatus(t, http.StatusNotFound)
		resp.AssertJSONHas(t, "error.code", "NOT_FOUND")
		resp.AssertJSONHas(t, "error.message", "no active offer for this ride")
	})

	t.Run("cancelled with parked offer 409", func(t *testing.T) {
		srv := testutil.NewStrictTestServer(t)
		if srv == nil {
			return
		}
		defer srv.Close()
		f := setupOfferFixture(t, srv, 979)
		if updated, err := srv.RideRepo.UpdateRideStatusFrom(
			f.rideID, []string{"pending"}, "cancelled", nil); err != nil || !updated {
			t.Fatalf("mark ride cancelled = (%v, %v), want (true, nil)", updated, err)
		}
		resp := srv.DoRequest("POST", "/api/v1/driver/rides/"+f.rideID+"/accept", f.driverToken, nil)
		resp.AssertStatus(t, http.StatusConflict)
		resp.AssertJSONHas(t, "error.code", "CONFLICT")
		resp.AssertJSONHas(t, "error.message", "ride is no longer available")
	})

	t.Run("wrapped repository conflict 409", func(t *testing.T) {
		srv := testutil.NewStrictTestServer(t)
		if srv == nil {
			return
		}
		defer srv.Close()
		f := setupOfferFixture(t, srv, 980)
		srv.RideRepo.SetFailNext(fmt.Errorf("accept ride: %w: %w", repository.ErrConflict, sql.ErrNoRows))

		resp := srv.DoRequest("POST", "/api/v1/driver/rides/"+f.rideID+"/accept", f.driverToken, nil)
		resp.AssertStatus(t, http.StatusConflict)
		resp.AssertJSONHas(t, "error.code", "CONFLICT")
		resp.AssertJSONHas(t, "error.message", "ride is no longer available")
	})
}
