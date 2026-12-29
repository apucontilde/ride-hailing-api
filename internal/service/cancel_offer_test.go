package service

import (
	"fmt"
	"sync"
	"testing"
	"time"

	"ride-hailing-api/internal/model"
	"ride-hailing-api/internal/repository"
)

type recordingOfferWithdrawer struct {
	mu            sync.Mutex
	offeredDriver string
	calls         []string
}

func (w *recordingOfferWithdrawer) WithdrawOffer(rideID, reason string) string {
	w.mu.Lock()
	defer w.mu.Unlock()
	w.calls = append(w.calls, rideID+":"+reason)
	return w.offeredDriver
}

func (w *recordingOfferWithdrawer) snapshot() []string {
	w.mu.Lock()
	defer w.mu.Unlock()
	return append([]string(nil), w.calls...)
}

func (r *cancelRideRepo) AssignDriver(rideID, driverID string) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.ride == nil || r.ride.ID != rideID {
		return fmt.Errorf("load ride: %w", repository.ErrNotFound)
	}
	if r.ride.Status != "pending" {
		return fmt.Errorf("accept ride: %w", repository.ErrConflict)
	}
	now := time.Now()
	id := driverID
	r.ride.DriverID = &id
	r.ride.Status = "accepted"
	r.ride.AcceptedAt = &now
	r.ride.UpdatedAt = now
	return nil
}

func TestCancelRideWithdrawsParkedOffer(t *testing.T) {
	const riderID = "11111111-1111-1111-1111-111111111111"
	ride := &model.Ride{ID: "ride-1", RiderID: riderID, Status: "pending"}
	svc, repo := newCancelService(ride)
	withdrawer := &recordingOfferWithdrawer{offeredDriver: "offered-driver"}
	svc.SetOfferWithdrawer(withdrawer)

	if _, err := svc.CancelRideWithReason("ride-1", "rider", riderID, CancellationInput{ReasonCode: "other"}); err != nil {
		t.Fatalf("CancelRide: %v", err)
	}
	if got := withdrawer.snapshot(); len(got) != 1 || got[0] != "ride-1:cancelled" {
		t.Errorf("WithdrawOffer calls = %v, want [ride-1:cancelled]", got)
	}
	if repo.eventCount() != 1 {
		t.Errorf("events = %d, want 1", repo.eventCount())
	}
}

func TestCancelRideRepeatDefensivelyWithdrawsPhantomOffer(t *testing.T) {
	const riderID = "11111111-1111-1111-1111-111111111111"
	ride := &model.Ride{ID: "ride-1", RiderID: riderID, Status: "accepted"}
	svc, repo := newCancelService(ride)
	withdrawer := &recordingOfferWithdrawer{offeredDriver: "offered-driver"}
	svc.SetOfferWithdrawer(withdrawer)

	if _, err := svc.CancelRideWithReason("ride-1", "rider", riderID, CancellationInput{ReasonCode: "other"}); err != nil {
		t.Fatalf("first CancelRide: %v", err)
	}
	if _, err := svc.CancelRideWithReason("ride-1", "rider", riderID, CancellationInput{ReasonCode: "other"}); err != nil {
		t.Fatalf("repeat CancelRide: %v", err)
	}
	if got := withdrawer.snapshot(); len(got) != 2 {
		t.Errorf("WithdrawOffer calls = %v, want 2 (once per cancel, including repeat)", got)
	}
	if repo.eventCount() != 1 {
		t.Errorf("events = %d, want 1 (repeat must not duplicate)", repo.eventCount())
	}
}

func TestCancelWinsAgainstConcurrentAccept(t *testing.T) {
	const riderID = "11111111-1111-1111-1111-111111111111"
	const driverID = "22222222-2222-2222-2222-222222222222"
	ride := &model.Ride{ID: "ride-1", RiderID: riderID, Status: "pending"}
	svc, repo := newCancelService(ride)
	withdrawer := &recordingOfferWithdrawer{}
	svc.SetOfferWithdrawer(withdrawer)

	// Accept commits first (AssignDriver pending -> accepted).
	if err := repo.AssignDriver("ride-1", driverID); err != nil {
		t.Fatalf("AssignDriver: %v", err)
	}

	got, err := svc.CancelRideWithReason("ride-1", "rider", riderID, CancellationInput{ReasonCode: "other"})
	if err != nil {
		t.Fatalf("CancelRide after accept: %v", err)
	}
	if got.Status != "cancelled" {
		t.Fatalf("status = %q, want cancelled (cancel must win over accepted)", got.Status)
	}
	if got.DriverID == nil || *got.DriverID != driverID {
		t.Fatalf("fresh driver_id = %v, want %s", got.DriverID, driverID)
	}
	if got.CancelledAt == nil {
		t.Fatal("cancelled_at is nil")
	}
	if len(repo.events) != 1 || repo.events[0].FromStatus != "accepted" || repo.events[0].ToStatus != "cancelled" {
		t.Fatalf("events = %+v, want one accepted->cancelled event", repo.events)
	}
}

func TestTwoConcurrentCancelsWriteOneEvent(t *testing.T) {
	const riderID = "11111111-1111-1111-1111-111111111111"
	ride := &model.Ride{ID: "ride-1", RiderID: riderID, Status: "pending"}
	svc, repo := newCancelService(ride)

	var wg sync.WaitGroup
	errs := make(chan error, 2)
	results := make(chan *model.Ride, 2)
	for i := 0; i < 2; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			got, err := svc.CancelRideWithReason("ride-1", "rider", riderID, CancellationInput{ReasonCode: "other"})
			errs <- err
			results <- got
		}()
	}
	wg.Wait()
	close(errs)
	close(results)

	for err := range errs {
		if err != nil {
			t.Errorf("concurrent cancel error: %v", err)
		}
	}
	var cancelledAt *time.Time
	for got := range results {
		if got == nil {
			t.Fatal("nil ride result")
		}
		switch {
		case got.Status != "cancelled" || got.CancelledAt == nil:
			t.Errorf("result = status %q cancelled_at %v, want fresh cancelled", got.Status, got.CancelledAt)
		case cancelledAt == nil:
			cancelledAt = got.CancelledAt
		case !cancelledAt.Equal(*got.CancelledAt):
			t.Errorf("cancelled_at mismatch between concurrent results: %v vs %v", *cancelledAt, *got.CancelledAt)
		}
	}
	if repo.eventCount() != 1 {
		t.Errorf("events = %d, want exactly 1", repo.eventCount())
	}
}
