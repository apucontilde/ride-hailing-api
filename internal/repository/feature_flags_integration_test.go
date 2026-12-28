//go:build integration

package repository

import (
	"fmt"
	"os"
	"testing"
	"time"

	"ride-hailing-api/internal/config"
	"ride-hailing-api/internal/features"
)

// TestRegionFeaturesMigrationAndResolver applies the real 032 migration file
// onto a dedicated schema (with the routing_regions FK target) and exercises
// the DB-backed resolver: explicit region overrides win in both directions,
// absent regions fall back to the env default, Invalidate refreshes the cache,
// and the FK cascades on region deletion.
func TestRegionFeaturesMigrationAndResolver(t *testing.T) {
	admin := connectPG(t)
	schema := fmt.Sprintf("region_features_it_%d", time.Now().UnixNano())
	mustExec(t, admin, "CREATE SCHEMA "+schema)
	t.Cleanup(func() { _, _ = admin.Exec("DROP SCHEMA IF EXISTS " + schema + " CASCADE") })

	db := connectDSN(t, config.Load().DatabaseURL()+"&search_path="+schema+",public")
	db.SetMaxOpenConns(1)

	mustExec(t, db, `CREATE TABLE routing_regions (
		region_id      TEXT PRIMARY KEY,
		default_region BOOLEAN NOT NULL DEFAULT FALSE
	)`)
	mustExec(t, db, `INSERT INTO routing_regions (region_id, default_region) VALUES
		('cr-sj', TRUE), ('cr-lc', FALSE)`)

	migration, err := os.ReadFile("../database/migrations/032_region_features.up.sql")
	if err != nil {
		t.Fatalf("read migration 032: %v", err)
	}
	if _, err := db.Exec(string(migration)); err != nil {
		t.Fatalf("apply migration 032: %v", err)
	}

	mustExec(t, db, `INSERT INTO region_features (region_id, feature_key, enabled)
		VALUES ('cr-sj', 'tips', TRUE)`)

	flags := features.NewFlags(db, config.FeatureFlags{
		TipsEnabled:      false,
		PGRoutingEnabled: true,
	})

	if !flags.IsEnabled(features.FeatureTips, "cr-sj") {
		t.Error("region override tips=true should beat global default false")
	}
	if flags.IsEnabled(features.FeatureTips, "cr-lc") {
		t.Error("absent region override should fall back to global default false")
	}
	if !flags.IsEnabled(features.FeaturePGRouting, "cr-sj") {
		t.Error("absent pgrouting override should fall back to global default true")
	}
	if got := flags.RegionOverrides(features.FeatureTips)["cr-sj"]; !got {
		t.Errorf("RegionOverrides(tips)[cr-sj] = %v, want true", got)
	}

	// A later explicit false override wins after the cache is invalidated.
	mustExec(t, db, `UPDATE region_features SET enabled = FALSE
		WHERE region_id = 'cr-sj' AND feature_key = 'tips'`)
	flags.Invalidate()
	if flags.IsEnabled(features.FeatureTips, "cr-sj") {
		t.Error("region override tips=false should beat global default after invalidate")
	}

	// FK to routing_regions and ON DELETE CASCADE.
	if _, err := db.Exec(`INSERT INTO region_features (region_id, feature_key, enabled)
		VALUES ('missing', 'tips', TRUE)`); err == nil {
		t.Error("region_features row for an unknown region must violate FK")
	}
	mustExec(t, db, `DELETE FROM routing_regions WHERE region_id = 'cr-sj'`)
	var count int
	if err := db.Get(&count, `SELECT COUNT(*) FROM region_features WHERE region_id = 'cr-sj'`); err != nil {
		t.Fatalf("count after cascade: %v", err)
	}
	if count != 0 {
		t.Errorf("region_features rows after region delete = %d, want 0 (ON DELETE CASCADE)", count)
	}
}
