//go:build integration

package repository

import (
	"errors"
	"math"
	"testing"
)

// TestPlacesRepoFindPlaceByIDIntegration exercises the real FindPlaceByID SQL
// against a live PostGIS DB: ST_X/ST_Y projection, nullable address scanning,
// and sql.ErrNoRows -> ErrNotFound classification.
func TestPlacesRepoFindPlaceByIDIntegration(t *testing.T) {
	db := connectPG(t)
	db.SetMaxOpenConns(1)
	t.Cleanup(func() { _, _ = db.Exec("DROP TABLE IF EXISTS places") })

	createPlacesTable(t, db)
	repo := NewPlacesRepo(db)

	const (
		placeID = "11111111-1111-1111-1111-111111111111"
		addr    = "1 Main St"
	)
	mustExec(t, db, `INSERT INTO places (id, osm_type, osm_id, name, category, address, location)
		VALUES ($1, 'node', 42, 'Central Park', 'park', $2,
		        ST_SetSRID(ST_MakePoint($3, $4), 4326)::GEOGRAPHY)`,
		placeID, addr, -84.08, 9.93)

	place, err := repo.FindPlaceByID(placeID)
	if err != nil {
		t.Fatalf("FindPlaceByID(%s): %v", placeID, err)
	}
	if place.ID != placeID || place.Name != "Central Park" || place.Category != "park" {
		t.Fatalf("place = %+v, want id/name/category from the seeded row", place)
	}
	if place.Address == nil || *place.Address != addr {
		t.Fatalf("place.Address = %v, want %q", place.Address, addr)
	}
	if math.Abs(place.Lat-9.93) > 1e-9 || math.Abs(place.Lng-(-84.08)) > 1e-9 {
		t.Fatalf("place coords = (%v, %v), want (9.93, -84.08)", place.Lat, place.Lng)
	}

	unknown := "22222222-2222-2222-2222-222222222222"
	if _, err = repo.FindPlaceByID(unknown); !errors.Is(err, ErrNotFound) {
		t.Fatalf("FindPlaceByID(%s) error = %v, want ErrNotFound", unknown, err)
	}
}
