//go:build integration

package repository

import (
	"testing"

	"github.com/jmoiron/sqlx"
)

// This file is the single source of truth for the TEMP-table DDL the repository
// integration suites use to shadow the real schema. Before it, every
// *_integration_test.go hand-rolled its own CREATE TEMP TABLE, so a migration
// change could leave a fixture silently stale and the same table was declared
// with different column subsets in different files (tests/AUDIT_REPORT.md §5.4;
// api_plans/STATUS.md → Test-audit follow-ups). connectPG/mustExec live in
// pgrouting_repo_integration_test.go; the DDL below builds on them.
//
// Conventions:
//   - Each helper only CREATEs a TEMP table on the caller's handle. The caller
//     still owns SetMaxOpenConns(1) and the t.Cleanup DROP, because the drop has
//     to be registered before the connection is closed.
//   - Every helper accepts testing.TB so the routing benchmark (*testing.B) can
//     reuse the road-network pair.
//   - Where a test genuinely needs a NARROWER row than the migration's full
//     table, the shape is an explicit ridesSchema argument — never a silently
//     relaxed superset.

// ridesSchema selects the canonical TEMP `rides` shape a suite needs.
type ridesSchema int

const (
	// ridesFull mirrors migrations 005 + 019–023 + 027 + 043 + 046 + 051 + 052 and
	// carries every column model.Ride maps (the explicit rideColumns
	// projection), so a ride round-trips. Used by the ride_stops and
	// fare_snapshot suites.
	ridesFull ridesSchema = iota
	// ridesFareQuote is the money + quoted_* subset migration 022's guarded
	// UPDATE reads and writes. It is explicit because that test inserts a bare
	// `(id, money…)` row that the full schema's NOT NULL rider/pickup/… columns
	// would reject — the narrower shape is load-bearing, not an oversight.
	ridesFareQuote
	// ridesActuals is the migration-021 actuals subset (id + actual_duration_s +
	// actual_distance_m + updated_at); same reason as ridesFareQuote.
	ridesActuals
)

