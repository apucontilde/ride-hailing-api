package service

import (
	"errors"
	"sync"
	"testing"
	"time"

	"ride-hailing-api/internal/model"
	"ride-hailing-api/internal/repository"
	"ride-hailing-api/internal/websocket"
)

type stopProgressTestRepo struct {
	repository.RideRepository
	mu     sync.Mutex
	ride   *model.Ride
	stops  []model.RideStop
	passes []int
}

func (r *stopProgressTestRepo) FindByID(id string) (*model.Ride, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.ride == nil || r.ride.ID != id {
		return nil, repository.ErrNotFound
	}
	cp := *r.ride
	return &cp, nil
}

func (r *stopProgressTestRepo) FindStopsByRideID(rideID string) ([]model.RideStop, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	out := make([]model.RideStop, len(r.stops))
	copy(out, r.stops)
	return out, nil
}

func (r *stopProgressTestRepo) PassRideStop(rideID string, sequence int) (*model.RideStop, bool, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.ride == nil || r.ride.ID != rideID {
		return nil, false, repository.ErrNotFound
	}
	if r.ride.Status != "in_progress" {
		return nil, false, repository.ErrConflict
	}
	target := -1
	for i := range r.stops {
		if r.stops[i].Sequence == sequence {
			target = i
			break
		}
	}
	if target < 0 || r.stops[target].Kind != model.StopKind {
		return nil, false, repository.ErrConflict
	}
	if r.stops[target].Status == model.RideStopStatusPassed {
		cp := r.stops[target]
		return &cp, false, nil
	}
	for _, s := range r.stops {
		if s.Kind == model.StopKind && s.Status != model.RideStopStatusPassed && s.Sequence < sequence {
			return nil, false, repository.ErrConflict
		}
	}
	now := time.Now()
	r.stops[target].Status = model.RideStopStatusPassed
	r.stops[target].PassedAt = &now
	r.passes = append(r.passes, sequence)
	cp := r.stops[target]
	return &cp, true, nil
}

func newStopProgressTestService(status string) (*RideService, *stopProgressTestRepo) {
	driverID := "driver-1"
	repo := &stopProgressTestRepo{
		ride: &model.Ride{
			ID: "ride-1", RiderID: "rider-1", DriverID: &driverID,
			Status: status, Version: 7,
			PickupLat: 40.7, PickupLng: -74.0,
		},
		stops: []model.RideStop{
			{ID: "s1", RideID: "ride-1", Sequence: 1, Kind: model.StopKind, Lat: 40.701, Lng: -74.0, Status: model.RideStopStatusPending},
			{ID: "s2", RideID: "ride-1", Sequence: 2, Kind: model.StopKind, Lat: 40.75, Lng: -74.0, Status: model.RideStopStatusPending},
			{ID: "s3", RideID: "ride-1", Sequence: 3, Kind: model.DestinationKind, Lat: 40.8, Lng: -74.0, Status: model.RideStopStatusPending},
		},
	}
	svc := NewRideService(repo, nil, websocket.NewHub(), nil)
	svc.SetArrivalGeofence(testGeofenceConfig(), true)
	svc.SetStopProgressFixMaxAgeS(60)
	return svc, repo
}

func TestPassStopAuthorizationStateAndIdempotency(t *testing.T) {
	t.Run("assigned driver passes next pending and repeat is idempotent", func(t *testing.T) {
		svc, repo := newStopProgressTestService("in_progress")
		stop, changed, err := svc.PassStop("ride-1", 1, "driver", "driver-1")
		if err != nil || !changed || stop.Status != model.RideStopStatusPassed || stop.PassedAt == nil {
			t.Fatalf("PassStop = %+v changed=%v err=%v", stop, changed, err)
		}
		if repo.ride.Version != 7 {
			t.Errorf("ride version = %d, want 7 (stop progress must not bump it)", repo.ride.Version)
		}
		again, changedAgain, err := svc.PassStop("ride-1", 1, "driver", "driver-1")
		if err != nil || changedAgain || again.Status != model.RideStopStatusPassed ||
			again.PassedAt == nil || !again.PassedAt.Equal(*stop.PassedAt) {
			t.Fatalf("repeat PassStop = %+v changed=%v err=%v", again, changedAgain, err)
		}
	})
	t.Run("wrong driver is hidden not-found", func(t *testing.T) {
		svc, _ := newStopProgressTestService("in_progress")
		if _, _, err := svc.PassStop("ride-1", 1, "driver", "driver-2"); !errors.Is(err, ErrNotRideDriver) {
			t.Fatalf("err = %v, want ErrNotRideDriver", err)
		}
	})
	for _, status := range []string{"pending", "accepted", "driver_arrived", "completed", "cancelled", "no_driver_available"} {
		t.Run("non-in_progress "+status+" conflicts", func(t *testing.T) {
			svc, _ := newStopProgressTestService(status)
			if _, _, err := svc.PassStop("ride-1", 1, "driver", "driver-1"); !errors.Is(err, ErrStopProgressConflict) {
				t.Fatalf("err = %v, want ErrStopProgressConflict", err)
			}
		})
	}
	t.Run("out-of-order and destination sequence conflict", func(t *testing.T) {
		svc, _ := newStopProgressTestService("in_progress")
		for _, seq := range []int{2, 3, 99} {
			if _, _, err := svc.PassStop("ride-1", seq, "driver", "driver-1"); !errors.Is(err, ErrStopProgressConflict) {
				t.Fatalf("sequence %d err = %v, want ErrStopProgressConflict", seq, err)
			}
		}
	})
}

