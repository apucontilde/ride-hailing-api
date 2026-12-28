package service

import (
	"errors"
	"fmt"
	"sync"
	"testing"
	"time"

	"ride-hailing-api/internal/model"
	"ride-hailing-api/internal/repository"
	"ride-hailing-api/internal/websocket"
)

// cancelRideRepo is a copy-on-read fake that models the production conditional
// write so the service tests can prove ownership, idempotency, freshness, and
// repo-failure handling without a database.
type cancelRideRepo struct {
	repository.RideRepository
	mu          sync.Mutex
	ride        *model.Ride
	updateErr   error
	updateCalls int
	seenFrom    [][]string
	events      []*model.RideEvent
	// lostStatus, when set, makes the next conditional write lose the race by
	// moving the stored ride to lostStatus and returning updated=false.
	lostStatus string
}

func (r *cancelRideRepo) FindByID(id string) (*model.Ride, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.ride == nil || r.ride.ID != id {
		return nil, fmt.Errorf("load ride: %w", repository.ErrNotFound)
	}
	cp := *r.ride
	return &cp, nil
}

func (r *cancelRideRepo) UpdateRideStatusFrom(rideID string, expectedFrom []string, status string, timestamp *time.Time) (bool, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.updateCalls++
	cp := append([]string(nil), expectedFrom...)
	r.seenFrom = append(r.seenFrom, cp)
	if r.updateErr != nil {
		return false, r.updateErr
	}
	if r.lostStatus != "" {
		r.ride.Status = r.lostStatus
		r.lostStatus = ""
		return false, nil
	}
	matched := false
	for _, from := range expectedFrom {
		if r.ride.Status == from {
			matched = true
			break
		}
	}
	if !matched {
		return false, nil
	}
	ts := time.Now()
	if timestamp != nil {
		ts = *timestamp
	}
	r.ride.Status = status
	r.ride.UpdatedAt = ts
	if status == "cancelled" {
		r.ride.CancelledAt = &ts
	}
	return true, nil
}

func (r *cancelRideRepo) CreateEvent(event *model.RideEvent) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	cp := *event
	r.events = append(r.events, &cp)
	return nil
}

func (r *cancelRideRepo) eventCount() int {
	r.mu.Lock()
	defer r.mu.Unlock()
	return len(r.events)
}

func newCancelService(ride *model.Ride) (*RideService, *cancelRideRepo) {
	repo := &cancelRideRepo{ride: ride}
	return NewRideService(repo, nil, websocket.NewHub(), nil), repo
}

func TestCancelRideAuthorization(t *testing.T) {
	const riderID = "11111111-1111-1111-1111-111111111111"
	const driverID = "22222222-2222-2222-2222-222222222222"
	const otherID = "33333333-3333-3333-3333-333333333333"

	tests := []struct {
		name      string
		status    string
		driverID  *string
		actor     string
		callerID  string
		wantErr   error
		wantWrite bool
	}{
		{name: "rider owner may cancel", status: "pending", actor: "rider", callerID: riderID, wantWrite: true},
		{name: "foreign rider is hidden", status: "pending", actor: "rider", callerID: otherID, wantErr: ErrNotRideRider},
		{name: "assigned driver may cancel", status: "accepted", driverID: strPtr(driverID), actor: "driver", callerID: driverID, wantWrite: true},
		{name: "pending ride has no assigned driver", status: "pending", actor: "driver", callerID: driverID, wantErr: ErrNotRideDriver},
		{name: "other driver is hidden", status: "accepted", driverID: strPtr(driverID), actor: "driver", callerID: otherID, wantErr: ErrNotRideDriver},
		{name: "unknown role is hidden", status: "pending", actor: "admin", callerID: riderID, wantErr: ErrNotRideRider},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			ride := &model.Ride{ID: "ride-1", RiderID: riderID, DriverID: tt.driverID, Status: tt.status}
			svc, repo := newCancelService(ride)

			_, err := svc.CancelRide("ride-1", tt.actor, tt.callerID)

			if tt.wantErr != nil {
				if !errors.Is(err, tt.wantErr) {
					t.Fatalf("error = %v, want %v", err, tt.wantErr)
				}
			} else if err != nil {
				t.Fatalf("unexpected error: %v", err)
			}
			if got := repo.updateCalls > 0; got != tt.wantWrite {
				t.Errorf("write attempted = %v, want %v", got, tt.wantWrite)
			}
		})
	}
}

func TestCancelRideTerminalStatusesAreConflict(t *testing.T) {
	const riderID = "11111111-1111-1111-1111-111111111111"
	for _, status := range []string{"in_progress", "completed", "no_driver_available"} {
		t.Run(status, func(t *testing.T) {
			ride := &model.Ride{ID: "ride-1", RiderID: riderID, Status: status}
			svc, repo := newCancelService(ride)

			_, err := svc.CancelRide("ride-1", "rider", riderID)

			if !errors.Is(err, ErrCannotCancel) {
				t.Fatalf("error = %v, want ErrCannotCancel", err)
			}
			if repo.updateCalls != 0 {
				t.Errorf("updateCalls = %d, want 0", repo.updateCalls)
			}
			if repo.eventCount() != 0 {
				t.Errorf("events = %d, want 0", repo.eventCount())
			}
		})
	}
}

