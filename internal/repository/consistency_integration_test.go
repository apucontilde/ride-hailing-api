//go:build integration

package repository

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"sync"
	"testing"
	"time"

	"github.com/jmoiron/sqlx"

	"ride-hailing-api/internal/config"
	"ride-hailing-api/internal/model"
)

// setupConsistencySchema builds a dedicated per-test schema and applies the
// real 030 + 044 migrations so the conditional-transition/outbox tests exercise
// the real constraints and indexes rather than a hand-rolled subset.
func setupConsistencySchema(t *testing.T) *sqlx.DB {
	t.Helper()
	admin := connectPG(t)
	schema := fmt.Sprintf("consistency_it_%d", time.Now().UnixNano())
	mustExec(t, admin, "CREATE SCHEMA "+schema)
	t.Cleanup(func() { _, _ = admin.Exec("DROP SCHEMA IF EXISTS " + schema + " CASCADE") })

	dsn := config.Load().DatabaseURL() + "&search_path=" + schema + ",public"
	db := connectDSN(t, dsn)
	db.SetMaxOpenConns(10)

	// Minimal base tables owned by migrations 002/004/005/016/025; migration
	// 044 adds version columns to each edited aggregate.
	mustExec(t, db, `CREATE TABLE users (id UUID PRIMARY KEY, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`)
	mustExec(t, db, `CREATE TABLE riders (
		user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
		first_name TEXT NOT NULL DEFAULT '', last_name TEXT NOT NULL DEFAULT '',
		photo_url TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'idle',
		created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
	)`)
	mustExec(t, db, `CREATE TABLE drivers (
		user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
		first_name TEXT NOT NULL DEFAULT '', last_name TEXT NOT NULL DEFAULT '',
		photo_url TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'offline',
		onboarding_status TEXT NOT NULL DEFAULT 'pending',
		created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
	)`)
	mustExec(t, db, `CREATE TABLE rider_payment_methods (
		id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
		rider_id UUID NOT NULL REFERENCES riders(user_id) ON DELETE CASCADE,
		method_type TEXT NOT NULL CHECK (method_type IN ('card','wallet')),
		brand TEXT NOT NULL DEFAULT '', last4 TEXT NOT NULL DEFAULT '',
		exp_month INTEGER, exp_year INTEGER,
		created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
	)`)
	mustExec(t, db, `CREATE TABLE rider_preferences (
		user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
		preferences JSONB NOT NULL DEFAULT '{}'::jsonb,
		created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
		updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
	)`)
	mustExec(t, db, `CREATE TABLE rides (
		id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
		rider_id UUID NOT NULL REFERENCES riders(user_id),
		driver_id UUID REFERENCES drivers(user_id),
		status TEXT NOT NULL DEFAULT 'pending'
			CHECK (status IN ('pending','accepted','driver_arrived','in_progress','completed','cancelled','no_driver_available')),
		pickup_lat DOUBLE PRECISION NOT NULL DEFAULT 0,
		pickup_lng DOUBLE PRECISION NOT NULL DEFAULT 0,
		dropoff_lat DOUBLE PRECISION NOT NULL DEFAULT 0,
		dropoff_lng DOUBLE PRECISION NOT NULL DEFAULT 0,
		pickup_snapped_lat DOUBLE PRECISION,
		pickup_snapped_lng DOUBLE PRECISION,
		dropoff_snapped_lat DOUBLE PRECISION,
		dropoff_snapped_lng DOUBLE PRECISION,
		pickup_address TEXT NOT NULL DEFAULT '',
		dropoff_address TEXT NOT NULL DEFAULT '',
		vehicle_type TEXT NOT NULL DEFAULT 'sedan',
		payment_method_type TEXT NOT NULL DEFAULT 'cash',
		payment_status TEXT NOT NULL DEFAULT 'pending',
		requested_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
		accepted_at TIMESTAMPTZ,
		driver_arrived_at TIMESTAMPTZ,
		started_at TIMESTAMPTZ,
		completed_at TIMESTAMPTZ,
		cancelled_at TIMESTAMPTZ,
		updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
		created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
	)`)
	mustExec(t, db, `CREATE TABLE ride_stops (
		id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
		ride_id UUID NOT NULL REFERENCES rides(id) ON DELETE CASCADE,
		sequence INTEGER NOT NULL CHECK (sequence >= 1),
		kind TEXT NOT NULL DEFAULT 'stop' CHECK (kind IN ('stop','destination')),
		lat DOUBLE PRECISION NOT NULL DEFAULT 0,
		lng DOUBLE PRECISION NOT NULL DEFAULT 0,
		snapped_lat DOUBLE PRECISION,
		snapped_lng DOUBLE PRECISION,
		address TEXT NOT NULL DEFAULT '',
		created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
		updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
		UNIQUE (ride_id, sequence)
	)`)

	for _, file := range []string{
		"../database/migrations/030_outbox_events.up.sql",
		"../database/migrations/044_optimistic_concurrency_and_outbox.up.sql",
		"../database/migrations/045_observability_and_audit.up.sql",
	} {
		migration, err := os.ReadFile(file)
		if err != nil {
			t.Fatalf("read migration %s: %v", file, err)
		}
		if _, err := db.Exec(string(migration)); err != nil {
			t.Fatalf("apply migration %s: %v", file, err)
		}
	}
	return db
}

