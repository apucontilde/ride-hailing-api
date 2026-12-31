package websocket

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestPlaceInfoSnappedFieldsOmittedWhenAbsent(t *testing.T) {
	payload, err := json.Marshal(PlaceInfo{
		Lat:     9.9333,
		Lng:     -84.0833,
		Address: "1 Main St",
	})
	if err != nil {
		t.Fatalf("marshal PlaceInfo: %v", err)
	}
	got := string(payload)
	if strings.Contains(got, "snapped_lat") || strings.Contains(got, "snapped_lng") {
		t.Fatalf("absent snapped coords must be omitted, got %s", got)
	}

	var decoded PlaceInfo
	if err := json.Unmarshal(payload, &decoded); err != nil {
		t.Fatalf("unmarshal PlaceInfo: %v", err)
	}
	if decoded.SnappedLat != nil || decoded.SnappedLng != nil {
		t.Fatalf("absent snapped coords decoded as non-nil: %+v", decoded)
	}
}

func TestPlaceInfoSnappedFieldsRoundTripOnRideUpdated(t *testing.T) {
	pickupLat, pickupLng := 9.9340, -84.0825
	dropoffLat, dropoffLng := 9.9510, -84.1010

	payload, err := json.Marshal(RideUpdateData{
		RideID: "ride-1",
		Status: "accepted",
		Pickup: &PlaceInfo{
			Lat:        9.9333,
			Lng:        -84.0833,
			Address:    "1 Main St",
			SnappedLat: &pickupLat,
			SnappedLng: &pickupLng,
		},
		Dropoff: &PlaceInfo{
			Lat:        9.9500,
			Lng:        -84.1000,
			Address:    "2 Other St",
			SnappedLat: &dropoffLat,
			SnappedLng: &dropoffLng,
		},
	})
	if err != nil {
		t.Fatalf("marshal RideUpdateData: %v", err)
	}

	var decoded RideUpdateData
	if err := json.Unmarshal(payload, &decoded); err != nil {
		t.Fatalf("unmarshal RideUpdateData: %v", err)
	}
	if decoded.Pickup == nil || decoded.Dropoff == nil {
		t.Fatalf("pickup/dropoff missing after round-trip: %+v", decoded)
	}
	if decoded.Pickup.SnappedLat == nil || *decoded.Pickup.SnappedLat != pickupLat ||
		decoded.Pickup.SnappedLng == nil || *decoded.Pickup.SnappedLng != pickupLng {
		t.Fatalf("pickup snapped pair lost: %+v", decoded.Pickup)
	}
	if decoded.Dropoff.SnappedLat == nil || *decoded.Dropoff.SnappedLat != dropoffLat ||
		decoded.Dropoff.SnappedLng == nil || *decoded.Dropoff.SnappedLng != dropoffLng {
		t.Fatalf("dropoff snapped pair lost: %+v", decoded.Dropoff)
	}
	if decoded.Pickup.Lat != 9.9333 || decoded.Pickup.Lng != -84.0833 || decoded.Pickup.Address != "1 Main St" {
		t.Fatalf("raw pickup fields changed: %+v", decoded.Pickup)
	}
}

