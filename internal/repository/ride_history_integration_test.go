//go:build integration

package repository

import (
	"errors"
	"testing"
	"time"

	"ride-hailing-api/internal/cursor"
)

// TestRideHistoryCursorIntegration exercises the real ride history keyset SQL:
// two limit=2 pages cover every rider row exactly once, equal timestamps use
// the id DESC tiebreaker, the final page reports hasMore=false, the driver
// query shares the semantics, and an invalid cursor fails closed.
func TestRideHistoryCursorIntegration(t *testing.T) {
	db := connectPG(t)
	db.SetMaxOpenConns(1)
	t.Cleanup(func() { _, _ = db.Exec("DROP TABLE IF EXISTS rides") })
	createRidesTable(t, db, ridesFull)

	const (
		rider1  = "11111111-1111-1111-1111-111111111111"
		rider2  = "22222222-2222-2222-2222-222222222222"
		driver1 = "33333333-3333-3333-3333-333333333333"
		baseAt  = "2026-12-28T12:00:00Z"
	)

	// rider1 rows: 0002 and 0003 share created_at (id DESC puts 0003 first).
	// 0011/0012 are driver1's assigned rides for the driver-history query.
	mustExec(t, db, `INSERT INTO rides
		(id, rider_id, driver_id, status, pickup_lat, pickup_lng, dropoff_lat, dropoff_lng, created_at, updated_at) VALUES
		('00000000-0000-0000-0000-000000000001', $1, NULL, 'completed', 0, 0, 1, 1, $3::timestamptz - INTERVAL '2 hours', NOW()),
		('00000000-0000-0000-0000-000000000002', $1, NULL, 'completed', 0, 0, 1, 1, $3::timestamptz - INTERVAL '1 hour',  NOW()),
		('00000000-0000-0000-0000-000000000003', $1, NULL, 'completed', 0, 0, 1, 1, $3::timestamptz - INTERVAL '1 hour',  NOW()),
		('00000000-0000-0000-0000-000000000004', $1, NULL, 'completed', 0, 0, 1, 1, $3::timestamptz - INTERVAL '3 hours', NOW()),
		('00000000-0000-0000-0000-000000000011', $2, $4,   'completed', 0, 0, 1, 1, $3::timestamptz,                           NOW()),
		('00000000-0000-0000-0000-000000000012', $2, $4,   'completed', 0, 0, 1, 1, $3::timestamptz - INTERVAL '4 hours',  NOW())`,
		rider1, rider2, baseAt, driver1)

	repo := NewRideRepo(db)

	page1, hasMore, err := repo.FindRidesByRider(rider1, 2, nil)
	if err != nil {
		t.Fatalf("rider page 1: %v", err)
	}
	if len(page1) != 2 || !hasMore {
		t.Fatalf("rider page1 len=%d hasMore=%v, want 2/true", len(page1), hasMore)
	}
	if page1[0].ID != "00000000-0000-0000-0000-000000000003" ||
		page1[1].ID != "00000000-0000-0000-0000-000000000002" {
		t.Fatalf("rider page1 ids = [%s %s], want [0003 0002] (tie id DESC)", page1[0].ID, page1[1].ID)
	}

	last1 := page1[len(page1)-1]
	page2, hasMore, err := repo.FindRidesByRider(rider1, 2,
		&cursor.Key{CreatedAt: last1.CreatedAt, ID: last1.ID})
	if err != nil {
		t.Fatalf("rider page 2: %v", err)
	}
	if len(page2) != 2 || hasMore {
		t.Fatalf("rider page2 len=%d hasMore=%v, want 2/false", len(page2), hasMore)
	}
	if page2[0].ID != "00000000-0000-0000-0000-000000000001" ||
		page2[1].ID != "00000000-0000-0000-0000-000000000004" {
		t.Fatalf("rider page2 ids = [%s %s], want [0001 0004] with no dup/gap", page2[0].ID, page2[1].ID)
	}

	// Driver history uses the same keyset contract.
	driverPage1, hasMore, err := repo.FindRidesByDriver(driver1, 1, nil)
	if err != nil {
		t.Fatalf("driver page 1: %v", err)
	}
	if len(driverPage1) != 1 || !hasMore || driverPage1[0].ID != "00000000-0000-0000-0000-000000000011" {
		t.Fatalf("driver page1 len=%d hasMore=%v rows=%+v, want 0011 + more", len(driverPage1), hasMore, driverPage1)
	}
	driverLast := driverPage1[0]
	driverPage2, hasMore, err := repo.FindRidesByDriver(driver1, 1,
		&cursor.Key{CreatedAt: driverLast.CreatedAt, ID: driverLast.ID})
	if err != nil {
		t.Fatalf("driver page 2: %v", err)
	}
	if len(driverPage2) != 1 || hasMore || driverPage2[0].ID != "00000000-0000-0000-0000-000000000012" {
		t.Fatalf("driver page2 len=%d hasMore=%v rows=%+v, want final 0012", len(driverPage2), hasMore, driverPage2)
	}

	// Invalid cursor id fails closed with the shared cursor sentinel.
	badKey := &cursor.Key{CreatedAt: time.Now().UTC(), ID: "not-a-uuid"}
	if _, _, err := repo.FindRidesByRider(rider1, 2, badKey); !errors.Is(err, cursor.ErrInvalidCursor) {
		t.Fatalf("invalid cursor err = %v, want ErrInvalidCursor", err)
	}
	if _, _, err := repo.FindRidesByDriver(driver1, 2, badKey); !errors.Is(err, cursor.ErrInvalidCursor) {
		t.Fatalf("invalid driver cursor err = %v, want ErrInvalidCursor", err)
	}
}
