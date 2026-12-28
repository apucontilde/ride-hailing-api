//go:build integration

package repository

import (
	"context"
	"encoding/json"
	"errors"
	"math"
	"sync"
	"testing"
	"time"

	"ride-hailing-api/internal/model"
)

// TestGetDriverLocationReportsSQLSideAge pins D1/D2 of
// api_plans/[arrival]_accept_time_evaluation.md against real Postgres: AgeS is
// computed in the same SELECT from NOW() - updated_at, not from an app clock.
func TestGetDriverLocationReportsSQLSideAge(t *testing.T) {
	db := integrationDB(t)
	geo := NewGeoRepo(db)

	stale := seedDriverPosition(t, db, "accept-age-90s-probe", 90*time.Second)
	loc, err := geo.GetDriverLocation(stale)
	if err != nil {
		t.Fatalf("GetDriverLocation: %v", err)
	}
	if math.Abs(loc.AgeS-90) > 5 {
		t.Fatalf("AgeS = %.3f, want ~90 (DB-computed NOW() - updated_at)", loc.AgeS)
	}
	if loc.UpdatedAt.IsZero() {
		t.Fatal("UpdatedAt is zero; GetDriverLocation must select updated_at")
	}
	if loc.Lat != 9.93 || loc.Lng != -84.08 {
		t.Fatalf("coordinates = (%v,%v), want (9.93,-84.08)", loc.Lat, loc.Lng)
	}

	missing := seedOrphanDriver(t, db, "accept-age-missing-probe")
	if _, err := geo.GetDriverLocation(missing); !errors.Is(err, ErrNotFound) {
		t.Fatalf("missing row error = %v, want ErrNotFound", err)
	}
}

// TestTransitionRideStatusDriverArrivedConcurrentOneWinnerOneOutboxEvent is
// the DB-backed half of the accept-time arrival CAS race: two concurrent
// accepted -> driver_arrived transitions produce one winner, one ErrConflict,
// and exactly one transactional ride.updated outbox event.
func TestTransitionRideStatusDriverArrivedConcurrentOneWinnerOneOutboxEvent(t *testing.T) {
	db := setupConsistencySchema(t)
	riderID, driverA, _ := seedConsistencyActors(t, db)
	const rideID = "99999999-9999-9999-9999-999999999999"
	mustExec(t, db, `
		INSERT INTO rides (id, rider_id, driver_id, status)
		VALUES ($1, $2, $3, 'accepted')`, rideID, riderID, driverA)

	repo := NewRideRepo(db)
	ctx := context.Background()
	now := time.Now()
	var wg sync.WaitGroup
	results := make([]error, 2)
	for i := 0; i < 2; i++ {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			event := model.OutboxEvent{
				AggregateType: "ride",
				AggregateID:   rideID,
				EventType:     "ride.updated",
				Payload:       json.RawMessage(`{"ride_id":"` + rideID + `","previous_status":"accepted","status":"driver_arrived"}`),
				DedupKey:      outboxStrPtr("ride:" + rideID + ":driver_arrived"),
			}
			_, err := repo.TransitionRideStatus(ctx, RideTransitionRequest{
				RideID:       rideID,
				ExpectedFrom: []string{"accepted"},
				ToStatus:     "driver_arrived",
				Timestamp:    &now,
				OutboxEvents: []model.OutboxEvent{event},
			})
			results[idx] = err
		}(i)
	}
	wg.Wait()

	winners := 0
	conflicts := 0
	for _, err := range results {
		switch {
		case err == nil:
			winners++
		case errors.Is(err, ErrConflict):
			conflicts++
		default:
			t.Fatalf("unexpected transition error: %v", err)
		}
	}
	if winners != 1 || conflicts != 1 {
		t.Fatalf("results = %v, want exactly one winner and one ErrConflict", results)
	}
	var ride struct {
		Status          string     `db:"status"`
		DriverArrivedAt *time.Time `db:"driver_arrived_at"`
	}
	if err := db.Get(&ride, `SELECT status, driver_arrived_at FROM rides WHERE id=$1`, rideID); err != nil {
		t.Fatalf("read ride: %v", err)
	}
	if ride.Status != "driver_arrived" || ride.DriverArrivedAt == nil {
		t.Fatalf("ride = status %q driver_arrived_at %v, want driver_arrived with timestamp", ride.Status, ride.DriverArrivedAt)
	}
	var outboxCount int
	if err := db.Get(&outboxCount, `
		SELECT COUNT(*) FROM outbox_events
		WHERE aggregate_type='ride' AND aggregate_id=$1 AND event_type='ride.updated'`, rideID); err != nil {
		t.Fatalf("count outbox: %v", err)
	}
	if outboxCount != 1 {
		t.Fatalf("outbox events = %d, want exactly 1", outboxCount)
	}
}
