//go:build integration

package database

import (
	"fmt"
	"testing"
	"time"

	"github.com/jmoiron/sqlx"

	"ride-hailing-api/internal/config"
)

// TestFreshSchemaMigrationsAreCanonical runs the complete embedded migration
// chain against an empty schema. The pre-production schema is fresh-start
// canonical: legacy backfill/cleanup migrations are not part of the chain.
func TestFreshSchemaMigrationsAreCanonical(t *testing.T) {
	cfg := config.Load()
	admin, err := sqlx.Connect("postgres", cfg.DatabaseURL())
	if err != nil {
		t.Skipf("no database available: %v", err)
	}
	t.Cleanup(func() { _ = admin.Close() })

	schema := fmt.Sprintf("fresh_migrations_it_%d", time.Now().UnixNano())
	mustExecDB(t, admin, "CREATE SCHEMA "+schema)
	t.Cleanup(func() { _, _ = admin.Exec("DROP SCHEMA IF EXISTS " + schema + " CASCADE") })

	db, err := sqlx.Connect("postgres", cfg.DatabaseURL()+"&search_path="+schema+",public")
	if err != nil {
		t.Fatalf("connect fresh schema: %v", err)
	}
	t.Cleanup(func() { _ = db.Close() })

	if err := RunMigrations(db); err != nil {
		t.Fatalf("RunMigrations on fresh schema: %v", err)
	}

	var legacyColumns int
	if err := db.Get(&legacyColumns, `SELECT COUNT(*) FROM information_schema.columns
		WHERE table_schema = $1 AND (
			(table_name = 'rides' AND column_name = 'cancellation_fee') OR
			(table_name = 'ride_tips' AND column_name = 'amount') OR
			(table_name = 'promotions' AND column_name IN ('discount_value', 'max_uses', 'expires_at'))
		)`, schema); err != nil {
		t.Fatalf("check legacy columns: %v", err)
	}
	if legacyColumns != 0 {
		t.Fatalf("legacy columns present on fresh schema: %d", legacyColumns)
	}

	var canonicalColumns int
	if err := db.Get(&canonicalColumns, `SELECT COUNT(*) FROM information_schema.columns
		WHERE table_schema = $1 AND (
			(table_name = 'ride_tips' AND column_name = 'amount_cents') OR
			(table_name = 'promotions' AND column_name IN ('slug', 'region_id', 'discount_cents', 'discount_bps'))
		)`, schema); err != nil {
		t.Fatalf("check canonical columns: %v", err)
	}
	if canonicalColumns != 5 {
		t.Fatalf("canonical columns on fresh schema = %d, want 5", canonicalColumns)
	}

	for _, table := range []string{
		"region_features", "legacy_money_backfill_audit", "legacy_promotion_cleanup_audit",
		"applied_promotions",
	} {
		var exists bool
		if err := db.Get(&exists, `SELECT to_regclass(quote_ident($1) || '.' || $2) IS NOT NULL`,
			schema, table); err != nil {
			t.Fatalf("check absent table %s: %v", table, err)
		}
		if exists {
			t.Fatalf("legacy table %s exists on fresh schema", table)
		}
	}

	var rideStopProgressColumns int
	if err := db.Get(&rideStopProgressColumns, `SELECT COUNT(*) FROM information_schema.columns
		WHERE table_schema = $1 AND table_name = 'ride_stops'
		  AND column_name IN ('status', 'passed_at')`, schema); err != nil {
		t.Fatalf("check ride_stops progress columns: %v", err)
	}
	if rideStopProgressColumns != 2 {
		t.Fatalf("ride_stops progress columns = %d, want 2", rideStopProgressColumns)
	}
	var rideStopProgressChecks int
	if err := db.Get(&rideStopProgressChecks, `SELECT COUNT(*) FROM pg_constraint
		WHERE conrelid = $1::regclass
		  AND conname IN ('ride_stops_status_check', 'ride_stops_status_passed_at_check',
		      'ride_stops_destination_pending_check')`,
		schema+".ride_stops"); err != nil {
		t.Fatalf("check ride_stops progress constraints: %v", err)
	}
	if rideStopProgressChecks != 3 {
		t.Fatalf("ride_stops progress check constraints = %d, want 3", rideStopProgressChecks)
	}

	var constraints, indexes int
	if err := db.Get(&constraints, `SELECT COUNT(*) FROM pg_constraint
		WHERE conrelid = $1::regclass
		  AND conname IN ('rider_favorites_name_check', 'rider_favorites_address_check',
		      'rider_favorites_lat_check', 'rider_favorites_lng_check',
		      'rider_favorites_provider_check', 'rider_favorites_place_id_check')`,
		schema+".rider_favorites"); err != nil {
		t.Fatalf("check rider_favorites constraints: %v", err)
	}
	if constraints != 6 {
		t.Fatalf("rider_favorites canonical check constraints = %d, want 6", constraints)
	}
	if err := db.Get(&indexes, `SELECT COUNT(*) FROM pg_indexes
		WHERE schemaname = $1 AND tablename = 'promotions'
		  AND indexname IN ('uq_promotions_code_upper', 'uq_promotions_slug',
		      'idx_promotions_region_active')`, schema); err != nil {
		t.Fatalf("check promotions indexes: %v", err)
	}
	if indexes != 3 {
		t.Fatalf("promotions canonical indexes = %d, want 3", indexes)
	}
}