func seedConsistencyActors(t *testing.T, db *sqlx.DB) (riderID, driverA, driverB string) {
	t.Helper()
	riderID = "11111111-1111-1111-1111-111111111111"
	driverA = "22222222-2222-2222-2222-222222222222"
	driverB = "33333333-3333-3333-3333-333333333333"
	for _, id := range []string{riderID, driverA, driverB} {
		mustExec(t, db, `INSERT INTO users (id) VALUES ($1)`, id)
	}
	mustExec(t, db, `INSERT INTO riders (user_id) VALUES ($1)`, riderID)
	mustExec(t, db, `INSERT INTO drivers (user_id) VALUES ($1), ($2)`, driverA, driverB)
	return riderID, driverA, driverB
}

func TestRideTransitionConcurrentOneWinnerOneOutboxEvent(t *testing.T) {
	db := setupConsistencySchema(t)
	riderID, driverA, driverB := seedConsistencyActors(t, db)
	rideID := "44444444-4444-4444-4444-444444444444"
	mustExec(t, db, `INSERT INTO rides (id, rider_id, status) VALUES ($1, $2, 'pending')`, rideID, riderID)

	repo := NewRideRepo(db)
	ctx := context.Background()
	var wg sync.WaitGroup
	results := make([]error, 2)
	for i, driverID := range []string{driverA, driverB} {
		wg.Add(1)
		go func(idx int, driver string) {
			defer wg.Done()
			event := &model.OutboxEvent{
				AggregateType: "ride",
				AggregateID:   rideID,
				EventType:     "ride.updated",
				Payload:       json.RawMessage(`{"ride_id":"` + rideID + `","status":"accepted"}`),
				DedupKey:      outboxStrPtr("ride:" + rideID + ":accepted"),
			}
			_, err := repo.AssignDriverWithOutbox(ctx, rideID, driver, []model.OutboxEvent{*event})
			results[idx] = err
		}(i, driverID)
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
	var count int
	if err := db.Get(&count, `SELECT COUNT(*) FROM outbox_events WHERE aggregate_type='ride' AND aggregate_id=$1`, rideID); err != nil {
		t.Fatalf("count outbox: %v", err)
	}
	if count != 1 {
		t.Fatalf("outbox events = %d, want exactly 1 (no duplicate on lost race)", count)
	}
	var row struct {
		Status  string `db:"status"`
		Version int64  `db:"version"`
	}
	if err := db.Get(&row, `SELECT status, version FROM rides WHERE id=$1`, rideID); err != nil {
		t.Fatalf("read ride: %v", err)
	}
	if row.Status != "accepted" || row.Version != 2 {
		t.Fatalf("ride after race = %+v, want accepted/version=2", row)
	}
}

func TestRideTransitionOutboxWriteIsTransactional(t *testing.T) {
	db := setupConsistencySchema(t)
	riderID, _, _ := seedConsistencyActors(t, db)
	rideID := "55555555-5555-5555-5555-555555555555"
	mustExec(t, db, `INSERT INTO rides (id, rider_id, status) VALUES ($1, $2, 'pending')`, rideID, riderID)

	repo := NewRideRepo(db)
	bad := model.OutboxEvent{
		AggregateType: " ",
		AggregateID:   rideID,
		EventType:     "ride.updated",
		Payload:       json.RawMessage(`{"ok":true}`),
		// blank aggregate_type fails validation inside EnqueueTx and must roll
		// back the already-executed conditional ride status update.
	}
	_, err := repo.TransitionRideStatus(context.Background(), RideTransitionRequest{
		RideID:       rideID,
		ExpectedFrom: []string{"pending"},
		ToStatus:     "accepted",
		OutboxEvents: []model.OutboxEvent{bad},
	})
	if err == nil {
		t.Fatal("TransitionRideStatus with invalid outbox event = nil error, want rollback error")
	}
	var row struct {
		Status  string `db:"status"`
		Version int64  `db:"version"`
	}
	if err := db.Get(&row, `SELECT status, version FROM rides WHERE id=$1`, rideID); err != nil {
		t.Fatalf("read ride: %v", err)
	}
	if row.Status != "pending" || row.Version != 1 {
		t.Fatalf("ride after rolled-back outbox insert = %+v, want pending/version=1", row)
	}
	var count int
	if err := db.Get(&count, `SELECT COUNT(*) FROM outbox_events`); err != nil {
		t.Fatalf("count outbox: %v", err)
	}
	if count != 0 {
		t.Fatalf("outbox rows after rollback = %d, want 0", count)
	}
}

func TestReplaceDestinationConditionalOnOpenStateAndVersion(t *testing.T) {
	db := setupConsistencySchema(t)
	riderID, _, _ := seedConsistencyActors(t, db)
	rideID := "66666666-6666-6666-6666-666666666666"
	mustExec(t, db, `INSERT INTO rides (id, rider_id, status) VALUES ($1, $2, 'pending')`, rideID, riderID)

	repo := NewRideRepo(db)
	ctx := context.Background()
	v1 := int64(1)
	updated, err := repo.ReplaceDestinationIfVersion(ctx, rideID, &v1, model.RideStop{
		Kind: model.DestinationKind, Lat: 9.95, Lng: -84.05, Address: "New",
	})
	if err != nil {
		t.Fatalf("destination update v1: %v", err)
	}
	if updated.Version != 2 || updated.DropoffAddress != "New" {
		t.Fatalf("updated ride = %+v, want version 2/new address", updated)
	}

	// A stale client version loses with a typed stale-version conflict and
	// leaves the row untouched.
	if _, err := repo.ReplaceDestinationIfVersion(ctx, rideID, &v1, model.RideStop{
		Kind: model.DestinationKind, Lat: 1, Lng: 2, Address: "Stale",
	}); !errors.Is(err, ErrStaleVersion) || !errors.Is(err, ErrConflict) {
		t.Fatalf("stale destination error = %v, want ErrStaleVersion+ErrConflict", err)
	}
	if _, err := repo.TransitionRideStatus(ctx, RideTransitionRequest{
		RideID: rideID, ExpectedFrom: []string{"pending"}, ToStatus: "cancelled",
	}); err != nil {
		t.Fatalf("cancel ride: %v", err)
	}
	if _, err := repo.ReplaceDestinationIfVersion(ctx, rideID, nil, model.RideStop{
		Kind: model.DestinationKind, Lat: 3, Lng: 4, Address: "AfterCancel",
	}); !errors.Is(err, ErrConflict) {
		t.Fatalf("destination on cancelled ride error = %v, want ErrConflict", err)
	}
	var addr string
	if err := db.Get(&addr, `SELECT dropoff_address FROM rides WHERE id=$1`, rideID); err != nil {
		t.Fatalf("read address: %v", err)
	}
	if addr != "New" {
		t.Fatalf("address = %q, want New", addr)
	}
}

func TestPreferencesUpsertOptimisticVersionConflict(t *testing.T) {
	db := setupConsistencySchema(t)
	riderID, _, _ := seedConsistencyActors(t, db)
	repo := NewPreferencesRepo(db)

	raw, version, err := repo.GetWithVersion(riderID)
	if err != nil || string(raw) != "{}" || version != 0 {
		t.Fatalf("initial GetWithVersion = (%s, %d, %v), want ({}, 0, nil)", raw, version, err)
	}
	zero := int64(0)
	raw, version, err = repo.UpsertIfVersion(riderID, json.RawMessage(`{"theme":"dark"}`), &zero)
	if err != nil || version != 1 {
		t.Fatalf("UpsertIfVersion v0 = (%s, %d, %v), want version 1", raw, version, err)
	}
	if _, _, err := repo.UpsertIfVersion(riderID, json.RawMessage(`{"theme":"stale"}`), &zero); !errors.Is(err, ErrStaleVersion) || !errors.Is(err, ErrConflict) {
		t.Fatalf("stale UpsertIfVersion error = %v, want ErrStaleVersion+ErrConflict", err)
	}
	one := int64(1)
	raw, version, err = repo.UpsertIfVersion(riderID, json.RawMessage(`{"theme":"light"}`), &one)
	if err != nil || version != 2 || string(raw) != `{"theme": "light"}` && string(raw) != `{"theme":"light"}` {
		t.Fatalf("UpsertIfVersion v1 = (%s, %d, %v), want version 2 light", raw, version, err)
	}
}

func TestUserProfileOptimisticVersionConflict(t *testing.T) {
	db := setupConsistencySchema(t)
	riderID, driverA, _ := seedConsistencyActors(t, db)
	repo := NewUserRepo(db)

	rider, err := repo.FindRiderByID(riderID)
	if err != nil {
		t.Fatalf("FindRiderByID: %v", err)
	}
	if rider.Version != 1 {
		t.Fatalf("initial rider version = %d, want 1", rider.Version)
	}
	rider.FirstName = "First"
	updated, err := repo.UpdateRiderVersioned(rider, nil)
	if err != nil || updated.Version != 2 {
		t.Fatalf("UpdateRiderVersioned = (%+v, %v), want version 2", updated, err)
	}
	if _, err := repo.UpdateRiderVersioned(rider, nil); !errors.Is(err, ErrStaleVersion) || !errors.Is(err, ErrConflict) {
		t.Fatalf("stale rider update error = %v, want ErrStaleVersion+ErrConflict", err)
	}

	driver, err := repo.FindDriverByID(driverA)
	if err != nil {
		t.Fatalf("FindDriverByID: %v", err)
	}
	expected := driver.Version
	driver.Status = "online"
	if _, err := repo.UpdateDriverVersioned(driver, &expected); err != nil {
		t.Fatalf("UpdateDriverVersioned: %v", err)
	}
	if _, err := repo.UpdateDriverVersioned(driver, &expected); !errors.Is(err, ErrStaleVersion) {
		t.Fatalf("stale driver update error = %v, want ErrStaleVersion", err)
	}
}

func TestOutboxConsumerReceiptDeduplicatesDelivery(t *testing.T) {
	db := setupConsistencySchema(t)
	repo := NewOutboxRepo(db)
	ctx := context.Background()
	event := &model.OutboxEvent{
		AggregateType: "ride", AggregateID: "ride-1", EventType: "ride.updated",
		Payload: json.RawMessage(`{"status":"accepted"}`),
	}
	if err := repo.Enqueue(ctx, event); err != nil {
		t.Fatalf("Enqueue: %v", err)
	}
	now := time.Now().UTC()
	recorded, err := repo.RecordConsumerReceipt(ctx, "notify", event.ID, "sent", now)
	if err != nil || !recorded {
		t.Fatalf("first RecordConsumerReceipt = (%v, %v), want (true, nil)", recorded, err)
	}
	recorded, err = repo.RecordConsumerReceipt(ctx, "notify", event.ID, "sent", now.Add(time.Second))
	if err != nil || recorded {
		t.Fatalf("duplicate RecordConsumerReceipt = (%v, %v), want (false, nil)", recorded, err)
	}
}