func TestStopGeofenceAssistRules(t *testing.T) {
	t.Run("geofence off leaves stop pending", func(t *testing.T) {
		svc, repo := newStopProgressTestService("in_progress")
		svc.SetArrivalGeofence(testGeofenceConfig(), false)
		lat, lng := atMetres(10)
		lat += 40.701 - arrivalTestPickupLat
		if svc.evaluateStopProgress(repo.ride, "driver-1", lat, lng, 0) {
			t.Fatal("geofence off passed a stop")
		}
		if repo.stops[0].Status != model.RideStopStatusPending {
			t.Fatalf("stop status = %q, want pending", repo.stops[0].Status)
		}
	})
	t.Run("near fresh fix auto-passes next pending stop only", func(t *testing.T) {
		svc, repo := newStopProgressTestService("in_progress")
		lat, lng := atMetres(10)
		lat += 40.701 - arrivalTestPickupLat
		if !svc.evaluateStopProgress(repo.ride, "driver-1", lat, lng, 0) {
			t.Fatal("near fresh fix did not pass stop 1")
		}
		if repo.stops[0].Status != model.RideStopStatusPassed || repo.stops[1].Status != model.RideStopStatusPending {
			t.Fatalf("stops = %+v, want only stop 1 passed", repo.stops)
		}
	})
	t.Run("far, stale, invalid or disabled max-age leaves status unchanged", func(t *testing.T) {
		svc, repo := newStopProgressTestService("in_progress")
		nearLat := 40.701
		farLat := 40.72
		cases := []struct {
			name  string
			lat   float64
			age   float64
			max   float64
			valid bool
		}{
			{"far", farLat, 0, 60, true},
			{"stale", nearLat, 61, 60, true},
			{"negative age", nearLat, -1, 60, true},
			{"disabled max age", nearLat, 0, 0, true},
			{"invalid latitude", 91, 0, 60, true},
		}
		for _, tc := range cases {
			svc.SetStopProgressFixMaxAgeS(tc.max)
			if svc.evaluateStopProgress(repo.ride, "driver-1", tc.lat, -74.0, tc.age) {
				t.Errorf("%s: unexpectedly passed a stop", tc.name)
			}
			if repo.stops[0].Status != model.RideStopStatusPending {
				t.Errorf("%s: stop status = %q, want pending", tc.name, repo.stops[0].Status)
			}
		}
	})
	t.Run("manual pass works without any location fix", func(t *testing.T) {
		svc, repo := newStopProgressTestService("in_progress")
		// No geoRepo is wired: manual action still succeeds.
		if _, changed, err := svc.PassStop("ride-1", 1, "driver", "driver-1"); err != nil || !changed {
			t.Fatalf("manual pass with no fix = changed %v err %v", changed, err)
		}
		if repo.stops[0].Status != model.RideStopStatusPassed {
			t.Fatal("manual pass did not persist")
		}
	})
	t.Run("stop geofence measures against persisted snapped stop when valid", func(t *testing.T) {
		svc, repo := newStopProgressTestService("in_progress")
		// Raw stop 1 is at 40.701 (~111 m north of pickup); snapped stop 1 is
		// shifted another ~222 m north to 40.703. A fix at the raw stop must NOT
		// pass the stop (it is ~222 m from the snapped anchor), while a fix at
		// the snapped stop does.
		repo.stops[0].SnappedLat = floatPtr(40.703)
		repo.stops[0].SnappedLng = floatPtr(-74.0)
		if svc.evaluateStopProgress(repo.ride, "driver-1", 40.701, -74.0, 0) {
			t.Fatal("fix at raw stop passed despite valid snapped stop ~222 m away")
		}
		if repo.stops[0].Status != model.RideStopStatusPending {
			t.Fatalf("stop status = %q, want pending", repo.stops[0].Status)
		}
		if !svc.evaluateStopProgress(repo.ride, "driver-1", 40.703, -74.0, 0) {
			t.Fatal("fix at snapped stop did not pass stop 1")
		}
		if repo.stops[0].Status != model.RideStopStatusPassed {
			t.Fatalf("stop status = %q, want passed", repo.stops[0].Status)
		}
		// Stopping the geofence must not rewrite the raw stop row/label coords.
		if repo.stops[0].Lat != 40.701 || repo.stops[0].Lng != -74.0 {
			t.Fatalf("raw stop row mutated: %+v", repo.stops[0])
		}
	})

	t.Run("invalid or placeholder snapped stop falls back to raw stop", func(t *testing.T) {
		cases := []struct {
			name    string
			snapLat float64
			snapLng float64
		}{
			{"out of range", 91, -74.0},
			{"placeholder 0,0", 0, 0},
		}
		for _, tc := range cases {
			svc, repo := newStopProgressTestService("in_progress")
			repo.stops[0].SnappedLat = floatPtr(tc.snapLat)
			repo.stops[0].SnappedLng = floatPtr(tc.snapLng)
			if !svc.evaluateStopProgress(repo.ride, "driver-1", 40.701, -74.0, 0) {
				t.Errorf("%s: fix at raw stop did not pass via raw fallback", tc.name)
			}
			if repo.stops[0].Status != model.RideStopStatusPassed {
				t.Errorf("%s: stop status = %q, want passed", tc.name, repo.stops[0].Status)
			}
		}
	})

	t.Run("EvaluateArrival on in_progress invokes stop assist", func(t *testing.T) {
		svc, repo := newStopProgressTestService("in_progress")
		near, d := svc.EvaluateArrival(repo.ride, "driver-1", 40.701, -74.0)
		if near || d != 0 {
			t.Fatalf("proximity fields = (%v, %v), want legacy (false, 0)", near, d)
		}
		if repo.stops[0].Status != model.RideStopStatusPassed {
			t.Fatalf("stop 1 status = %q, want passed", repo.stops[0].Status)
		}
	})
}
