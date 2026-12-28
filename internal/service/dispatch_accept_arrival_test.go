package service

import (
	"errors"
	"sync"
	"testing"

	"ride-hailing-api/internal/model"
	"ride-hailing-api/internal/websocket"
)

// Tests for accept-time proximity arrival evaluation in the single accept
// write (api_plans/[arrival]_accept_time_evaluation.md).

type recordingArrivalEvaluator struct {
	mu         sync.Mutex
	calls      int
	rideStatus string
	driverID   string
	lat        float64
	lng        float64
	result     bool
	onEvaluate func(ride *model.Ride, driverID string, lat, lng float64)
}

func (e *recordingArrivalEvaluator) EvaluateArrivalAtAccept(ride *model.Ride, driverID string, lat, lng float64) bool {
	e.mu.Lock()
	e.calls++
	e.rideStatus = ride.Status
	e.driverID = driverID
	e.lat = lat
	e.lng = lng
	if ride.DriverID != nil {
		e.driverID = *ride.DriverID
	}
	result := e.result
	callback := e.onEvaluate
	e.mu.Unlock()
	if callback != nil {
		callback(ride, driverID, lat, lng)
	}
	return result
}

func (e *recordingArrivalEvaluator) snapshot() (calls int, status, driverID string, lat, lng float64) {
	e.mu.Lock()
	defer e.mu.Unlock()
	return e.calls, e.rideStatus, e.driverID, e.lat, e.lng
}

func acceptOfferedRideForArrivalTest(t *testing.T, geo *fakeGeoRepo, ride *fakeRideRepo, hub *fakeHub, svc *DispatchService, rideID, driverID string) error {
	t.Helper()
	traces := collectTraces(svc, 1)
	if err := svc.Dispatch(pendingRide(rideID)); err != nil {
		t.Fatalf("Dispatch: %v", err)
	}
	awaitParkedOffer(t, svc, rideID)
	err := svc.HandleAccept(driverID, rideID)
	_ = awaitTrace(t, traces)
	return err
}

func TestAcceptTimeArrivalFreshFixEvaluatesOnceAfterAcceptedBroadcast(t *testing.T) {
	geo := &fakeGeoRepo{
		drivers: []model.NearbyDriverResult{{DriverID: "driver-a"}},
		location: &model.NearbyDriverResult{
			Lat: 9.9305, Lng: -84.08, AgeS: 0,
		},
	}
	ride := &fakeRideRepo{riderID: "rider-1", pickupLat: 9.93, pickupLng: -84.08}
	hub := newFakeHub("driver-a")
	svc := newTestDispatch(geo, ride, hub)

	var acceptedBeforeEvaluator bool
	eval := &recordingArrivalEvaluator{
		result: true,
		onEvaluate: func(_ *model.Ride, driverID string, _, _ float64) {
			acceptedBeforeEvaluator = hasStatus(hub.rideUpdatesTo("rider-1"), "accepted") &&
				hasStatus(hub.rideUpdatesTo(driverID), "accepted")
			// Simulate the evaluator's arrival transition broadcast to verify
			// the accepted patches already went out first (D3=A).
			msg := websocket.OutgoingMessage{
				Type: "ride.updated",
				Data: websocket.RideUpdateData{RideID: "ride-accept-arrival", Status: "driver_arrived"},
			}
			hub.SendToUser("rider-1", msg)
			hub.SendToUser(driverID, msg)
		},
	}
	svc.SetArrivalEvaluator(eval)
	svc.SetAcceptFixMaxAgeS(60)

	if err := acceptOfferedRideForArrivalTest(t, geo, ride, hub, svc, "ride-accept-arrival", "driver-a"); err != nil {
		t.Fatalf("HandleAccept: %v", err)
	}
	calls, status, driverID, lat, lng := eval.snapshot()
	if calls != 1 {
		t.Fatalf("evaluator calls = %d, want 1", calls)
	}
	if status != "accepted" {
		t.Fatalf("evaluator ride.Status = %q, want accepted", status)
	}
	if driverID != "driver-a" {
		t.Fatalf("evaluator driver = %q, want driver-a", driverID)
	}
	if lat != 9.9305 || lng != -84.08 {
		t.Fatalf("evaluator fix = (%v,%v), want (9.9305,-84.08)", lat, lng)
	}
	if !acceptedBeforeEvaluator {
		t.Fatal("accepted broadcast did not reach both rider and driver before the evaluator ran")
	}
	for _, user := range []string{"rider-1", "driver-a"} {
		got := hub.rideUpdatesTo(user)
		if len(got) != 2 || got[0] != "accepted" || got[1] != "driver_arrived" {
			t.Fatalf("ride.updated order to %s = %v, want [accepted driver_arrived]", user, got)
		}
	}
}

