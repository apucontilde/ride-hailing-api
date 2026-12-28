//go:build integration

package repository

import (
	"errors"
	"testing"
	"time"
)

func TestRideRepoUpdateRideStatusFromRejectsStaleExpectedStatus(t *testing.T) {
	db := connectPG(t)
	db.SetMaxOpenConns(1)
	t.Cleanup(func() { _, _ = db.Exec("DROP TABLE IF EXISTS rides") })
	createRidesTable(t, db, ridesFull)

	const rideID = "44444444-4444-4444-4444-444444444444"
	mustExec(t, db, `
		INSERT INTO rides (id, rider_id, status, pickup_lat, pickup_lng, dropoff_lat, dropoff_lng,
			created_at, updated_at)
		VALUES ($1, $2, 'pending', 9.93, -84.08, 9.94, -84.07,
			NOW() - INTERVAL '2 minutes', NOW() - INTERVAL '1 minute')`,
		rideID, "33333333-3333-3333-3333-333333333333")

	repo := NewRideRepo(db)
	updated, err := repo.UpdateRideStatusFrom(rideID, []string{"pending"}, "accepted", nil)
	if err != nil {
		t.Fatalf("pending -> accepted: %v", err)
	}
	if !updated {
		t.Fatal("pending -> accepted updated=false, want true")
	}

	// The stale expected status loses silently (updated=false, nil error) and
	// must not touch the row.
	updated, err = repo.UpdateRideStatusFrom(rideID, []string{"pending"}, "cancelled", nil)
	if err != nil {
		t.Fatalf("stale transition error = %v, want nil", err)
	}
	if updated {
		t.Fatal("stale pending -> cancelled updated=true, want false")
	}

	var status string
	if err := db.Get(&status, `SELECT status FROM rides WHERE id=$1`, rideID); err != nil {
		t.Fatalf("read ride: %v", err)
	}
	if status != "accepted" {
		t.Errorf("status = %q, want accepted (stale write must leave row unchanged)", status)
	}
}

func TestRideRepoUpdateRideStatusFromNoDriverAvailable(t *testing.T) {
	db := connectPG(t)
	db.SetMaxOpenConns(1)
	t.Cleanup(func() { _, _ = db.Exec("DROP TABLE IF EXISTS rides") })
	createRidesTable(t, db, ridesFull)

	const rideID = "55555555-5555-5555-5555-555555555555"
	mustExec(t, db, `
		INSERT INTO rides (id, rider_id, status, pickup_lat, pickup_lng, dropoff_lat, dropoff_lng,
			created_at, updated_at)
		VALUES ($1, $2, 'pending', 9.93, -84.08, 9.94, -84.07,
			NOW() - INTERVAL '2 minutes', NOW() - INTERVAL '1 minute')`,
		rideID, "33333333-3333-3333-3333-333333333333")

	var before time.Time
	if err := db.Get(&before, `SELECT updated_at FROM rides WHERE id=$1`, rideID); err != nil {
		t.Fatalf("read updated_at before: %v", err)
	}

	updated, err := NewRideRepo(db).UpdateRideStatusFrom(rideID, []string{"pending"}, "no_driver_available", nil)
	if err != nil {
		t.Fatalf("pending -> no_driver_available against real Postgres: %v", err)
	}
	if !updated {
		t.Fatal("pending -> no_driver_available updated=false, want true")
	}

	var after struct {
		Status    string    `db:"status"`
		UpdatedAt time.Time `db:"updated_at"`
	}
	if err := db.Get(&after, `SELECT status, updated_at FROM rides WHERE id=$1`, rideID); err != nil {
		t.Fatalf("read ride after: %v", err)
	}
	if after.Status != "no_driver_available" {
		t.Errorf("status = %q, want no_driver_available", after.Status)
	}
	if !after.UpdatedAt.After(before) {
		t.Errorf("updated_at did not move: before=%s after=%s", before, after.UpdatedAt)
	}
}

