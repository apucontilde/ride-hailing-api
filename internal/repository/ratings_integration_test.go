//go:build integration

package repository

import (
	"errors"
	"testing"
	"time"

	"github.com/jmoiron/sqlx"

	"ride-hailing-api/internal/cursor"
)

// setupTempRatingsTable creates the TEMP ratings fixture on a single-connection
// handle so the real table is never touched and every unqualified `ratings`
// reference resolves to the fixture.
func setupTempRatingsTable(t *testing.T) *sqlx.DB {
	t.Helper()
	db := connectPG(t)
	db.SetMaxOpenConns(1)
	t.Cleanup(func() { _, _ = db.Exec("DROP TABLE IF EXISTS ratings") })

	mustExec(t, db, `CREATE TEMP TABLE ratings (
		id         UUID        PRIMARY KEY,
		ride_id    UUID        NOT NULL,
		rater_role TEXT        NOT NULL,
		rater_id   UUID        NOT NULL,
		ratee_id   UUID        NOT NULL,
		score      INTEGER     NOT NULL,
		comment    TEXT        NOT NULL DEFAULT '',
		created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
	)`)
	return db
}

// TestFindRatingsByRaterIntegration exercises the real rater-scoped SQL against
// a live DB: ordering, keyset paging, role scoping and the per-ride filter.
func TestFindRatingsByRaterIntegration(t *testing.T) {
	db := setupTempRatingsTable(t)

	const (
		driver1 = "11111111-1111-1111-1111-111111111111"
		rider1  = "22222222-2222-2222-2222-222222222222"
		driver2 = "33333333-3333-3333-3333-333333333333"
		ride1   = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa"
		ride2   = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb"
	)

	// driver1 submitted two ratings; rider1 submitted one on the SAME ride1
	// (the UNIQUE(ride_id, rater_role) pair); driver2 submitted an unrelated
	// rating. created_at is explicit so ordering and paging are deterministic.
	mustExec(t, db, `INSERT INTO ratings (id, ride_id, rater_role, rater_id, ratee_id, score, comment, created_at) VALUES
		('00000000-0000-0000-0000-000000000001', $1, 'driver', $2, $3, 5, 'smooth', NOW() - INTERVAL '2 hours'),
		('00000000-0000-0000-0000-000000000002', $4, 'driver', $2, $3, 3, '',       NOW() - INTERVAL '1 hour'),
		('00000000-0000-0000-0000-000000000003', $1, 'rider',  $3, $2, 1, 'meh',    NOW()),
		('00000000-0000-0000-0000-000000000004', $4, 'driver', $5, $3, 4, '',       NOW())`,
		ride1, driver1, rider1, ride2, driver2)

	repo := NewRideRepo(db)

	// Newest first, scoped to (driver1, driver). Page 1 has more.
	page1, hasMore, err := repo.FindRatingsByRater(driver1, "driver", "", 1, nil)
	if err != nil {
		t.Fatalf("FindRatingsByRater page 1: %v", err)
	}
	if len(page1) != 1 || !hasMore {
		t.Fatalf("page1 len=%d hasMore=%v, want 1/true", len(page1), hasMore)
	}
	if page1[0].RideID != ride2 || page1[0].Score != 3 {
		t.Errorf("page1[0] = ride %s score %d, want ride2/3 (newest first)", page1[0].RideID, page1[0].Score)
	}
	if page1[0].RaterRole != "driver" {
		t.Errorf("rater_role = %q, want driver", page1[0].RaterRole)
	}

	// Cursor advances into the older row and the second page is final.
	key := &cursor.Key{CreatedAt: page1[0].CreatedAt, ID: page1[0].ID}
	page2, hasMore, err := repo.FindRatingsByRater(driver1, "driver", "", 1, key)
	if err != nil {
		t.Fatalf("FindRatingsByRater page 2: %v", err)
	}
	if len(page2) != 1 || hasMore || page2[0].RideID != ride1 || page2[0].Score != 5 {
		t.Fatalf("page2 len=%d hasMore=%v rows=%+v, want final ride1/5", len(page2), hasMore, page2)
	}

	// A cursor past the oldest row is an empty non-nil final page.
	oldestKey := &cursor.Key{CreatedAt: page2[0].CreatedAt, ID: page2[0].ID}
	empty, hasMore, err := repo.FindRatingsByRater(driver1, "driver", "", 10, oldestKey)
	if err != nil {
		t.Fatalf("FindRatingsByRater past end: %v", err)
	}
	if len(empty) != 0 || hasMore || empty == nil {
		t.Fatalf("past-end len=%d hasMore=%v nil=%v, want empty non-nil final page", len(empty), hasMore, empty == nil)
	}

	// Invalid cursor id fails closed with the shared cursor sentinel.
	badKey := &cursor.Key{CreatedAt: time.Now().UTC(), ID: "not-a-uuid"}
	if _, _, err := repo.FindRatingsByRater(driver1, "driver", "", 10, badKey); !errors.Is(err, cursor.ErrInvalidCursor) {
		t.Fatalf("invalid cursor err = %v, want ErrInvalidCursor", err)
	}

	// Role scoping: driver1's rows are all rater_role='driver', so querying the
	// same rater_id as a rider returns nothing.
	noRider, hasMore, err := repo.FindRatingsByRater(driver1, "rider", "", 10, nil)
	if err != nil {
		t.Fatalf("FindRatingsByRater rider role: %v", err)
	}
	if len(noRider) != 0 || hasMore {
		t.Fatalf("driver1/rider rows=%+v hasMore=%v, want 0 (role leak)", noRider, hasMore)
	}

	// ...and the rider's own submission is reachable only under rater_role='rider'.
	riderRows, hasMore, err := repo.FindRatingsByRater(rider1, "rider", "", 10, nil)
	if err != nil {
		t.Fatalf("FindRatingsByRater rider own: %v", err)
	}
	if len(riderRows) != 1 || hasMore || riderRows[0].Score != 1 {
		t.Fatalf("rider1/rider rows=%+v hasMore=%v, want one score-1 row", riderRows, hasMore)
	}

	// Per-ride existence filter: a known (rater, ride) pair returns exactly
	// that rater's row, so a client can resolve rated/unrated for one ride
	// without walking the paginated list.
	byRide, hasMore, err := repo.FindRatingsByRater(driver1, "driver", ride2, 10, nil)
	if err != nil {
		t.Fatalf("FindRatingsByRater by ride: %v", err)
	}
	if len(byRide) != 1 || hasMore || byRide[0].RideID != ride2 || byRide[0].Score != 3 {
		t.Fatalf("driver1/ride2 rows=%+v hasMore=%v, want one ride2/3 row", byRide, hasMore)
	}

	// The same ride under the other rater_role is a different row; scoping by
	// ride does not leak across roles or raters.
	byRideRider, hasMore, err := repo.FindRatingsByRater(rider1, "rider", ride1, 10, nil)
	if err != nil {
		t.Fatalf("FindRatingsByRater by ride rider: %v", err)
	}
	if len(byRideRider) != 1 || hasMore || byRideRider[0].Score != 1 {
		t.Fatalf("rider1/ride1 rows=%+v hasMore=%v, want one score-1 row", byRideRider, hasMore)
	}
	other, hasMore, err := repo.FindRatingsByRater(driver2, "driver", ride1, 10, nil)
	if err != nil {
		t.Fatalf("FindRatingsByRater by ride other rater: %v", err)
	}
	if len(other) != 0 || hasMore {
		t.Fatalf("driver2/ride1 rows=%+v hasMore=%v, want 0 (another rater's row leaked)", other, hasMore)
	}

	// An unrated ride is 0 rows, not an error — the definitive "unrated".
	none, hasMore, err := repo.FindRatingsByRater(driver1, "driver", "cccccccc-cccc-cccc-cccc-cccccccccccc", 10, nil)
	if err != nil {
		t.Fatalf("FindRatingsByRater unrated ride: %v", err)
	}
	if len(none) != 0 || hasMore {
		t.Fatalf("driver1/unknown-ride rows=%+v hasMore=%v, want 0", none, hasMore)
	}
}