// ridesFullColumnsDDL is the column/constraint body shared by every canonical
// `rides` fixture: TEMP tables in this file and scratch-schema tables created by
// suites that need multiple connections. Keeping one body means a migration
// that adds a column read by rideColumns cannot silently drift a fixture.
const ridesFullColumnsDDL = `
			id                      UUID          PRIMARY KEY DEFAULT uuid_generate_v4(),
			rider_id                UUID          NOT NULL,
			driver_id               UUID,
			status                  TEXT          NOT NULL DEFAULT 'pending',
			pickup_lat              DOUBLE PRECISION NOT NULL,
			pickup_lng              DOUBLE PRECISION NOT NULL,
			dropoff_lat             DOUBLE PRECISION NOT NULL,
			dropoff_lng             DOUBLE PRECISION NOT NULL,
			pickup_snapped_lat      DOUBLE PRECISION,
			pickup_snapped_lng      DOUBLE PRECISION,
			dropoff_snapped_lat     DOUBLE PRECISION,
			dropoff_snapped_lng     DOUBLE PRECISION,
			pickup_address          TEXT          NOT NULL DEFAULT '',
			dropoff_address         TEXT          NOT NULL DEFAULT '',
			vehicle_type            TEXT          NOT NULL DEFAULT 'sedan',
			idempotency_key         TEXT          NOT NULL DEFAULT '',
			base_fare               DOUBLE PRECISION NOT NULL DEFAULT 0,
			distance_fare           DOUBLE PRECISION NOT NULL DEFAULT 0,
			time_fare               DOUBLE PRECISION NOT NULL DEFAULT 0,
			surge_multiplier        DOUBLE PRECISION NOT NULL DEFAULT 1.0,
			total_fare              DOUBLE PRECISION NOT NULL DEFAULT 0,
			fare_region_id          TEXT,
			fare_rate_id            UUID,
			fare_currency           TEXT,
			grade_uplift_pct        NUMERIC(6,4),
			grade_ascent_m          DOUBLE PRECISION,
			actual_duration_s       INTEGER,
			actual_distance_m       DOUBLE PRECISION,
			payment_method_id       UUID,
			payment_method_type     TEXT          NOT NULL DEFAULT 'cash'
				CHECK (payment_method_type IN ('cash','card','wallet')),
			payment_status          TEXT          NOT NULL DEFAULT 'pending'
				CHECK (payment_status IN ('pending','paid','failed')),
			payment_paid_at         TIMESTAMPTZ,
			payment_failed_at       TIMESTAMPTZ,
			payment_failure_reason  TEXT          NOT NULL DEFAULT ''
				CHECK (payment_failure_reason IN ('', 'card_declined', 'expired_card', 'insufficient_funds', 'processing_error', 'payment_failed')),
			cash_payment_reported_at TIMESTAMPTZ,
			quoted_base_fare        DOUBLE PRECISION,
			quoted_distance_fare    DOUBLE PRECISION,
			quoted_time_fare        DOUBLE PRECISION,
			quoted_surge_multiplier DOUBLE PRECISION,
			quoted_total_fare       DOUBLE PRECISION,
			quoted_grade_uplift_pct NUMERIC(6,4),
			fare_minor_unit_exponent SMALLINT,
			fare_base_minor         BIGINT,
			fare_distance_minor     BIGINT,
			fare_time_minor         BIGINT,
			fare_subtotal_minor     BIGINT,
			fare_tax_minor          BIGINT,
			fare_tax_added_minor    BIGINT,
			fare_tax_included_minor BIGINT,
			fare_fee_minor          BIGINT,
			fare_discount_minor     BIGINT,
			fare_total_minor        BIGINT,
			fare_rules_snapshot     JSONB,
			fare_breakdown_lines    JSONB,
			fare_breakdown_updated_at TIMESTAMPTZ,
			cancelled_by            TEXT          NOT NULL DEFAULT '',
			cancellation_reason_code TEXT         NOT NULL DEFAULT '',
			cancellation_reason_label TEXT        NOT NULL DEFAULT '',
			cancellation_note       TEXT          NOT NULL DEFAULT '',
			cancellation_fee_cents  BIGINT        NOT NULL DEFAULT 0,
			cancellation_currency   TEXT          NOT NULL DEFAULT '',
			cancellation_fee_policy_id UUID,
			cancellation_fee_policy_snapshot JSONB,
			cancellation_fee_waiver_reason TEXT  NOT NULL DEFAULT '',
			cancellation_assessed_at TIMESTAMPTZ,
			requested_at            TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
			accepted_at             TIMESTAMPTZ,
			driver_arrived_at       TIMESTAMPTZ,
			started_at              TIMESTAMPTZ,
			completed_at            TIMESTAMPTZ,
			cancelled_at            TIMESTAMPTZ,
			created_at              TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
			updated_at              TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
			version                 BIGINT        NOT NULL DEFAULT 1,
			CONSTRAINT rides_pickup_snapped_pair_check CHECK ((pickup_snapped_lat IS NULL) = (pickup_snapped_lng IS NULL)),
			CONSTRAINT rides_pickup_snapped_lat_check CHECK (pickup_snapped_lat IS NULL OR (pickup_snapped_lat >= -90 AND pickup_snapped_lat <= 90)),
			CONSTRAINT rides_pickup_snapped_lng_check CHECK (pickup_snapped_lng IS NULL OR (pickup_snapped_lng >= -180 AND pickup_snapped_lng <= 180)),
			CONSTRAINT rides_dropoff_snapped_pair_check CHECK ((dropoff_snapped_lat IS NULL) = (dropoff_snapped_lng IS NULL)),
			CONSTRAINT rides_dropoff_snapped_lat_check CHECK (dropoff_snapped_lat IS NULL OR (dropoff_snapped_lat >= -90 AND dropoff_snapped_lat <= 90)),
			CONSTRAINT rides_dropoff_snapped_lng_check CHECK (dropoff_snapped_lng IS NULL OR (dropoff_snapped_lng >= -180 AND dropoff_snapped_lng <= 180))`

