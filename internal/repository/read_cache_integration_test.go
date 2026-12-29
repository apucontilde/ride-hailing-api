//go:build integration

package repository

import (
	"testing"
	"time"
)

// DB-backed validation of the immutable read caches against the real SQL:
// effective-dated active-card boundaries, the max-age backstop after an operator
// write, and the routing_regions registry snapshot refresh.
func TestFareAndRegistryReadCachesIntegration(t *testing.T) {
	db := connectPG(t)
	db.SetMaxOpenConns(1)
	t.Cleanup(func() { _, _ = db.Exec("DROP TABLE IF EXISTS fare_demand_windows") })
	t.Cleanup(func() { _, _ = db.Exec("DROP TABLE IF EXISTS fare_rates") })
	t.Cleanup(func() { _, _ = db.Exec("DROP TABLE IF EXISTS fare_regions") })
	t.Cleanup(func() { _, _ = db.Exec("DROP TABLE IF EXISTS routing_regions") })

	createFareRegionsTable(t, db)
	createFareRatesTable(t, db)
	createFareRatesActiveIndex(t, db)
	createFareDemandWindowsTable(t, db)
	createRoutingRegionsTable(t, db)

	base := time.Now().UTC().Truncate(time.Microsecond)
	boundary := base.Add(2 * time.Minute)

	mustExec(t, db, `INSERT INTO fare_regions (region_id, currency, timezone) VALUES
		('cr-sj', 'USD', 'America/Costa_Rica')`)
	mustExec(t, db, `INSERT INTO routing_regions (region_id, default_region) VALUES
		('cr-sj', TRUE)`)
	// sedan: old card closes at boundary, future card opens exactly at boundary.
	mustExec(t, db, `INSERT INTO fare_rates
		(region_id, vehicle_type, currency, base_fare_cents, per_km_cents, per_min_cents, effective_from, effective_to)
		VALUES
		('cr-sj', 'sedan', 'USD', 400, 100, 40, $1, $2),
		('cr-sj', 'sedan', 'USD', 600, 200, 60, $2, NULL)`,
		base.Add(-2*time.Hour), boundary)
	// suv: one open-ended card for the max-age operator-write refresh case.
	mustExec(t, db, `INSERT INTO fare_rates
		(region_id, vehicle_type, currency, base_fare_cents, per_km_cents, per_min_cents, effective_from, effective_to)
		VALUES ('cr-sj', 'suv', 'USD', 800, 200, 70, $1, NULL)`, base.Add(-2*time.Hour))

	now := base
	repo := NewFareRepo(db)
	repo.setReadCacheClock(func() time.Time { return now })

	// Active old card, cached until the boundary even though max-age is longer.
	rate, err := repo.GetActiveFareRate("cr-sj", "sedan", now)
	if err != nil || rate.BaseFareCents != 400 {
		t.Fatalf("cold sedan = %+v / %v, want old 400", rate, err)
	}
	now = base.Add(time.Minute)
	rate, err = repo.GetActiveFareRate("cr-sj", "sedan", now)
	if err != nil || rate.BaseFareCents != 400 {
		t.Fatalf("cache hit sedan = %+v / %v, want old 400", rate, err)
	}
	// At the boundary the future card takes effect and the expired card is gone.
	now = boundary.Add(time.Second)
	rate, err = repo.GetActiveFareRate("cr-sj", "sedan", now)
	if err != nil || rate.BaseFareCents != 600 {
		t.Fatalf("at boundary sedan = %+v / %v, want new 600", rate, err)
	}

	// Max-age backstop: an operator write (close old + insert new, as
	// make seed-fares does) is not visible until the declared max-age, then is.
	suvBase := base
	now = suvBase
	rate, err = repo.GetActiveFareRate("cr-sj", "suv", now)
	if err != nil || rate.BaseFareCents != 800 {
		t.Fatalf("cold suv = %+v / %v, want 800", rate, err)
	}
	mustExec(t, db, `UPDATE fare_rates SET effective_to = $1
		WHERE region_id = 'cr-sj' AND vehicle_type = 'suv' AND effective_to IS NULL`, suvBase.Add(time.Second))
	mustExec(t, db, `INSERT INTO fare_rates
		(region_id, vehicle_type, currency, base_fare_cents, per_km_cents, per_min_cents, effective_from, effective_to)
		VALUES ('cr-sj', 'suv', 'USD', 900, 220, 75, $1, NULL)`, suvBase.Add(time.Second))
	now = suvBase.Add(3 * time.Minute)
	rate, err = repo.GetActiveFareRate("cr-sj", "suv", now)
	if err != nil || rate.BaseFareCents != 800 {
		t.Fatalf("within max-age suv = %+v / %v, want cached 800 (bounded staleness)", rate, err)
	}
	now = suvBase.Add(activeFareRateCacheMaxAge)
	rate, err = repo.GetActiveFareRate("cr-sj", "suv", now)
	if err != nil || rate.BaseFareCents != 900 {
		t.Fatalf("after max-age suv = %+v / %v, want refreshed 900", rate, err)
	}

	// Registry snapshot: an operator-added region appears after max-age.
	regStart := time.Now().UTC()
	regNow := regStart
	navRepo := NewNavigationRepo(db, 50000)
	navRepo.regionCache.setNow(func() time.Time { return regNow })
	regions, err := navRepo.RegisteredRegions()
	if err != nil || len(regions) != 1 {
		t.Fatalf("cold registry = %+v / %v, want 1 region", regions, err)
	}
	mustExec(t, db, `INSERT INTO routing_regions (region_id, default_region) VALUES ('cr-lc', FALSE)`)
	regions, err = navRepo.RegisteredRegions()
	if err != nil || len(regions) != 1 {
		t.Fatalf("cached registry = %+v / %v, want still 1 before max-age", regions, err)
	}
	regNow = regStart.Add(regionRegistryCacheMaxAge)
	regions, err = navRepo.RegisteredRegions()
	if err != nil || len(regions) != 2 {
		t.Fatalf("refreshed registry = %+v / %v, want 2 regions", regions, err)
	}
}
