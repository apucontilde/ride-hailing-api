//go:build integration

package repository

import (
	"strings"
	"testing"
	"time"

	"github.com/jmoiron/sqlx"

	"ride-hailing-api/internal/config"
)

func sharedStateIntegrationDB(t *testing.T) *sqlx.DB {
	t.Helper()
	dsn := strings.Replace(config.Load().DatabaseURL(), "@0.0.0.0:", "@localhost:", 1)
	db, err := sqlx.Connect("postgres", dsn)
	if err != nil {
		t.Skipf("no database available (need `docker compose up -d`): %v", err)
	}
	t.Cleanup(func() { _ = db.Close() })
	return db
}

// TestLivenessSweepAdvisoryLockExcludesSecondReplica pins the single-writer
// guard: while replica A holds the sweep advisory lock, replica B's sweep is a
// no-op (stale row untouched); after A releases, the next tick reconciles it.
func TestLivenessSweepAdvisoryLockExcludesSecondReplica(t *testing.T) {
	dbA := sharedStateIntegrationDB(t)
	dbB := sharedStateIntegrationDB(t)
	stale := seedDriverPosition(t, dbB, "sweep-lock-probe", DriverLivenessWindow+time.Minute)

	tx, err := dbA.Beginx()
	if err != nil {
		t.Fatalf("begin lock tx: %v", err)
	}
	defer func() { _ = tx.Rollback() }()
	if _, err := tx.Exec(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, "driver_liveness_sweep"); err != nil {
		t.Fatalf("take sweep advisory lock: %v", err)
	}

	geoB := NewGeoRepo(dbB)
	if err := geoB.MarkStaleDriversOffline(); err != nil {
		t.Fatalf("sweep while lock held: %v", err)
	}
	var status string
	if err := dbB.Get(&status, `SELECT status FROM driver_positions WHERE driver_id = $1`, stale); err != nil {
		t.Fatalf("read status while lock held: %v", err)
	}
	if status != "online" {
		t.Fatalf("status while another replica holds sweep lock = %q, want online (skipped tick)", status)
	}

	if err := tx.Rollback(); err != nil {
		t.Fatalf("release lock: %v", err)
	}
	if err := geoB.MarkStaleDriversOffline(); err != nil {
		t.Fatalf("sweep after lock release: %v", err)
	}
	if err := dbB.Get(&status, `SELECT status FROM driver_positions WHERE driver_id = $1`, stale); err != nil {
		t.Fatalf("read status after lock release: %v", err)
	}
	if status != "offline" {
		t.Fatalf("status after lock release = %q, want offline", status)
	}
}