// createRidesTable creates a TEMP `rides` in one of the canonical shapes above.
func createRidesTable(tb testing.TB, db *sqlx.DB, schema ridesSchema) {
	tb.Helper()
	var ddl string
	switch schema {
	case ridesFull:
		ddl = "CREATE TEMP TABLE rides (" + ridesFullColumnsDDL + ")"
	case ridesFareQuote:
		ddl = `CREATE TEMP TABLE rides (
			id                      UUID PRIMARY KEY,
			base_fare               DOUBLE PRECISION NOT NULL DEFAULT 0,
			distance_fare           DOUBLE PRECISION NOT NULL DEFAULT 0,
			time_fare               DOUBLE PRECISION NOT NULL DEFAULT 0,
			surge_multiplier        DOUBLE PRECISION NOT NULL DEFAULT 1.0,
			total_fare              DOUBLE PRECISION NOT NULL DEFAULT 0,
			grade_uplift_pct        NUMERIC(6,4),
			quoted_base_fare        DOUBLE PRECISION,
			quoted_distance_fare    DOUBLE PRECISION,
			quoted_time_fare        DOUBLE PRECISION,
			quoted_surge_multiplier DOUBLE PRECISION,
			quoted_total_fare       DOUBLE PRECISION,
			quoted_grade_uplift_pct NUMERIC(6,4),
			updated_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
		)`
	case ridesActuals:
		ddl = `CREATE TEMP TABLE rides (
			id                UUID PRIMARY KEY,
			actual_duration_s INTEGER,
			actual_distance_m DOUBLE PRECISION,
			updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
		)`
	default:
		tb.Fatalf("createRidesTable: unknown ridesSchema %d", schema)
	}
	mustExec(tb, db, ddl)
}

// createRidesTableInSchema creates the canonical `rides` table as a regular
// table in the connection's current search_path schema. Scratch-schema suites
// use multiple connections, so they cannot shadow the real table with a TEMP
// table on a single session.
func createRidesTableInSchema(tb testing.TB, db *sqlx.DB) {
	tb.Helper()
	mustExec(tb, db, "CREATE TABLE rides ("+ridesFullColumnsDDL+")")
}

// createRideStopsTable creates the TEMP `ride_stops` with migrations 016/048/052
// real CHECK/UNIQUE constraints reproduced verbatim — the part a mock cannot
// prove. It carries no FK because the fixture rides rows may be inserted with a
// bare id in some suites; the repository never relies on the cascade.
func createRideStopsTable(tb testing.TB, db *sqlx.DB) {
	mustExec(tb, db, `CREATE TEMP TABLE ride_stops (
		id         UUID        PRIMARY KEY DEFAULT uuid_generate_v4(),
		ride_id    UUID        NOT NULL,
		sequence   INTEGER     NOT NULL CHECK (sequence >= 1),
		kind       TEXT        NOT NULL DEFAULT 'stop' CHECK (kind IN ('stop','destination')),
		lat        DOUBLE PRECISION NOT NULL,
		lng        DOUBLE PRECISION NOT NULL,
		snapped_lat DOUBLE PRECISION,
		snapped_lng DOUBLE PRECISION,
		address    TEXT        NOT NULL DEFAULT '',
		status     TEXT        NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','passed')),
		passed_at  TIMESTAMPTZ,
		created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
		updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
		UNIQUE (ride_id, sequence),
		CONSTRAINT ride_stops_status_passed_at_check CHECK ((status = 'passed') = (passed_at IS NOT NULL)),
		CONSTRAINT ride_stops_destination_pending_check CHECK (kind <> 'destination' OR (status = 'pending' AND passed_at IS NULL)),
		CONSTRAINT ride_stops_snapped_pair_check CHECK ((snapped_lat IS NULL) = (snapped_lng IS NULL)),
		CONSTRAINT ride_stops_snapped_lat_check CHECK (snapped_lat IS NULL OR (snapped_lat >= -90 AND snapped_lat <= 90)),
		CONSTRAINT ride_stops_snapped_lng_check CHECK (snapped_lng IS NULL OR (snapped_lng >= -180 AND snapped_lng <= 180))
	)`)
}

// createRideTrackPointsTable creates the TEMP `ride_track_points` (migration
// 021). It references the TEMP `rides` (created first by the caller) so the
// ON DELETE CASCADE the migration declares is exercised.
func createRideTrackPointsTable(tb testing.TB, db *sqlx.DB) {
	mustExec(tb, db, `CREATE TEMP TABLE ride_track_points (
		id          UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
		ride_id     UUID NOT NULL REFERENCES rides(id) ON DELETE CASCADE,
		lat         DOUBLE PRECISION NOT NULL,
		lng         DOUBLE PRECISION NOT NULL,
		recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
	)`)
}

