//go:build integration

package repository

import (
	"errors"
	"os"
	"path/filepath"
	"testing"

	"ride-hailing-api/internal/model"
)

// TestFavoriteRepoIntegration exercises the real FavoriteRepo SQL against a
// live DB. A TEMP rider_favorites table shadows the real table on a
// single-connection handle, so every unqualified reference resolves to the
// fixture and the partial unique index enforces duplicates in PostgreSQL.
func TestFavoriteRepoIntegration(t *testing.T) {
	db := connectPG(t)
	db.SetMaxOpenConns(1)
	t.Cleanup(func() { _, _ = db.Exec("DROP TABLE IF EXISTS rider_favorites") })

	createRiderFavoritesTable(t, db)
	repo := NewFavoriteRepo(db)

	const (
		riderA = "11111111-1111-1111-1111-111111111111"
		riderB = "22222222-2222-2222-2222-222222222222"
	)

	empty, err := repo.ListByRider(riderA)
	if err != nil {
		t.Fatalf("ListByRider empty: %v", err)
	}
	if empty == nil || len(empty) != 0 {
		t.Fatalf("empty list = %#v, want non-nil empty slice", empty)
	}

	homePlace := "place-1"
	home := model.Favorite{
		Name:     "Home",
		Lat:      9.93,
		Lng:      -84.08,
		Address:  "1 Main St",
		Provider: "google",
		PlaceID:  &homePlace,
	}
	if err = repo.CreateFavorite(riderA, &home); err != nil {
		t.Fatalf("CreateFavorite home: %v", err)
	}
	if home.ID == "" || home.CreatedAt.IsZero() || home.UpdatedAt.IsZero() {
		t.Fatalf("created favorite missing persistence fields: %+v", home)
	}
	if home.Provider != "google" || home.PlaceID == nil || *home.PlaceID != "place-1" {
		t.Fatalf("created favorite identity fields = provider %q place_id %v", home.Provider, home.PlaceID)
	}

	work := model.Favorite{Name: "Work", Lat: 0, Lng: 0}
	if err = repo.CreateFavorite(riderA, &work); err != nil {
		t.Fatalf("CreateFavorite work: %v", err)
	}
	if work.ID == "" || work.PlaceID != nil {
		t.Fatalf("created free-form favorite = %+v, want id and nil place_id", work)
	}

	// Pin timestamps so newest-first ordering is deterministic, then verify
	// the (created_at DESC, id DESC) tie-breaker with equal timestamps.
	mustExec(t, db, `UPDATE rider_favorites SET created_at = '2026-01-01T00:00:00Z' WHERE id = $1`, home.ID)
	mustExec(t, db, `UPDATE rider_favorites SET created_at = '2026-01-02T00:00:00Z' WHERE id = $1`, work.ID)

	list, err := repo.ListByRider(riderA)
	if err != nil {
		t.Fatalf("ListByRider ordering: %v", err)
	}
	if len(list) != 2 || list[0].ID != work.ID || list[1].ID != home.ID {
		t.Fatalf("list = %+v, want [work, home] newest-first", list)
	}
	if list[1].PlaceID == nil || *list[1].PlaceID != "place-1" {
		t.Fatalf("listed home place_id = %v, want place-1", list[1].PlaceID)
	}

	mustExec(t, db, `UPDATE rider_favorites SET created_at = '2026-01-03T00:00:00Z' WHERE rider_id = $1`, riderA)
	tied, err := repo.ListByRider(riderA)
	if err != nil {
		t.Fatalf("ListByRider tie-breaker: %v", err)
	}
	wantFirst := home.ID
	if work.ID > home.ID {
		wantFirst = work.ID
	}
	if len(tied) != 2 || tied[0].ID != wantFirst {
		t.Fatalf("tied list = %+v, want id DESC tie-breaker first=%s", tied, wantFirst)
	}

	// Another rider's rows never leak into the list, and the same place is
	// independent per rider.
	other := model.Favorite{
		Name:     "Other rider home",
		Lat:      9.93,
		Lng:      -84.08,
		Provider: "google",
		PlaceID:  &homePlace,
	}
	if err = repo.CreateFavorite(riderB, &other); err != nil {
		t.Fatalf("CreateFavorite other rider: %v", err)
	}
	otherList, err := repo.ListByRider(riderB)
	if err != nil {
		t.Fatalf("ListByRider other rider: %v", err)
	}
	if len(otherList) != 1 || otherList[0].ID != other.ID {
		t.Fatalf("other rider list = %+v, want only own favorite", otherList)
	}

	// Duplicate (rider, provider, place_id) hits the partial unique index and
	// must be classified as ErrConflict (the handler's 409).
	dupPlace := "place-1"
	duplicate := model.Favorite{
		Name:     "Home again",
		Lat:      9.93,
		Lng:      -84.08,
		Provider: "google",
		PlaceID:  &dupPlace,
	}
	if err = repo.CreateFavorite(riderA, &duplicate); !errors.Is(err, ErrConflict) {
		t.Fatalf("duplicate create error = %v, want errors.Is(err, ErrConflict)", err)
	}

	// Same place under a different provider is distinct.
	otherProviderPlace := "place-1"
	otherProvider := model.Favorite{
		Name:     "Home other provider",
		Lat:      9.93,
		Lng:      -84.08,
		Provider: "mapbox",
		PlaceID:  &otherProviderPlace,
	}
	if err = repo.CreateFavorite(riderA, &otherProvider); err != nil {
		t.Fatalf("CreateFavorite other provider: %v", err)
	}

	// Free-form favorites without place_id are not deduplicated.
	for i := 0; i < 2; i++ {
		gym := model.Favorite{Name: "Gym", Lat: 9.94, Lng: -84.09}
		if err = repo.CreateFavorite(riderA, &gym); err != nil {
			t.Fatalf("CreateFavorite free-form %d: %v", i, err)
		}
	}

	// Unknown and foreign deletes both return ErrNotFound; the foreign row
	// remains intact.
	unknownID := "33333333-3333-3333-3333-333333333333"
	if err = repo.DeleteFavorite(riderA, unknownID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("delete unknown error = %v, want ErrNotFound", err)
	}
	if err = repo.DeleteFavorite(riderB, home.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("delete foreign error = %v, want ErrNotFound", err)
	}
	stillOwned, err := repo.ListByRider(riderA)
	if err != nil {
		t.Fatalf("ListByRider after foreign delete: %v", err)
	}
	foundHome := false
	for _, fav := range stillOwned {
		if fav.ID == home.ID {
			foundHome = true
		}
	}
	if !foundHome {
		t.Fatalf("foreign delete removed home favorite: %+v", stillOwned)
	}

	if err = repo.DeleteFavorite(riderA, home.ID); err != nil {
		t.Fatalf("delete owned favorite: %v", err)
	}
	if err = repo.DeleteFavorite(riderA, home.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("repeat delete error = %v, want ErrNotFound", err)
	}
}

