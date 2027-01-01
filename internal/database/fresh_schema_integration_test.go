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

	// Migration 051: Cash payment method snapshot + earnings settlement split.
	var cashColumns int
	if err := db.Get(&cashColumns, `SELECT COUNT(*) FROM information_schema.columns
		WHERE table_schema = $1 AND (
			(table_name = 'rides' AND column_name = 'payment_method_type') OR
			(table_name = 'driver_earnings' AND column_name = 'settlement_type')
		)`, schema); err != nil {
		t.Fatalf("check migration 051 columns: %v", err)
	}
	if cashColumns != 2 {
		t.Fatalf("migration 051 columns = %d, want 2", cashColumns)
	}
	var cashChecks int
	if err := db.Get(&cashChecks, `SELECT COUNT(*) FROM pg_constraint
		WHERE conrelid = $1::regclass
		  AND conname IN ('rides_payment_method_type_check', 'rides_cash_no_payment_method_check')`,
		schema+".rides"); err != nil {
		t.Fatalf("check rides cash constraints: %v", err)
	}
	if cashChecks != 2 {
		t.Fatalf("rides cash check constraints = %d, want 2", cashChecks)
	}
	var earningsChecks int
	if err := db.Get(&earningsChecks, `SELECT COUNT(*) FROM pg_constraint
		WHERE conrelid = $1::regclass
		  AND conname IN ('driver_earnings_settlement_type_check', 'driver_earnings_status_check')`,
		schema+".driver_earnings"); err != nil {
		t.Fatalf("check driver_earnings cash constraints: %v", err)
	}
	if earningsChecks != 2 {
		t.Fatalf("driver_earnings cash check constraints = %d, want 2", earningsChecks)
	}
	// The named status constraint allows confirmed only for cash ride_earning.
	mustExecDB(t, db, `INSERT INTO users (id, email, phone, password_hash) VALUES
		('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'earnings-driver@test.com', '+5200000001', 'h'),
		('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'earnings-rider@test.com', '+5200000002', 'h')`)
	mustExecDB(t, db, `INSERT INTO drivers (user_id) VALUES ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa')`)
	mustExecDB(t, db, `INSERT INTO riders (user_id) VALUES ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb')`)
	mustExecDB(t, db, `INSERT INTO rides (id, rider_id, pickup_lat, pickup_lng, dropoff_lat, dropoff_lng) VALUES
		('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 1, 1, 2, 2),
		('cccccccc-cccc-cccc-cccc-cccccccccccc', 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 1, 1, 2, 2)`)
	if _, err := db.Exec(`INSERT INTO driver_earnings
		(driver_id, ride_id, kind, amount_cents, status, settlement_type, currency)
		VALUES ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
		        'ride_earning', 100, 'confirmed', 'platform', 'USD')`); err == nil {
		t.Fatal("driver_earnings accepted confirmed for a platform credit")
	}
	if _, err := db.Exec(`INSERT INTO driver_earnings
		(driver_id, ride_id, kind, amount_cents, status, settlement_type, currency)
		VALUES ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'cccccccc-cccc-cccc-cccc-cccccccccccc',
		        'ride_earning', 100, 'confirmed', 'cash', 'USD')`); err != nil {
		t.Fatalf("driver_earnings rejected confirmed cash ride_earning: %v", err)
	}

	// Migration 052: nullable snapped coordinate pairs + destination sentinel
	// mirror trigger constraints.
	var snapColumns int
	if err := db.Get(&snapColumns, `SELECT COUNT(*) FROM information_schema.columns
		WHERE table_schema = $1 AND (
			(table_name = 'rides' AND column_name IN
				('pickup_snapped_lat', 'pickup_snapped_lng', 'dropoff_snapped_lat', 'dropoff_snapped_lng')) OR
			(table_name = 'ride_stops' AND column_name IN ('snapped_lat', 'snapped_lng'))
		)`, schema); err != nil {
		t.Fatalf("check migration 052 columns: %v", err)
	}
	if snapColumns != 6 {
		t.Fatalf("migration 052 columns = %d, want 6", snapColumns)
	}
	var rideSnapChecks, stopSnapChecks int
	if err := db.Get(&rideSnapChecks, `SELECT COUNT(*) FROM pg_constraint
		WHERE conrelid = $1::regclass AND conname IN (
			'rides_pickup_snapped_pair_check', 'rides_pickup_snapped_lat_check', 'rides_pickup_snapped_lng_check',
			'rides_dropoff_snapped_pair_check', 'rides_dropoff_snapped_lat_check', 'rides_dropoff_snapped_lng_check')`,
		schema+".rides"); err != nil {
		t.Fatalf("check rides snap constraints: %v", err)
	}
	if rideSnapChecks != 6 {
		t.Fatalf("rides snap check constraints = %d, want 6", rideSnapChecks)
	}
	if err := db.Get(&stopSnapChecks, `SELECT COUNT(*) FROM pg_constraint
		WHERE conrelid = $1::regclass AND conname IN (
			'ride_stops_snapped_pair_check', 'ride_stops_snapped_lat_check', 'ride_stops_snapped_lng_check')`,
		schema+".ride_stops"); err != nil {
		t.Fatalf("check ride_stops snap constraints: %v", err)
	}
	if stopSnapChecks != 3 {
		t.Fatalf("ride_stops snap check constraints = %d, want 3", stopSnapChecks)
	}
	var mirrorTriggers int
	if err := db.Get(&mirrorTriggers, `SELECT COUNT(*) FROM pg_trigger t
		JOIN pg_class c ON c.oid = t.tgrelid
		JOIN pg_namespace n ON n.oid = c.relnamespace
		WHERE n.nspname = $1 AND t.tgname IN (
			'trg_rides_destination_snap_mirror', 'trg_ride_stops_destination_snap_mirror')`, schema); err != nil {
		t.Fatalf("check destination snap mirror triggers: %v", err)
	}
	if mirrorTriggers != 2 {
		t.Fatalf("destination snap mirror triggers = %d, want 2", mirrorTriggers)
	}

	// Migration 053: right-of-way edge attributes (oneway/highway_type/
	// road_class/osm_way_id/max_speed_kmh) + oneway/road_class CHECKs. cost
	// stays pure metres and existing rows default to undirected/default class.
	var rightOfWayColumns int
	if err := db.Get(&rightOfWayColumns, `SELECT COUNT(*) FROM information_schema.columns
		WHERE table_schema = $1 AND table_name = 'road_network_edges_pgr'
		  AND column_name IN ('oneway', 'highway_type', 'road_class', 'osm_way_id', 'max_speed_kmh')`,
		schema); err != nil {
		t.Fatalf("check migration 053 columns: %v", err)
	}
	if rightOfWayColumns != 5 {
		t.Fatalf("migration 053 columns = %d, want 5", rightOfWayColumns)
	}
	var rightOfWayChecks int
	if err := db.Get(&rightOfWayChecks, `SELECT COUNT(*) FROM pg_constraint
		WHERE conrelid = $1::regclass
		  AND conname IN ('road_network_edges_pgr_oneway_check', 'road_network_edges_pgr_road_class_check')`,
		schema+".road_network_edges_pgr"); err != nil {
		t.Fatalf("check migration 053 constraints: %v", err)
	}
	if rightOfWayChecks != 2 {
		t.Fatalf("road_network_edges_pgr right-of-way check constraints = %d, want 2", rightOfWayChecks)
	}
	mustExecDB(t, db, `INSERT INTO road_network_edges_pgr (region_id, id, source, target, cost)
		VALUES ('cr-sj', 1, 1, 2, 42.5)`)
	var defaultOneway, defaultClass int
	if err := db.Get(&defaultOneway, `SELECT oneway FROM road_network_edges_pgr WHERE region_id = 'cr-sj' AND id = 1`); err != nil {
		t.Fatalf("read default oneway: %v", err)
	}
	if err := db.Get(&defaultClass, `SELECT road_class FROM road_network_edges_pgr WHERE region_id = 'cr-sj' AND id = 1`); err != nil {
		t.Fatalf("read default road_class: %v", err)
	}
	if defaultOneway != 0 || defaultClass != 0 {
		t.Fatalf("migration 053 defaults = oneway %d / road_class %d, want 0/0", defaultOneway, defaultClass)
	}
	if _, err := db.Exec(`UPDATE road_network_edges_pgr SET oneway = 2 WHERE region_id = 'cr-sj' AND id = 1`); err == nil {
		t.Fatal("road_network_edges_pgr accepted oneway outside {-1,0,1}")
	}
	if _, err := db.Exec(`UPDATE road_network_edges_pgr SET road_class = 8 WHERE region_id = 'cr-sj' AND id = 1`); err == nil {
		t.Fatal("road_network_edges_pgr accepted road_class outside 0..7")
	}

	// Exercise the pair/range constraints and the deferred destination sentinel
	// mirror rule against the real migrated schema.
	mustExecDB(t, db, `INSERT INTO users (id, email, phone, password_hash)
		VALUES ('dddddddd-dddd-dddd-dddd-dddddddddddd', 'snap@test.com', '+5200000000', 'h')`)
	mustExecDB(t, db, `INSERT INTO riders (user_id) VALUES ('dddddddd-dddd-dddd-dddd-dddddddddddd')`)
	const snapRide = "eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee"
	mustExecDB(t, db, `INSERT INTO rides
		(id, rider_id, pickup_lat, pickup_lng, dropoff_lat, dropoff_lng,
		 pickup_snapped_lat, pickup_snapped_lng, dropoff_snapped_lat, dropoff_snapped_lng)
		VALUES ($1, 'dddddddd-dddd-dddd-dddd-dddddddddddd', 9.93, -84.08, 9.94, -84.07, 9.931, -84.081, 9.941, -84.071)`, snapRide)

	if _, err := db.Exec(`INSERT INTO rides
		(rider_id, pickup_lat, pickup_lng, dropoff_lat, dropoff_lng, pickup_snapped_lat)
		VALUES ('dddddddd-dddd-dddd-dddd-dddddddddddd', 1, 1, 2, 2, 1)`); err == nil {
		t.Fatal("rides accepted a half snapped pickup pair")
	}
	if _, err := db.Exec(`INSERT INTO rides
		(rider_id, pickup_lat, pickup_lng, dropoff_lat, dropoff_lng, pickup_snapped_lat, pickup_snapped_lng)
		VALUES ('dddddddd-dddd-dddd-dddd-dddddddddddd', 1, 1, 2, 2, 91, 1)`); err == nil {
		t.Fatal("rides accepted an out-of-range snapped pickup latitude")
	}
	if _, err := db.Exec(`INSERT INTO ride_stops
		(ride_id, sequence, kind, lat, lng, snapped_lat)
		VALUES ($1, 1, 'stop', 1, 1, 1)`, snapRide); err == nil {
		t.Fatal("ride_stops accepted a half snapped pair")
	}
	if _, err := db.Exec(`INSERT INTO ride_stops
		(ride_id, sequence, kind, lat, lng, snapped_lat, snapped_lng)
		VALUES ($1, 1, 'destination', 9.94, -84.07, 9.999, -84.071)`, snapRide); err == nil {
		t.Fatal("destination sentinel stored snapped coords that do not mirror rides.dropoff_snapped")
	}
	mustExecDB(t, db, `INSERT INTO ride_stops
		(ride_id, sequence, kind, lat, lng, snapped_lat, snapped_lng)
		VALUES ($1, 1, 'destination', 9.94, -84.07, 9.941, -84.071)`, snapRide)
	if _, err := db.Exec(`UPDATE rides SET dropoff_snapped_lat = 9.95 WHERE id = $1`, snapRide); err == nil {
		t.Fatal("rides accepted a dropoff snapped update that broke the destination sentinel mirror")
	}
}