// createRoutingRegionsTable creates the TEMP `routing_regions` (migration 013).
// level/name/bbox get defaults so the fare suites (which insert only
// region_id + the default flag) and the region/datasource suites (which insert
// the full registry row) share ONE declaration. parent_region and datasource
// stay NULL-able by design, so the COALESCE mapping is exercised.
func createRoutingRegionsTable(tb testing.TB, db *sqlx.DB) {
	mustExec(tb, db, `CREATE TEMP TABLE routing_regions (
		region_id      TEXT PRIMARY KEY,
		level          TEXT NOT NULL DEFAULT 'city',
		name           TEXT NOT NULL DEFAULT '',
		parent_region  TEXT,
		bbox_lon_min   DOUBLE PRECISION NOT NULL DEFAULT 0,
		bbox_lat_min   DOUBLE PRECISION NOT NULL DEFAULT 0,
		bbox_lon_max   DOUBLE PRECISION NOT NULL DEFAULT 0,
		bbox_lat_max   DOUBLE PRECISION NOT NULL DEFAULT 0,
		default_region BOOLEAN NOT NULL DEFAULT FALSE,
		datasource     TEXT
	)`)
}

// createFareRegionsTable creates the TEMP `fare_regions` (migration 019).
// Deliberately no FK to routing_regions: the fare suites insert region rows in
// an order that would violate it and no assertion relies on it.
func createFareRegionsTable(tb testing.TB, db *sqlx.DB) {
	mustExec(tb, db, `CREATE TEMP TABLE fare_regions (
		region_id  TEXT PRIMARY KEY,
		currency   TEXT NOT NULL DEFAULT 'USD',
		timezone   TEXT NOT NULL,
		created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
		updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
	)`)
}

// createFareRatesTable creates the TEMP `fare_rates` (migrations 019/020). Like
// createFareRegionsTable it omits the FK so both fare suites can share it.
func createFareRatesTable(tb testing.TB, db *sqlx.DB) {
	mustExec(tb, db, `CREATE TEMP TABLE fare_rates (
		id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
		region_id           TEXT NOT NULL,
		vehicle_type        TEXT NOT NULL,
		currency            TEXT NOT NULL,
		base_fare_cents     INTEGER NOT NULL,
		per_km_cents        INTEGER NOT NULL,
		per_min_cents       INTEGER NOT NULL,
		grade_uplift_factor NUMERIC(10,6) NOT NULL DEFAULT 0,
		grade_uplift_cap    NUMERIC(6,4)  NOT NULL DEFAULT 0,
		effective_from      TIMESTAMPTZ NOT NULL DEFAULT now(),
		effective_to        TIMESTAMPTZ,
		created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
	)`)
}

// createFareRatesActiveIndex recreates migration 019's partial unique index, so
// the "one active card per (region, vehicle_type)" rule is tested against a real
// constraint rather than only through the repository.
func createFareRatesActiveIndex(tb testing.TB, db *sqlx.DB) {
	mustExec(tb, db, `CREATE UNIQUE INDEX uq_fare_rates_active
		ON fare_rates(region_id, vehicle_type) WHERE effective_to IS NULL`)
}

// createFareDemandWindowsTable creates the TEMP `fare_demand_windows`
// (migration 019).
func createFareDemandWindowsTable(tb testing.TB, db *sqlx.DB) {
	mustExec(tb, db, `CREATE TEMP TABLE fare_demand_windows (
		id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
		region_id    TEXT NOT NULL,
		name         TEXT NOT NULL,
		day_mask     SMALLINT NOT NULL DEFAULT 127,
		start_minute INTEGER NOT NULL,
		end_minute   INTEGER NOT NULL,
		multiplier   NUMERIC(4,2) NOT NULL DEFAULT 1.0,
		created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
	)`)
}