// TestMigration033EvolvesLegacyRiderFavoritesTable proves the migration's
// ALTER path upgrades the original migration-007 table shape in place: legacy
// rows survive with empty provider / NULL place_id / populated updated_at, and
// the new partial unique index is active.
func TestMigration033EvolvesLegacyRiderFavoritesTable(t *testing.T) {
	db := connectPG(t)
	db.SetMaxOpenConns(1)
	t.Cleanup(func() { _, _ = db.Exec("DROP TABLE IF EXISTS rider_favorites") })

	// Original migration-007 shape (no provider/place_id/updated_at).
	mustExec(t, db, `CREATE TEMP TABLE rider_favorites (
		id         UUID          PRIMARY KEY DEFAULT gen_random_uuid(),
		rider_id   UUID          NOT NULL,
		name       TEXT          NOT NULL,
		lat        DOUBLE PRECISION NOT NULL,
		lng        DOUBLE PRECISION NOT NULL,
		address    TEXT          NOT NULL DEFAULT '',
		created_at TIMESTAMPTZ   NOT NULL DEFAULT NOW()
	)`)
	mustExec(t, db, `CREATE INDEX idx_rider_favorites_rider ON rider_favorites(rider_id)`)

	const (
		rider  = "44444444-4444-4444-4444-444444444444"
		legacy = "55555555-5555-5555-5555-555555555555"
	)
	mustExec(t, db, `INSERT INTO rider_favorites (id, rider_id, name, lat, lng, address, created_at)
		VALUES ($1, $2, 'Legacy home', 9.93, -84.08, 'Old address', '2026-01-01T00:00:00Z')`,
		legacy, rider)

	migrationSQL, err := os.ReadFile(filepath.Join("..", "database", "migrations", "033_rider_favorites.up.sql"))
	if err != nil {
		t.Fatalf("read migration 033: %v", err)
	}
	if _, err = db.Exec(string(migrationSQL)); err != nil {
		t.Fatalf("apply migration 033 to legacy temp table: %v", err)
	}

	repo := NewFavoriteRepo(db)
	list, err := repo.ListByRider(rider)
	if err != nil {
		t.Fatalf("ListByRider after migration: %v", err)
	}
	if len(list) != 1 || list[0].ID != legacy {
		t.Fatalf("legacy row after migration = %+v, want preserved row", list)
	}
	if list[0].Name != "Legacy home" || list[0].Address != "Old address" {
		t.Fatalf("legacy row fields changed: %+v", list[0])
	}
	if list[0].Provider != "" || list[0].PlaceID != nil || list[0].UpdatedAt.IsZero() {
		t.Fatalf("legacy row evolved columns = provider %q place_id %v updated_at %v",
			list[0].Provider, list[0].PlaceID, list[0].UpdatedAt)
	}

	place := "place-after-migration"
	created := model.Favorite{
		Name:     "New place",
		Lat:      9.94,
		Lng:      -84.09,
		Provider: "google",
		PlaceID:  &place,
	}
	if err = repo.CreateFavorite(rider, &created); err != nil {
		t.Fatalf("CreateFavorite after migration: %v", err)
	}
	duplicatePlace := "place-after-migration"
	duplicate := model.Favorite{
		Name:     "Duplicate",
		Lat:      9.94,
		Lng:      -84.09,
		Provider: "google",
		PlaceID:  &duplicatePlace,
	}
	if err = repo.CreateFavorite(rider, &duplicate); !errors.Is(err, ErrConflict) {
		t.Fatalf("duplicate after migration error = %v, want ErrConflict", err)
	}
}