func TestAcceptTimeArrivalFreshnessAndFailureGatesNeverFailAccept(t *testing.T) {
	cases := []struct {
		name        string
		location    *model.NearbyDriverResult
		locationErr error
		maxAge      float64
		evalResult  bool
		wantCalls   int
	}{
		{
			name:      "fresh at boundary 60s calls evaluator",
			location:  &model.NearbyDriverResult{Lat: 9.9305, Lng: -84.08, AgeS: 60},
			maxAge:    60,
			wantCalls: 1,
		},
		{
			name:      "stale just over 60s skips evaluator",
			location:  &model.NearbyDriverResult{Lat: 9.9305, Lng: -84.08, AgeS: 60.001},
			maxAge:    60,
			wantCalls: 0,
		},
		{
			name:      "configured max age 0 skips evaluator",
			location:  &model.NearbyDriverResult{Lat: 9.9305, Lng: -84.08, AgeS: 0},
			maxAge:    0,
			wantCalls: 0,
		},
		{
			name:      "negative configured max age skips evaluator",
			location:  &model.NearbyDriverResult{Lat: 9.9305, Lng: -84.08, AgeS: 0},
			maxAge:    -1,
			wantCalls: 0,
		},
		{
			name:      "missing position row skips evaluator",
			location:  nil,
			maxAge:    60,
			wantCalls: 0,
		},
		{
			name:        "geo read error skips evaluator",
			locationErr: errors.New("db down"),
			maxAge:      60,
			wantCalls:   0,
		},
		{
			name:       "evaluator false still accepts",
			location:   &model.NearbyDriverResult{Lat: 9.9305, Lng: -84.08, AgeS: 5},
			maxAge:     60,
			evalResult: false,
			wantCalls:  1,
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			geo := &fakeGeoRepo{
				drivers:     []model.NearbyDriverResult{{DriverID: "driver-a"}},
				location:    tc.location,
				locationErr: tc.locationErr,
			}
			ride := &fakeRideRepo{riderID: "rider-1", pickupLat: 9.93, pickupLng: -84.08}
			hub := newFakeHub("driver-a")
			svc := newTestDispatch(geo, ride, hub)
			eval := &recordingArrivalEvaluator{result: tc.evalResult}
			svc.SetArrivalEvaluator(eval)
			svc.SetAcceptFixMaxAgeS(tc.maxAge)

			if err := acceptOfferedRideForArrivalTest(t, geo, ride, hub, svc, "ride-accept-gate-"+tc.name, "driver-a"); err != nil {
				t.Fatalf("HandleAccept = %v, want nil (accept must never fail on arrival evaluation)", err)
			}
			if calls, _, _, _, _ := eval.snapshot(); calls != tc.wantCalls {
				t.Fatalf("evaluator calls = %d, want %d", calls, tc.wantCalls)
			}
			if got := ride.assignmentLog(); len(got) != 1 || got[0] != "driver-a" {
				t.Fatalf("assignments = %v, want [driver-a]", got)
			}
		})
	}
}

func TestAcceptTimeArrivalNoEvaluatorKeepsLegacyAccept(t *testing.T) {
	geo := &fakeGeoRepo{
		drivers:  []model.NearbyDriverResult{{DriverID: "driver-a"}},
		location: &model.NearbyDriverResult{Lat: 9.9305, Lng: -84.08, AgeS: 0},
	}
	ride := &fakeRideRepo{riderID: "rider-1", pickupLat: 9.93, pickupLng: -84.08}
	hub := newFakeHub("driver-a")
	svc := newTestDispatch(geo, ride, hub)

	if err := acceptOfferedRideForArrivalTest(t, geo, ride, hub, svc, "ride-accept-no-eval", "driver-a"); err != nil {
		t.Fatalf("HandleAccept = %v, want nil", err)
	}
	if got := hub.rideUpdatesTo("rider-1"); len(got) != 1 || got[0] != "accepted" {
		t.Fatalf("rider ride.updated = %v, want [accepted]", got)
	}
}

func TestAcceptTimeArrivalHoistsFixFetchEvenWhenDriverLookupFails(t *testing.T) {
	// fakeUserRepo returns ErrNotFound for FindDriverByID; the fix must still
	// be read and evaluated at accept time.
	geo := &fakeGeoRepo{
		drivers:  []model.NearbyDriverResult{{DriverID: "driver-a"}},
		location: &model.NearbyDriverResult{Lat: 9.9305, Lng: -84.08, AgeS: 10},
	}
	ride := &fakeRideRepo{riderID: "rider-1", pickupLat: 9.93, pickupLng: -84.08}
	hub := newFakeHub("driver-a")
	svc := newTestDispatch(geo, ride, hub)
	eval := &recordingArrivalEvaluator{result: true}
	svc.SetArrivalEvaluator(eval)

	if err := acceptOfferedRideForArrivalTest(t, geo, ride, hub, svc, "ride-accept-no-driver-row", "driver-a"); err != nil {
		t.Fatalf("HandleAccept = %v, want nil", err)
	}
	if calls, _, _, _, _ := eval.snapshot(); calls != 1 {
		t.Fatalf("evaluator calls = %d, want 1 even when FindDriverByID fails", calls)
	}
}

func hasStatus(statuses []string, want string) bool {
	for _, s := range statuses {
		if s == want {
			return true
		}
	}
	return false
}

var _ AcceptArrivalEvaluator = (*recordingArrivalEvaluator)(nil)