func TestRideUpdatedDestinationChangeDropoffSnappedAndLegacyShapes(t *testing.T) {
	// Destination-change frame carries only the additive dropoff PlaceInfo with
	// its snapped pair; absent pickup remains omitted.
	dropoffLat, dropoffLng := 9.9510, -84.1010
	payload, err := json.Marshal(RideUpdateData{
		RideID: "ride-1",
		Status: "accepted",
		Dropoff: &PlaceInfo{
			Lat:        9.9500,
			Lng:        -84.1000,
			Address:    "New destination",
			SnappedLat: &dropoffLat,
			SnappedLng: &dropoffLng,
		},
	})
	if err != nil {
		t.Fatalf("marshal destination change: %v", err)
	}
	var raw map[string]any
	if uerr := json.Unmarshal(payload, &raw); uerr != nil {
		t.Fatalf("unmarshal raw frame: %v", uerr)
	}
	if _, ok := raw["pickup"]; ok {
		t.Fatalf("absent pickup should be omitted: %s", payload)
	}
	dropoff, ok := raw["dropoff"].(map[string]any)
	if !ok {
		t.Fatalf("dropoff missing: %s", payload)
	}
	if dropoff["snapped_lat"] != dropoffLat || dropoff["snapped_lng"] != dropoffLng {
		t.Fatalf("destination-change dropoff snapped pair missing: %v", dropoff)
	}

	// Legacy raw-only JSON (no snapped keys) decodes with nil pointers and
	// remarshals without introducing the additive keys.
	legacy := []byte(`{"lat":9.93,"lng":-84.08,"address":"1 Main St"}`)
	var place PlaceInfo
	if uerr := json.Unmarshal(legacy, &place); uerr != nil {
		t.Fatalf("unmarshal legacy PlaceInfo: %v", uerr)
	}
	if place.SnappedLat != nil || place.SnappedLng != nil {
		t.Fatalf("legacy PlaceInfo decoded non-nil snaps: %+v", place)
	}
	remarshaled, err := json.Marshal(place)
	if err != nil {
		t.Fatalf("remarshal legacy PlaceInfo: %v", err)
	}
	if strings.Contains(string(remarshaled), "snapped_") {
		t.Fatalf("legacy remarshal introduced snapped keys: %s", remarshaled)
	}

	// Explicit JSON null snaps decode as nil (missing/null treated the same).
	explicitNull := []byte(`{"lat":9.93,"lng":-84.08,"address":"1 Main St","snapped_lat":null,"snapped_lng":null}`)
	var nullable PlaceInfo
	if err := json.Unmarshal(explicitNull, &nullable); err != nil {
		t.Fatalf("unmarshal nullable PlaceInfo: %v", err)
	}
	if nullable.SnappedLat != nil || nullable.SnappedLng != nil {
		t.Fatalf("null snapped coords decoded non-nil: %+v", nullable)
	}
}

func TestRideUpdatedVersionAdditiveRoundTripAndOmission(t *testing.T) {
	payload, err := json.Marshal(RideUpdateData{
		RideID:  "ride-1",
		Version: 7,
		Status:  "accepted",
	})
	if err != nil {
		t.Fatalf("marshal RideUpdateData: %v", err)
	}
	var raw map[string]any
	if uerr := json.Unmarshal(payload, &raw); uerr != nil {
		t.Fatalf("unmarshal raw frame: %v", uerr)
	}
	if raw["version"] != float64(7) {
		t.Fatalf("version = %v, want 7 in %s", raw["version"], payload)
	}
	var decoded RideUpdateData
	if uerr := json.Unmarshal(payload, &decoded); uerr != nil {
		t.Fatalf("unmarshal RideUpdateData: %v", uerr)
	}
	if decoded.Version != 7 {
		t.Fatalf("decoded version = %d, want 7", decoded.Version)
	}

	// Legacy producers without a version omit the additive key entirely, and
	// an existing frame without it decodes as zero.
	legacyPayload, err := json.Marshal(RideUpdateData{RideID: "ride-1", Status: "driver_arrived"})
	if err != nil {
		t.Fatalf("marshal legacy RideUpdateData: %v", err)
	}
	if strings.Contains(string(legacyPayload), `"version"`) {
		t.Fatalf("zero version must be omitted, got %s", legacyPayload)
	}
	var legacy RideUpdateData
	if uerr := json.Unmarshal([]byte(`{"ride_id":"ride-1","status":"driver_arrived"}`), &legacy); uerr != nil {
		t.Fatalf("unmarshal legacy RideUpdateData: %v", uerr)
	}
	if legacy.Version != 0 {
		t.Fatalf("legacy version = %d, want 0", legacy.Version)
	}
}
