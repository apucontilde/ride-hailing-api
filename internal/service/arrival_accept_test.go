package service

import (
	"sync"
	"testing"
	"time"

	"ride-hailing-api/internal/model"
	"ride-hailing-api/internal/service/push"
)

// Tests for the arrive-only accept-time evaluator
// (api_plans/STATUS.md [arrival] D4=A).

func TestEvaluateArrivalAtAcceptInsideRadiusAdvancesOnce(t *testing.T) {
	repo := acceptedArrivalRide()
	svc := newArrivalService(repo)

	lat, lng := atMetres(60)
	if got := svc.EvaluateArrivalAtAccept(repo.ride, "driver-1", lat, lng); !got {
		t.Fatal("EvaluateArrivalAtAccept = false at 60 m, want true")
	}
	// Calling again on the same accepted in-memory ride must not duplicate the
	// transition: AdvanceStatus's DB CAS sees driver_arrived and rejects it.
	_ = svc.EvaluateArrivalAtAccept(repo.ride, "driver-1", lat, lng)

	if got := repo.updates(); len(got) != 1 || got[0] != "driver_arrived" {
		t.Fatalf("status updates = %v, want exactly [driver_arrived]", got)
	}
	events := repo.recordedEvents()
	if len(events) != 1 {
		t.Fatalf("events = %d, want exactly 1", len(events))
	}
	if e := events[0]; e.FromStatus != "accepted" || e.ToStatus != "driver_arrived" || e.Actor != "system" {
		t.Fatalf("event = %+v, want accepted->driver_arrived actor system", e)
	}
}

func TestEvaluateArrivalAtAcceptOutsideRadiusDoesNotMutateNearbyOrStatus(t *testing.T) {
	repo := acceptedArrivalRide()
	svc := newArrivalService(repo)
	notifier := &recordingNotifier{}
	svc.SetPushNotifier(notifier)

	lat, lng := atMetres(250)
	if got := svc.EvaluateArrivalAtAccept(repo.ride, "driver-1", lat, lng); got {
		t.Fatal("EvaluateArrivalAtAccept = true at 250 m (outside the 80 m arrive radius)")
	}
	if got := repo.updates(); len(got) != 0 {
		t.Fatalf("status updates = %v, want none outside arrive radius", got)
	}
	if msgs := notifier.snapshot(); len(msgs) != 0 {
		t.Fatalf("accept-time evaluation emitted %d push(es), want 0", len(msgs))
	}

	// The live PUT path must still emit its own one-per-crossing nearby push:
	// if accept-time evaluation had primed nearStates, this would be suppressed.
	if near, _ := svc.EvaluateArrival(repo.ride, "driver-1", lat, lng); !near {
		t.Fatal("live EvaluateArrival near = false at 250 m")
	}
	msgs := waitForMessages(t, notifier, 1)
	if len(msgs) != 1 || msgs[0].Data["type"] != "ride.nearby" {
		t.Fatalf("nearby pushes = %+v, want exactly one ride.nearby", msgs)
	}

	// Accept-time arrival inside the radius must not forget nearby bookkeeping
	// (D4=A): the near-state entry survives the arrive-only transition.
	insideLat, insideLng := atMetres(60)
	if !svc.EvaluateArrivalAtAccept(repo.ride, "driver-1", insideLat, insideLng) {
		t.Fatal("EvaluateArrivalAtAccept = false at 60 m, want true")
	}
	svc.nearMu.Lock()
	_, stillPresent := svc.nearStates[repo.ride.ID]
	svc.nearMu.Unlock()
	if !stillPresent {
		t.Fatal("accept-time arrival forgot nearby nearState; D4=A requires arrive-only with no nearby mutation")
	}
	// The accept-time arrival legitimately advances accepted->driver_arrived,
	// whose AdvanceStatus fires two backgrounded ride.updated transition pushes
	// (rider + driver). Wait for all three expected pushes (the earlier
	// ride.nearby crossing plus the two transitions) so the assertion does not
	// race the fire-and-forget notifyOffline goroutines.
	all := waitForMessages(t, notifier, 3)
	if len(all) != 3 {
		t.Fatalf("accept-time arrival pushes = %d, want exactly 3 (1 live nearby + 2 driver_arrived transitions)", len(all))
	}
	nearbyCount := 0
	arrivedCount := 0
	for _, msg := range all {
		switch msg.Data["type"] {
		case "ride.nearby":
			nearbyCount++
		case "ride.updated":
			if msg.Data["status"] != "driver_arrived" || msg.Data["ride_id"] != repo.ride.ID {
				t.Fatalf("unexpected ride.updated push data = %+v, want driver_arrived for %s", msg.Data, repo.ride.ID)
			}
			arrivedCount++
		default:
			t.Fatalf("unexpected push type %q: %+v", msg.Data["type"], msg.Data)
		}
	}
	if nearbyCount != 1 {
		t.Fatalf("nearby pushes = %d, want exactly 1 (only the live crossing; accept-time arrival must not emit ride.nearby)", nearbyCount)
	}
	if arrivedCount != 2 {
		t.Fatalf("driver_arrived transition pushes = %d, want exactly 2 (rider + driver)", arrivedCount)
	}
}