// createDriverEarningsTable creates the TEMP `driver_earnings` mirroring
// migration 024 — every CHECK, both partial unique indexes and the default
// currency verbatim, because the double-credit guard and the
// withdrawal-key dedup are exactly the constraints a repository test must run
// against a REAL constraint rather than only through Go. Deliberately no FK
// to drivers/rides: the ledger fixture inserts bare driver UUIDs (the rides
// suites follow the same rule), and no assertion relies on the cascade.
func createDriverEarningsTable(tb testing.TB, db *sqlx.DB) {
	mustExec(tb, db, `CREATE TEMP TABLE driver_earnings (
		id              UUID        PRIMARY KEY DEFAULT uuid_generate_v4(),
		driver_id       UUID        NOT NULL,
		ride_id         UUID,
		kind            TEXT        NOT NULL CHECK (kind IN ('ride_earning','tip','adjustment','withdrawal')),
		amount_cents    BIGINT      NOT NULL CHECK (amount_cents <> 0),
		status          TEXT        NOT NULL DEFAULT 'available'
		                    CHECK (status IN ('available','pending','paid','failed','reversed')
		                        OR (status = 'confirmed' AND kind = 'ride_earning' AND settlement_type = 'cash')),
		settlement_type TEXT        NOT NULL DEFAULT 'platform'
		                    CHECK (settlement_type IN ('platform','cash')),
		currency        TEXT        NOT NULL DEFAULT 'USD',
		idempotency_key TEXT        NOT NULL DEFAULT '',
		created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
		updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
	)`)
	mustExec(tb, db, `CREATE INDEX idx_driver_earnings_driver
		ON driver_earnings(driver_id, status, created_at)`)
	mustExec(tb, db, `CREATE UNIQUE INDEX idx_driver_earnings_ride_earning
		ON driver_earnings(ride_id) WHERE kind = 'ride_earning'`)
	mustExec(tb, db, `CREATE UNIQUE INDEX idx_driver_earnings_withdrawal_key
		ON driver_earnings(driver_id, idempotency_key)
		WHERE kind = 'withdrawal' AND idempotency_key <> ''`)
}

// createRiderFavoritesTable creates the TEMP `rider_favorites` mirroring
// migration 033 — every CHECK and the partial unique
// (rider_id, provider, place_id) index verbatim, because duplicate-save
// conflict mapping and rider scoping are exactly what the repository SQL must
// be tested against. Deliberately no FK to riders: the fixture inserts bare
// rider UUIDs and no assertion relies on the cascade.
func createRiderFavoritesTable(tb testing.TB, db *sqlx.DB) {
	mustExec(tb, db, `CREATE TEMP TABLE rider_favorites (
		id         UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
		rider_id   UUID        NOT NULL,
		name       TEXT        NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
		address    TEXT        NOT NULL DEFAULT '' CHECK (char_length(address) <= 500),
		lat        DOUBLE PRECISION NOT NULL CHECK (lat >= -90 AND lat <= 90),
		lng        DOUBLE PRECISION NOT NULL CHECK (lng >= -180 AND lng <= 180),
		provider   TEXT        NOT NULL DEFAULT '' CHECK (char_length(provider) <= 64),
		place_id   TEXT        CHECK (place_id IS NULL OR char_length(place_id) BETWEEN 1 AND 255),
		created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
		updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
	)`)
	mustExec(tb, db, `CREATE INDEX idx_rider_favorites_rider_created
		ON rider_favorites(rider_id, created_at DESC, id DESC)`)
	mustExec(tb, db, `CREATE UNIQUE INDEX uq_rider_favorites_rider_place
		ON rider_favorites(rider_id, provider, place_id)
		WHERE place_id IS NOT NULL`)
}

// createPlacesTable creates the TEMP `places` mirroring migration 010. The
// generated search_tsv column is kept so the fixture matches the real table
// shape, even though the place-details lookup only projects ST_X/ST_Y.
func createPlacesTable(tb testing.TB, db *sqlx.DB) {
	mustExec(tb, db, `CREATE TEMP TABLE places (
		id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
		osm_type   TEXT NOT NULL,
		osm_id     BIGINT NOT NULL,
		name       TEXT NOT NULL,
		category   TEXT NOT NULL DEFAULT 'poi',
		address    TEXT,
		location   GEOGRAPHY(Point, 4326) NOT NULL,
		search_tsv TSVECTOR GENERATED ALWAYS AS (
			to_tsvector('simple', coalesce(name,'') || ' ' || coalesce(address,''))
		) STORED,
		created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
		UNIQUE (osm_type, osm_id)
	)`)
}