func TestCancelRideReturnsFreshCommittedRide(t *testing.T) {
	const riderID = "11111111-1111-1111-1111-111111111111"
	old := time.Now().Add(-time.Hour)
	ride := &model.Ride{
		ID: "ride-1", RiderID: riderID, Status: "accepted",
		CreatedAt: old, UpdatedAt: old,
	}
	svc, repo := newCancelService(ride)

	got, err := svc.CancelRide("ride-1", "rider", riderID)
	if err != nil {
		t.Fatalf("CancelRide: %v", err)
	}
	if got.Status != "cancelled" {
		t.Errorf("status = %q, want cancelled", got.Status)
	}
	if got.CancelledAt == nil {
		t.Fatal("cancelled_at is nil; the response must carry the committed timestamp")
	}
	if !got.UpdatedAt.After(old) {
		t.Errorf("updated_at = %v, want after %v", got.UpdatedAt, old)
	}
	if got.CancelledAt != nil && got.UpdatedAt.Before(*got.CancelledAt) {
		t.Errorf("updated_at %v is before cancelled_at %v", got.UpdatedAt, *got.CancelledAt)
	}
	if len(repo.seenFrom) != 1 {
		t.Fatalf("expected one conditional write, got %d", len(repo.seenFrom))
	}
	wantFrom := map[string]bool{"pending": true, "accepted": true, "driver_arrived": true}
	if len(repo.seenFrom[0]) != len(wantFrom) {
		t.Errorf("expectedFrom = %v, want pending/accepted/driver_arrived", repo.seenFrom[0])
	}
	for _, from := range repo.seenFrom[0] {
		if !wantFrom[from] {
			t.Errorf("unexpected expectedFrom status %q", from)
		}
	}
	if repo.eventCount() != 1 {
		t.Errorf("events = %d, want 1", repo.eventCount())
	}
}

func TestCancelRideRepeatIsIdempotentWithoutDuplicateEvent(t *testing.T) {
	const riderID = "11111111-1111-1111-1111-111111111111"
	ride := &model.Ride{ID: "ride-1", RiderID: riderID, Status: "accepted"}
	svc, repo := newCancelService(ride)

	first, err := svc.CancelRide("ride-1", "rider", riderID)
	if err != nil {
		t.Fatalf("first cancel: %v", err)
	}
	if first.CancelledAt == nil {
		t.Fatal("first cancel did not set cancelled_at")
	}
	second, err := svc.CancelRide("ride-1", "rider", riderID)
	if err != nil {
		t.Fatalf("repeat cancel: %v", err)
	}
	if second.Status != "cancelled" {
		t.Errorf("repeat status = %q, want cancelled", second.Status)
	}
	if second.CancelledAt == nil || !second.CancelledAt.Equal(*first.CancelledAt) {
		t.Errorf("repeat cancelled_at = %v, want %v", second.CancelledAt, first.CancelledAt)
	}
	if repo.updateCalls != 1 {
		t.Errorf("updateCalls = %d, want 1 (repeat must not write)", repo.updateCalls)
	}
	if repo.eventCount() != 1 {
		t.Errorf("events = %d, want 1 (repeat must not duplicate the event)", repo.eventCount())
	}
}

func TestCancelRideLostRaceReReadsIdempotentCancelled(t *testing.T) {
	const riderID = "11111111-1111-1111-1111-111111111111"
	ride := &model.Ride{ID: "ride-1", RiderID: riderID, Status: "pending"}
	svc, repo := newCancelService(ride)
	repo.lostStatus = "cancelled"

	got, err := svc.CancelRide("ride-1", "rider", riderID)
	if err != nil {
		t.Fatalf("lost-race idempotent cancel: %v", err)
	}
	if got.Status != "cancelled" {
		t.Errorf("status = %q, want cancelled", got.Status)
	}
	if repo.eventCount() != 0 {
		t.Errorf("events = %d, want 0 (loser must not write an event)", repo.eventCount())
	}
}

func TestCancelRideLostRaceTerminalIsConflict(t *testing.T) {
	const riderID = "11111111-1111-1111-1111-111111111111"
	ride := &model.Ride{ID: "ride-1", RiderID: riderID, Status: "pending"}
	svc, repo := newCancelService(ride)
	repo.lostStatus = "no_driver_available"

	_, err := svc.CancelRide("ride-1", "rider", riderID)
	if !errors.Is(err, ErrCannotCancel) {
		t.Fatalf("error = %v, want ErrCannotCancel", err)
	}
	if repo.eventCount() != 0 {
		t.Errorf("events = %d, want 0", repo.eventCount())
	}
}

func TestCancelRideRepoFailurePropagates(t *testing.T) {
	const riderID = "11111111-1111-1111-1111-111111111111"
	ride := &model.Ride{ID: "ride-1", RiderID: riderID, Status: "accepted"}
	svc, repo := newCancelService(ride)
	repo.updateErr = errors.New("pq: connection reset by peer")

	_, err := svc.CancelRide("ride-1", "rider", riderID)
	if err == nil {
		t.Fatal("expected repo failure")
	}
	if errors.Is(err, ErrCannotCancel) || errors.Is(err, ErrNotRideRider) || errors.Is(err, ErrNotRideDriver) {
		t.Fatalf("repo outage misclassified as client error: %v", err)
	}
	if repo.eventCount() != 0 {
		t.Errorf("events = %d, want 0 on failed write", repo.eventCount())
	}
}

func strPtr(s string) *string { return &s }