func TestEvaluateArrivalAtAcceptNoOpGuards(t *testing.T) {
	lat, lng := atMetres(60)

	t.Run("disabled feature flag", func(t *testing.T) {
		repo := acceptedArrivalRide()
		svc := newArrivalService(repo)
		svc.SetArrivalGeofence(testGeofenceConfig(), false)
		if svc.EvaluateArrivalAtAccept(repo.ride, "driver-1", lat, lng) {
			t.Fatal("disabled geofence feature flag advanced the ride")
		}
		if got := repo.updates(); len(got) != 0 {
			t.Fatalf("updates = %v, want none", got)
		}
	})

	t.Run("wrong driver", func(t *testing.T) {
		repo := acceptedArrivalRide()
		svc := newArrivalService(repo)
		if svc.EvaluateArrivalAtAccept(repo.ride, "someone-else", lat, lng) {
			t.Fatal("foreign driver advanced the ride")
		}
		if got := repo.updates(); len(got) != 0 {
			t.Fatalf("updates = %v, want none", got)
		}
	})

	t.Run("nil ride", func(t *testing.T) {
		repo := acceptedArrivalRide()
		svc := newArrivalService(repo)
		if svc.EvaluateArrivalAtAccept(nil, "driver-1", lat, lng) {
			t.Fatal("nil ride advanced the ride")
		}
	})

	for _, status := range []string{"driver_arrived", "in_progress", "completed", "cancelled"} {
		t.Run(status, func(t *testing.T) {
			repo := acceptedArrivalRide()
			repo.ride.Status = status
			svc := newArrivalService(repo)
			if svc.EvaluateArrivalAtAccept(repo.ride, "driver-1", lat, lng) {
				t.Fatalf("ride in status %q advanced", status)
			}
			if got := repo.updates(); len(got) != 0 {
				t.Fatalf("updates = %v, want none for status %q", got, status)
			}
		})
	}
}

// arrivalRaceRepo adds a two-reader barrier to arrivalRideRepo's FindByID so
// the accept-time evaluator and a simulated concurrent client PUT both read
// "accepted" before either attempts the CAS transition, deterministically
// exercising the lost-race path without sleeping.
type arrivalRaceRepo struct {
	*arrivalRideRepo
	gateMu    sync.Mutex
	armed     bool
	arrivals  int
	releaseCh chan struct{}
}

func (r *arrivalRaceRepo) armBarrier() {
	r.gateMu.Lock()
	r.armed = true
	r.arrivals = 0
	r.releaseCh = make(chan struct{})
	r.gateMu.Unlock()
}

func (r *arrivalRaceRepo) FindByID(id string) (*model.Ride, error) {
	cp, err := r.arrivalRideRepo.FindByID(id)
	r.gateMu.Lock()
	if !r.armed {
		r.gateMu.Unlock()
		return cp, err
	}
	r.arrivals++
	release := r.releaseCh
	if r.arrivals == 2 {
		close(release)
	}
	r.gateMu.Unlock()
	<-release
	return cp, err
}

type recipientNotifier struct {
	mu     sync.Mutex
	byUser map[string][]push.Message
}

func (n *recipientNotifier) NotifyUser(userID string, msg push.Message) {
	n.mu.Lock()
	defer n.mu.Unlock()
	if n.byUser == nil {
		n.byUser = make(map[string][]push.Message)
	}
	n.byUser[userID] = append(n.byUser[userID], msg)
}

func (n *recipientNotifier) counts() map[string]int {
	n.mu.Lock()
	defer n.mu.Unlock()
	out := make(map[string]int, len(n.byUser))
	for user, msgs := range n.byUser {
		out[user] = len(msgs)
	}
	return out
}

// TestAcceptTimeArrivalConcurrentWithLivePutSingleWinner proves the landed
// accepted -> driver_arrived CAS allows exactly one winner when the accept-time
// evaluator races the live PUT path: one status update, one ride_events row,
// and one transition's canonical push per recipient; the loser logs and
// swallows ErrTransitionConflict.
func TestAcceptTimeArrivalConcurrentWithLivePutSingleWinner(t *testing.T) {
	base := acceptedArrivalRide()
	repo := &arrivalRaceRepo{arrivalRideRepo: base}
	svc := newArrivalService(repo)
	notifier := &recipientNotifier{}
	svc.SetPushNotifier(notifier)
	logs := captureLogs(t)
	repo.armBarrier()

	lat, lng := atMetres(60)
	start := make(chan struct{})
	var wg sync.WaitGroup
	wg.Add(2)
	go func() {
		defer wg.Done()
		<-start
		_ = svc.EvaluateArrivalAtAccept(base.ride, "driver-1", lat, lng)
	}()
	go func() {
		defer wg.Done()
		<-start
		svc.EvaluateArrival(repo.ride, "driver-1", lat, lng)
	}()
	close(start)
	wg.Wait()

	if got := base.updates(); len(got) != 1 || got[0] != "driver_arrived" {
		t.Fatalf("status updates = %v, want exactly [driver_arrived]", got)
	}
	events := base.recordedEvents()
	if len(events) != 1 {
		t.Fatalf("ride_events = %d, want exactly 1", len(events))
	}
	base.mu.Lock()
	storedStatus := base.ride.Status
	base.mu.Unlock()
	if storedStatus != "driver_arrived" {
		t.Fatalf("stored status = %q, want driver_arrived", storedStatus)
	}
	deadline := time.Now().Add(2 * time.Second)
	for {
		counts := notifier.counts()
		if counts["rider-1"] == 1 && counts["driver-1"] == 1 {
			if len(counts) != 2 {
				t.Fatalf("push recipients = %v, want exactly rider-1 and driver-1", counts)
			}
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("push counts = %v, want exactly 1 per remaining party", counts)
		}
		time.Sleep(5 * time.Millisecond)
	}
	if lines := logs.linesContaining("proximity arrival transition failed"); len(lines) != 1 {
		t.Fatalf("lost-race log lines = %d, want 1: %v", len(lines), lines)
	}
	if lines := logs.linesContaining("ride status changed concurrently"); len(lines) != 1 {
		t.Fatalf("lost-race conflict cause log lines = %d, want 1: %v", len(lines), lines)
	}
}