func TestRideRepoUpdateRideStatusFromCancelFromAccepted(t *testing.T) {
	db := connectPG(t)
	db.SetMaxOpenConns(1)
	t.Cleanup(func() { _, _ = db.Exec("DROP TABLE IF EXISTS rides") })
	createRidesTable(t, db, ridesFull)

	const rideID = "66666666-6666-6666-6666-666666666666"
	const driverID = "77777777-7777-7777-7777-777777777777"
	mustExec(t, db, `
		INSERT INTO rides (id, rider_id, driver_id, status, pickup_lat, pickup_lng,
			dropoff_lat, dropoff_lng, accepted_at, created_at, updated_at)
		VALUES ($1, $2, $3, 'accepted', 9.93, -84.08, 9.94, -84.07,
			NOW() - INTERVAL '30 seconds', NOW() - INTERVAL '2 minutes', NOW() - INTERVAL '30 seconds')`,
		rideID, "33333333-3333-3333-3333-333333333333", driverID)

	cancelAt := time.Date(2026, 10, 19, 15, 45, 24, 0, time.UTC)
	updated, err := NewRideRepo(db).UpdateRideStatusFrom(
		rideID, []string{"pending", "accepted", "driver_arrived"}, "cancelled", &cancelAt)
	if err != nil {
		t.Fatalf("accepted -> cancelled: %v", err)
	}
	if !updated {
		t.Fatal("accepted -> cancelled updated=false, want true")
	}

	var after struct {
		Status      string     `db:"status"`
		CancelledAt *time.Time `db:"cancelled_at"`
	}
	if err := db.Get(&after, `SELECT status, cancelled_at FROM rides WHERE id=$1`, rideID); err != nil {
		t.Fatalf("read ride: %v", err)
	}
	if after.Status != "cancelled" {
		t.Errorf("status = %q, want cancelled", after.Status)
	}
	if after.CancelledAt == nil {
		t.Fatal("cancelled_at is NULL after cancelled transition")
	}
	if !after.CancelledAt.Equal(cancelAt) {
		t.Errorf("cancelled_at = %v, want %v", *after.CancelledAt, cancelAt)
	}
}

func TestRideRepoAssignDriverAfterCancelConflicts(t *testing.T) {
	db := connectPG(t)
	db.SetMaxOpenConns(1)
	t.Cleanup(func() { _, _ = db.Exec("DROP TABLE IF EXISTS rides") })
	createRidesTable(t, db, ridesFull)

	const rideID = "88888888-8888-8888-8888-888888888888"
	const driverID = "77777777-7777-7777-7777-777777777777"
	mustExec(t, db, `
		INSERT INTO rides (id, rider_id, status, pickup_lat, pickup_lng, dropoff_lat, dropoff_lng,
			created_at, updated_at)
		VALUES ($1, $2, 'pending', 9.93, -84.08, 9.94, -84.07,
			NOW() - INTERVAL '2 minutes', NOW() - INTERVAL '1 minute')`,
		rideID, "33333333-3333-3333-3333-333333333333")

	repo := NewRideRepo(db)
	updated, err := repo.UpdateRideStatusFrom(rideID, []string{"pending"}, "cancelled", nil)
	if err != nil || !updated {
		t.Fatalf("pending -> cancelled = (%v, %v), want (true, nil)", updated, err)
	}
	if err := repo.AssignDriver(rideID, driverID); !errors.Is(err, ErrConflict) {
		t.Fatalf("AssignDriver after cancel error = %v, want ErrConflict", err)
	}

	var access struct {
		Status   string  `db:"status"`
		DriverID *string `db:"driver_id"`
	}
	if err := db.Get(&access, `SELECT status, driver_id FROM rides WHERE id=$1`, rideID); err != nil {
		t.Fatalf("read ride: %v", err)
	}
	if access.Status != "cancelled" || access.DriverID != nil {
		t.Errorf("row after lost AssignDriver = status=%q driver_id=%v, want cancelled/nil",
			access.Status, access.DriverID)
	}
}
