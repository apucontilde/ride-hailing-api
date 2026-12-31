package tests

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"
	"time"

	"ride-hailing-api/tests/testutil"
)

// TestOfferSnapshotPrivacyAndRESTAuthorizationBoundary pins the locked
// api_plans/STATUS.md [offer] contract end to end:
//   - the WS ride.offer data payload is the rich privacy-safe snapshot (expiry,
//     timeout, distances/ETAs, stops_count, payout) with no exact addresses,
//     coordinates or legacy eta_seconds;
//   - before accept the offered (still unassigned) driver cannot read the ride
//     via REST (hidden 404 — no offer-scoped REST widening);
//   - after accept the assigned driver can read the full ride with exact
//     addresses through the existing endpoint.
func TestOfferSnapshotPrivacyAndRESTAuthorizationBoundary(t *testing.T) {
	srv := testutil.NewStrictTestServer(t)
	if srv == nil {
		return
	}
	defer srv.Close()

	const seed = 950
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

	const pickupAddress = "Exact Secret Pickup 123"
	const dropoffAddress = "Exact Secret Dropoff 456"
	const stopAddress = "Exact Secret Stop 789"
	stopLat, stopLng := pickupLat+0.001, pickupLng+0.001

	createResp := srv.DoRequest("POST", "/api/v1/rides", riderToken, map[string]interface{}{
		"payment_method_type": "cash",
		"pickup_lat":          pickupLat,
		"pickup_lng":          pickupLng,
		"dropoff_lat":         dropoffLat,
		"dropoff_lng":         dropoffLng,
		"pickup_address":      pickupAddress,
		"dropoff_address":     dropoffAddress,
		"stops": []map[string]interface{}{{
			"lat": stopLat, "lng": stopLng, "address": stopAddress,
		}},
	})
	createResp.AssertStatus(t, http.StatusCreated)
	var created struct {
		Ride struct {
			ID string `json:"id"`
		} `json:"ride"`
	}
	testutil.ParseJSON(t, createResp.Body, &created)
	rideID := created.Ride.ID

	offer, err := testutil.TryReadWSMessage(driverConn, 5*time.Second)
	if err != nil || offer == nil {
		t.Fatalf("expected ride.offer within 5s, got %v (err=%v)", offer, err)
	}
	if offer["type"] != "ride.offer" {
		t.Fatalf("driver first frame = %v, want ride.offer", offer["type"])
	}
	data, ok := offer["data"].(map[string]interface{})
	if !ok {
		t.Fatalf("offer data = %T, want object", offer["data"])
	}
	if data["ride_id"] != rideID {
		t.Errorf("ride_id = %v, want %s", data["ride_id"], rideID)
	}
	expiresAtText, _ := data["expires_at"].(string)
	expiresAt, parseErr := time.Parse(time.RFC3339Nano, expiresAtText)
	if parseErr != nil {
		t.Errorf("expires_at = %v, want RFC3339 timestamp: %v", data["expires_at"], parseErr)
	} else if delta := time.Until(expiresAt); delta < 20*time.Second || delta > 35*time.Second {
		t.Errorf("expires_at = %s (remaining %s), want ~30s from now", expiresAtText, delta)
	}
	if got, _ := data["offer_timeout_seconds"].(float64); got != 30 {
		t.Errorf("offer_timeout_seconds = %v, want 30", data["offer_timeout_seconds"])
	}
	// The mock navigation repo answers every leg with 5000 m / 454 s, so the
	// pickup leg and the two-leg stop itinerary are deterministic.
	if got, _ := data["pickup_distance_m"].(float64); got != 5000 {
		t.Errorf("pickup_distance_m = %v, want 5000", data["pickup_distance_m"])
	}
	if got, _ := data["pickup_eta_seconds"].(float64); got != 454 {
		t.Errorf("pickup_eta_seconds = %v, want 454", data["pickup_eta_seconds"])
	}
	if got, _ := data["trip_distance_m"].(float64); got != 10000 {
		t.Errorf("trip_distance_m = %v, want 10000 (pickup → stop → dropoff)", data["trip_distance_m"])
	}
	if got, _ := data["trip_eta_seconds"].(float64); got != 908 {
		t.Errorf("trip_eta_seconds = %v, want 908", data["trip_eta_seconds"])
	}
	if got, _ := data["stops_count"].(float64); got != 1 {
		t.Errorf("stops_count = %v, want 1 (destination excluded)", data["stops_count"])
	}
	if _, ok := data["payout_amount_minor"]; !ok {
		t.Errorf("payout_amount_minor missing from offer snapshot: %v", data)
	}
	if data["currency"] != "USD" {
		t.Errorf("currency = %v, want USD", data["currency"])
	}
	if got, _ := data["minor_unit_exponent"].(float64); got != 2 {
		t.Errorf("minor_unit_exponent = %v, want 2", data["minor_unit_exponent"])
	}
	// No seeded places exist in this harness: the coarse labels are omitted
	// rather than synthesized.
	if _, exists := data["pickup_area_label"]; exists {
		t.Errorf("pickup_area_label should be omitted with no seeded place: %v", data)
	}
	if _, exists := data["dropoff_area_label"]; exists {
		t.Errorf("dropoff_area_label should be omitted with no seeded place: %v", data)
	}
	bannedKeys := []string{
		"pickup_address", "dropoff_address",
		"pickup_lat", "pickup_lng", "dropoff_lat", "dropoff_lng",
		"pickup", "dropoff", "eta_seconds", "fare", "estimate",
	}
	for _, key := range bannedKeys {
		if _, exists := data[key]; exists {
			t.Errorf("offer snapshot must not contain %q: %v", key, data)
		}
	}
	encodedData, err := json.Marshal(data)
	if err != nil {
		t.Fatalf("marshal offer data: %v", err)
	}
	for _, secret := range []string{pickupAddress, dropoffAddress, stopAddress} {
		if strings.Contains(string(encodedData), secret) {
			t.Errorf("offer snapshot leaked exact address %q: %s", secret, encodedData)
		}
	}

	// Privacy boundary before accept: the offered driver is not yet assigned,
	// so the existing ride read hides the ride as 404.
	beforeAccept := srv.DoRequest("GET", "/api/v1/driver/rides/"+rideID, driverToken, nil)
	beforeAccept.AssertStatus(t, http.StatusNotFound)

	// Accept through the canonical WS funnel; the assigned driver can then read
	// the full ride with exact addresses/coordinates.
	if err := driverConn.WriteJSON(map[string]interface{}{
		"type": "ride.accept",
		"data": map[string]string{"ride_id": rideID},
	}); err != nil {
		t.Fatalf("send ride.accept: %v", err)
	}
	accepted := readWSFrameOfType(t, driverConn, "ride.updated", 5*time.Second)
	if acceptedData, ok := accepted["data"].(map[string]interface{}); !ok || acceptedData["status"] != "accepted" {
		t.Fatalf("accepted frame = %v, want ride.updated accepted", accepted)
	}

	afterAccept := srv.DoRequest("GET", "/api/v1/driver/rides/"+rideID, driverToken, nil)
	afterAccept.AssertStatus(t, http.StatusOK)
	afterAccept.AssertJSONHas(t, "ride.id", rideID)
	afterAccept.AssertJSONHas(t, "ride.pickup_address", pickupAddress)
	afterAccept.AssertJSONHas(t, "ride.dropoff_address", dropoffAddress)
}