// TestFindRatingsByRaterCursorTieIntegration pins keyset stability under equal
// timestamps: two limit=2 pages cover every row exactly once with the id DESC
// tiebreaker, the final page reports hasMore=false, and a past-end cursor is
// empty.
func TestFindRatingsByRaterCursorTieIntegration(t *testing.T) {
	db := setupTempRatingsTable(t)
	const (
		rater  = "11111111-1111-1111-1111-111111111111"
		ratee  = "22222222-2222-2222-2222-222222222222"
		baseAt = "2026-12-28T12:00:00Z"
	)
	// ids 0002 and 0003 share created_at; id DESC puts 0003 before 0002.
	mustExec(t, db, `INSERT INTO ratings (id, ride_id, rater_role, rater_id, ratee_id, score, comment, created_at) VALUES
		('00000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001', 'driver', $1, $2, 1, '', $3::timestamptz - INTERVAL '2 hours'),
		('00000000-0000-0000-0000-000000000002', '10000000-0000-0000-0000-000000000002', 'driver', $1, $2, 2, '', $3::timestamptz),
		('00000000-0000-0000-0000-000000000003', '10000000-0000-0000-0000-000000000003', 'driver', $1, $2, 3, '', $3::timestamptz),
		('00000000-0000-0000-0000-000000000004', '10000000-0000-0000-0000-000000000004', 'driver', $1, $2, 4, '', $3::timestamptz + INTERVAL '1 hour')`,
		rater, ratee, baseAt)

	repo := NewRideRepo(db)

	page1, hasMore, err := repo.FindRatingsByRater(rater, "driver", "", 2, nil)
	if err != nil {
		t.Fatalf("page 1: %v", err)
	}
	if len(page1) != 2 || !hasMore {
		t.Fatalf("page1 len=%d hasMore=%v, want 2/true", len(page1), hasMore)
	}
	if page1[0].ID != "00000000-0000-0000-0000-000000000004" ||
		page1[1].ID != "00000000-0000-0000-0000-000000000003" {
		t.Fatalf("page1 ids = [%s %s], want [0004 0003] (tie id DESC)", page1[0].ID, page1[1].ID)
	}

	last1 := page1[len(page1)-1]
	page2, hasMore, err := repo.FindRatingsByRater(rater, "driver", "", 2,
		&cursor.Key{CreatedAt: last1.CreatedAt, ID: last1.ID})
	if err != nil {
		t.Fatalf("page 2: %v", err)
	}
	if len(page2) != 2 || hasMore {
		t.Fatalf("page2 len=%d hasMore=%v, want 2/false", len(page2), hasMore)
	}
	if page2[0].ID != "00000000-0000-0000-0000-000000000002" ||
		page2[1].ID != "00000000-0000-0000-0000-000000000001" {
		t.Fatalf("page2 ids = [%s %s], want [0002 0001] with no dup/gap", page2[0].ID, page2[1].ID)
	}

	// Past the oldest row: empty final page.
	oldest := page2[len(page2)-1]
	past, hasMore, err := repo.FindRatingsByRater(rater, "driver", "", 2,
		&cursor.Key{CreatedAt: oldest.CreatedAt, ID: oldest.ID})
	if err != nil {
		t.Fatalf("past end: %v", err)
	}
	if len(past) != 0 || hasMore {
		t.Fatalf("past end len=%d hasMore=%v, want 0/false", len(past), hasMore)
	}
}
