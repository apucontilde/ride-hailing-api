//go:build integration

package repository

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"sync"
	"testing"
	"time"

	"github.com/jmoiron/sqlx"
	"github.com/lib/pq"

	"ride-hailing-api/internal/config"
	"ride-hailing-api/internal/model"
)

const (
	promoITRiderA = "11111111-1111-1111-1111-111111111111"
	promoITRiderB = "22222222-2222-2222-2222-222222222222"
)

func createPromotionUsersRidesOutboxTemp(t *testing.T, db *sqlx.DB) {
	t.Helper()
	mustExec(t, db, `CREATE TEMP TABLE users (id UUID PRIMARY KEY)`)
	mustExec(t, db, `CREATE TEMP TABLE rides (
		id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
		rider_id       UUID NOT NULL,
		status         TEXT NOT NULL DEFAULT 'pending',
		vehicle_type   TEXT NOT NULL DEFAULT 'sedan',
		fare_region_id TEXT,
		fare_currency  TEXT,
		base_fare      DOUBLE PRECISION NOT NULL DEFAULT 0,
		distance_fare  DOUBLE PRECISION NOT NULL DEFAULT 0,
		time_fare      DOUBLE PRECISION NOT NULL DEFAULT 0,
		surge_multiplier DOUBLE PRECISION NOT NULL DEFAULT 1,
		total_fare     DOUBLE PRECISION NOT NULL DEFAULT 0,
		fare_minor_unit_exponent SMALLINT,
		fare_base_minor BIGINT,
		fare_distance_minor BIGINT,
		fare_time_minor BIGINT,
		fare_subtotal_minor BIGINT,
		fare_tax_minor BIGINT,
		fare_tax_added_minor BIGINT,
		fare_tax_included_minor BIGINT,
		fare_fee_minor BIGINT,
		fare_discount_minor BIGINT,
		fare_total_minor BIGINT,
		fare_rules_snapshot JSONB,
		fare_breakdown_lines JSONB,
		fare_breakdown_updated_at TIMESTAMPTZ,
		created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
		updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
	)`)
	mustExec(t, db, `CREATE TEMP TABLE outbox_events (
		id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
		aggregate_type TEXT NOT NULL,
		aggregate_id   TEXT NOT NULL,
		event_type     TEXT NOT NULL,
		payload        JSONB NOT NULL DEFAULT '{}'::jsonb,
		dedup_key      TEXT,
		status         TEXT NOT NULL DEFAULT 'pending',
		created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
		available_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
		attempts       INTEGER NOT NULL DEFAULT 0,
		max_attempts   INTEGER NOT NULL DEFAULT 5,
		last_error     TEXT NOT NULL DEFAULT ''
	)`)
	mustExec(t, db, `CREATE UNIQUE INDEX uq_outbox_events_dedup_key
		ON outbox_events(dedup_key) WHERE dedup_key IS NOT NULL`)
}

func createPromotionsFullTemp(t *testing.T, db *sqlx.DB) {
	t.Helper()
	mustExec(t, db, `CREATE TEMP TABLE promotions (
		id                     UUID PRIMARY KEY DEFAULT gen_random_uuid(),
		code                   TEXT UNIQUE NOT NULL,
		slug                   TEXT NOT NULL DEFAULT '',
		name                   TEXT NOT NULL DEFAULT '',
		description            TEXT NOT NULL DEFAULT '',
		region_id              TEXT NOT NULL DEFAULT '',
		currency               TEXT NOT NULL DEFAULT 'USD',
		discount_type          TEXT NOT NULL CHECK (discount_type IN ('fixed_cents','percentage_bps')),
		discount_cents         BIGINT NOT NULL DEFAULT 0 CHECK (discount_cents >= 0),
		discount_bps           INTEGER NOT NULL DEFAULT 0 CHECK (discount_bps >= 0 AND discount_bps <= 10000),
		max_discount_cents     BIGINT NOT NULL DEFAULT 0 CHECK (max_discount_cents >= 0),
		min_fare_cents         BIGINT NOT NULL DEFAULT 0 CHECK (min_fare_cents >= 0),
		eligible_vehicle_types TEXT[] NOT NULL DEFAULT '{}',
		new_riders_only        BOOLEAN NOT NULL DEFAULT FALSE,
		effective_from         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
		effective_to           TIMESTAMPTZ,
		is_active              BOOLEAN NOT NULL DEFAULT TRUE,
		archived_at            TIMESTAMPTZ,
		max_redemptions        INTEGER NOT NULL DEFAULT 0 CHECK (max_redemptions >= 0),
		per_rider_limit        INTEGER NOT NULL DEFAULT 1 CHECK (per_rider_limit >= 0),
		current_uses           INTEGER NOT NULL DEFAULT 0,
		created_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
		updated_at             TIMESTAMPTZ NOT NULL DEFAULT NOW()
	)`)
	mustExec(t, db, `CREATE UNIQUE INDEX uq_promotions_code_upper ON promotions(upper(code))`)
	mustExec(t, db, `CREATE UNIQUE INDEX uq_promotions_slug ON promotions(slug) WHERE slug <> ''`)
	mustExec(t, db, `CREATE INDEX idx_promotions_region_active
		ON promotions(region_id, is_active, effective_from, effective_to)`)
	mustExec(t, db, `CREATE TEMP TABLE promotion_redemptions (
		id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
		promotion_id    UUID NOT NULL REFERENCES promotions(id) ON DELETE CASCADE,
		rider_id        UUID NOT NULL,
		ride_id         UUID,
		idempotency_key TEXT NOT NULL DEFAULT '',
		discount_cents  BIGINT NOT NULL DEFAULT 0 CHECK (discount_cents >= 0),
		fare_cents      BIGINT NOT NULL DEFAULT 0 CHECK (fare_cents >= 0),
		currency        TEXT NOT NULL DEFAULT 'USD' CHECK (length(btrim(currency)) > 0),
		status          TEXT NOT NULL DEFAULT 'redeemed' CHECK (status IN ('redeemed','cancelled')),
		created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
		updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
	)`)
	mustExec(t, db, `CREATE UNIQUE INDEX uq_promotion_redemptions_ride
		ON promotion_redemptions(ride_id) WHERE ride_id IS NOT NULL`)
	mustExec(t, db, `CREATE UNIQUE INDEX uq_promotion_redemptions_idempotency
		ON promotion_redemptions(rider_id, idempotency_key) WHERE idempotency_key <> ''`)
	mustExec(t, db, `CREATE INDEX idx_promotion_redemptions_promo_status
		ON promotion_redemptions(promotion_id, status)`)
	mustExec(t, db, `CREATE INDEX idx_promotion_redemptions_rider_promo
		ON promotion_redemptions(rider_id, promotion_id, status)`)
	mustExec(t, db, `CREATE INDEX idx_promotion_redemptions_created
		ON promotion_redemptions(created_at DESC, id DESC)`)
}

func TestPromotionMigration042CreatesLedgerAndIndexes(t *testing.T) {
	admin := connectPG(t)
	schema := fmt.Sprintf("promotions_migration_it_%d", time.Now().UnixNano())
	mustExec(t, admin, "CREATE SCHEMA "+schema)
	t.Cleanup(func() {
		_, _ = admin.Exec("DROP SCHEMA IF EXISTS " + schema + " CASCADE")
	})
	dsn := config.Load().DatabaseURL() + "&search_path=" + schema + ",public"
	pool := connectDSN(t, dsn)
	pool.SetMaxOpenConns(2)

	mustExec(t, pool, `CREATE TABLE users (id UUID PRIMARY KEY)`)
	mustExec(t, pool, `CREATE TABLE rides (id UUID PRIMARY KEY)`)
	mustExec(t, pool, `CREATE TABLE promotions (
		id                     UUID PRIMARY KEY DEFAULT gen_random_uuid(),
		code                   TEXT UNIQUE NOT NULL,
		slug                   TEXT NOT NULL DEFAULT '',
		name                   TEXT NOT NULL DEFAULT '',
		description            TEXT NOT NULL DEFAULT '',
		region_id              TEXT NOT NULL DEFAULT '',
		currency               TEXT NOT NULL DEFAULT 'USD',
		discount_type          TEXT NOT NULL CHECK (discount_type IN ('fixed_cents','percentage_bps')),
		discount_cents         BIGINT NOT NULL DEFAULT 0 CHECK (discount_cents >= 0),
		discount_bps           INTEGER NOT NULL DEFAULT 0 CHECK (discount_bps >= 0 AND discount_bps <= 10000),
		max_discount_cents     BIGINT NOT NULL DEFAULT 0 CHECK (max_discount_cents >= 0),
		min_fare_cents         BIGINT NOT NULL DEFAULT 0 CHECK (min_fare_cents >= 0),
		eligible_vehicle_types TEXT[] NOT NULL DEFAULT '{}',
		new_riders_only        BOOLEAN NOT NULL DEFAULT FALSE,
		effective_from         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
		effective_to           TIMESTAMPTZ,
		max_redemptions        INTEGER NOT NULL DEFAULT 0 CHECK (max_redemptions >= 0),
		per_rider_limit        INTEGER NOT NULL DEFAULT 1 CHECK (per_rider_limit >= 0),
		current_uses           INTEGER NOT NULL DEFAULT 0,
		archived_at            TIMESTAMPTZ,
		is_active              BOOLEAN NOT NULL DEFAULT TRUE,
		created_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
		updated_at             TIMESTAMPTZ NOT NULL DEFAULT NOW()
	)`)
	mustExec(t, pool, `INSERT INTO promotions
		(id, code, slug, name, region_id, currency, discount_type, discount_bps, effective_from, is_active)
		VALUES ('10000000-0000-0000-0000-000000000001', 'WELCOME10', 'welcome10', 'Welcome 10',
		        'cr-sj', 'USD', 'percentage_bps', 1000, NOW() - INTERVAL '1 hour', TRUE)`)

	raw, err := os.ReadFile("../database/migrations/042_rider_promotions.up.sql")
	if err != nil {
		t.Fatalf("read 042 migration: %v", err)
	}
	mustExec(t, pool, string(raw))

	repo := NewPromotionRepo(pool)
	got, err := repo.FindPromotionByCode(context.Background(), "welcome10")
	if err != nil {
		t.Fatalf("find promotion: %v", err)
	}
	if got.DiscountType != model.PromotionDiscountPercentageBps || got.DiscountBps != 1000 {
		t.Fatalf("promotion discount = type %q bps %d, want percentage_bps/1000", got.DiscountType, got.DiscountBps)
	}

	var indexCount int
	if err := pool.Get(&indexCount, `SELECT COUNT(*) FROM pg_indexes
		WHERE schemaname = current_schema() AND tablename IN ('promotions', 'promotion_redemptions')
		  AND indexname IN ('uq_promotion_redemptions_ride', 'uq_promotion_redemptions_idempotency')`); err != nil {
		t.Fatalf("check indexes: %v", err)
	}
	if indexCount != 2 {
		t.Fatalf("redemption unique indexes = %d, want 2", indexCount)
	}
}
func TestPromotionRepoIntegration(t *testing.T) {
	db := connectPG(t)
	db.SetMaxOpenConns(1)
	t.Cleanup(func() {
		_, _ = db.Exec("DROP TABLE IF EXISTS promotion_redemptions")
		_, _ = db.Exec("DROP TABLE IF EXISTS promotions")
		_, _ = db.Exec("DROP TABLE IF EXISTS outbox_events")
		_, _ = db.Exec("DROP TABLE IF EXISTS rides")
		_, _ = db.Exec("DROP TABLE IF EXISTS users")
	})
	createPromotionUsersRidesOutboxTemp(t, db)
	createPromotionsFullTemp(t, db)

	ctx := context.Background()
	repo := NewPromotionRepo(db)
	now := time.Now().UTC()

	mustExec(t, db, `INSERT INTO users (id) VALUES ($1), ($2)`, promoITRiderA, promoITRiderB)

	ride := func(riderID, regionID, currency, vehicle, status string, fare float64) string {
		t.Helper()
		var id string
		totalMinor := int64(0)
		if fare > 0 {
			v, cerr := model.MajorToMinor(fare, currency)
			if cerr != nil {
				t.Fatalf("convert fare %s %v: %v", currency, fare, cerr)
			}
			totalMinor = v
		}
		exp, eerr := model.CurrencyMinorUnitExponent(currency)
		if eerr != nil {
			t.Fatalf("exponent %s: %v", currency, eerr)
		}
		if err := db.Get(&id, `INSERT INTO rides
			(rider_id, status, vehicle_type, fare_region_id, fare_currency,
			 base_fare, distance_fare, time_fare, surge_multiplier, total_fare,
			 fare_minor_unit_exponent, fare_base_minor, fare_distance_minor, fare_time_minor,
			 fare_subtotal_minor, fare_tax_minor, fare_tax_added_minor, fare_tax_included_minor,
			 fare_fee_minor, fare_discount_minor, fare_total_minor,
			 fare_rules_snapshot, fare_breakdown_lines)
			VALUES ($1, $2, $3, $4, $5, $6, 0, 0, 1, $6,
			 $7, $8, 0, 0, $8, 0, 0, 0, 0, 0, $8, '[]'::jsonb, '[]'::jsonb) RETURNING id`,
			riderID, status, vehicle, regionID, currency, fare, exp, totalMinor); err != nil {
			t.Fatalf("insert ride: %v", err)
		}
		return id
	}

	promotion := func(code, region, currency, discountType string, cents int64, bps int) *model.Promotion {
		t.Helper()
		to := now.Add(24 * time.Hour)
		p := &model.Promotion{
			Code:                 code,
			Name:                 code,
			Description:          code,
			RegionID:             region,
			Currency:             currency,
			DiscountType:         discountType,
			DiscountCents:        cents,
			DiscountBps:          bps,
			MaxDiscountCents:     0,
			MinFareCents:         0,
			EligibleVehicleTypes: pq.StringArray{},
			EffectiveFrom:        now.Add(-time.Hour),
			EffectiveTo:          &to,
			Active:               true,
			MaxRedemptions:       100,
			PerRiderLimit:        1,
		}
		if err := repo.CreatePromotion(ctx, p); err != nil {
			t.Fatalf("create promotion %s: %v", code, err)
		}
		return p
	}

	fixed := promotion("WELCOME5", "cr-sj", "USD", model.PromotionDiscountFixedCents, 500, 0)

	// Case-insensitive lookup by code.
	found, err := repo.FindPromotionByCode(ctx, "welcome5")
	if err != nil || found.ID != fixed.ID {
		t.Fatalf("FindPromotionByCode = %+v, %v; want id %s", found, err, fixed.ID)
	}

	ride1 := ride(promoITRiderA, "cr-sj", "USD", "sedan", "pending", 12.5)
	ride2 := ride(promoITRiderA, "cr-sj", "USD", "sedan", "pending", 20.0)
	rideB := ride(promoITRiderB, "cr-sj", "USD", "sedan", "pending", 15.0)

	// Eligibility errors: region, currency, expired, closed ride.
	wrongRegionRide := ride(promoITRiderA, "cr-lc", "USD", "sedan", "pending", 12.5)
	if _, err := repo.RedeemPromotion(ctx, RedeemPromotionRequest{
		Code: "WELCOME5", RiderID: promoITRiderA, RideID: wrongRegionRide, Now: now,
	}); !errors.Is(err, model.ErrPromotionRegionMismatch) {
		t.Fatalf("region mismatch error = %v, want ErrPromotionRegionMismatch", err)
	}
	wrongCurrencyRide := ride(promoITRiderA, "cr-sj", "CRC", "sedan", "pending", 12.5)
	if _, err := repo.RedeemPromotion(ctx, RedeemPromotionRequest{
		Code: "WELCOME5", RiderID: promoITRiderA, RideID: wrongCurrencyRide, Now: now,
	}); !errors.Is(err, model.ErrPromotionCurrencyMismatch) {
		t.Fatalf("currency mismatch error = %v, want ErrPromotionCurrencyMismatch", err)
	}
	closedRide := ride(promoITRiderA, "cr-sj", "USD", "sedan", "completed", 12.5)
	if _, err := repo.RedeemPromotion(ctx, RedeemPromotionRequest{
		Code: "WELCOME5", RiderID: promoITRiderA, RideID: closedRide, Now: now,
	}); !errors.Is(err, model.ErrPromotionRideClosed) {
		t.Fatalf("closed ride error = %v, want ErrPromotionRideClosed", err)
	}
	foreignRide := ride(promoITRiderB, "cr-sj", "USD", "sedan", "pending", 12.5)
	if _, err := repo.RedeemPromotion(ctx, RedeemPromotionRequest{
		Code: "WELCOME5", RiderID: promoITRiderA, RideID: foreignRide, Now: now,
	}); !errors.Is(err, model.ErrPromotionRideNotFound) {
		t.Fatalf("foreign ride error = %v, want ErrPromotionRideNotFound", err)
	}
	expired := promotion("EXPIRED5", "cr-sj", "USD", model.PromotionDiscountFixedCents, 500, 0)
	past := now.Add(-time.Minute)
	mustExec(t, db, `UPDATE promotions SET effective_from = $2, effective_to = $3 WHERE id = $1`,
		expired.ID, now.Add(-2*time.Hour), past)
	if _, err := repo.RedeemPromotion(ctx, RedeemPromotionRequest{
		Code: "EXPIRED5", RiderID: promoITRiderA, RideID: ride1, Now: now,
	}); !errors.Is(err, model.ErrPromotionExpired) {
		t.Fatalf("expired error = %v, want ErrPromotionExpired", err)
	}

	// Successful redemption: integer-cent discount, idempotent replay, unique
	// ride and outbox event in the same transaction.
	first, err := repo.RedeemPromotion(ctx, RedeemPromotionRequest{
		Code: "WELCOME5", RiderID: promoITRiderA, RideID: ride1, IdempotencyKey: "it-key-1", Now: now,
	})
	if err != nil {
		t.Fatalf("redeem ride1: %v", err)
	}
	if first.DiscountCents != 500 || first.BaseFareCents != 1250 || first.Replayed {
		t.Fatalf("first redemption = %+v, want 500/1250 new", first)
	}
	if first.Redemption.RideID == nil || *first.Redemption.RideID != ride1 || first.Redemption.Status != "redeemed" {
		t.Fatalf("stored redemption = %+v", first.Redemption)
	}
	var outboxCount int
	if err := db.Get(&outboxCount, `SELECT COUNT(*) FROM outbox_events WHERE event_type = 'promotion.redeemed'`); err != nil {
		t.Fatalf("count outbox: %v", err)
	}
	if outboxCount != 1 {
		t.Fatalf("outbox events = %d, want 1", outboxCount)
	}
	replay, err := repo.RedeemPromotion(ctx, RedeemPromotionRequest{
		Code: "WELCOME5", RiderID: promoITRiderA, RideID: ride1, IdempotencyKey: "it-key-1", Now: now,
	})
	if err != nil {
		t.Fatalf("replay redemption: %v", err)
	}
	if !replay.Replayed || replay.Redemption.ID != first.Redemption.ID {
		t.Fatalf("replay = %+v, want original id %s", replay, first.Redemption.ID)
	}
	var redemptionCount int
	if err := db.Get(&redemptionCount, `SELECT COUNT(*) FROM promotion_redemptions`); err != nil {
		t.Fatalf("count redemptions: %v", err)
	}
	if redemptionCount != 1 {
		t.Fatalf("redemption rows = %d after replay, want 1", redemptionCount)
	}

	// Another promotion on the same ride conflicts (no stacking), and the
	// per-rider limit blocks a second ride for rider A.
	promotion("OTHER5", "cr-sj", "USD", model.PromotionDiscountFixedCents, 300, 0)
	if _, err := repo.RedeemPromotion(ctx, RedeemPromotionRequest{
		Code: "OTHER5", RiderID: promoITRiderA, RideID: ride1, Now: now,
	}); !errors.Is(err, model.ErrPromotionAlreadyApplied) {
		t.Fatalf("stacking error = %v, want ErrPromotionAlreadyApplied", err)
	}
	if _, err := repo.RedeemPromotion(ctx, RedeemPromotionRequest{
		Code: "WELCOME5", RiderID: promoITRiderA, RideID: ride2, Now: now,
	}); !errors.Is(err, model.ErrPromotionRiderLimit) {
		t.Fatalf("per-rider limit error = %v, want ErrPromotionRiderLimit", err)
	}
	if _, err := repo.RedeemPromotion(ctx, RedeemPromotionRequest{
		Code: "OTHER5", RiderID: promoITRiderA, RideID: ride2, Now: now,
	}); err != nil {
		t.Fatalf("redeem other promo on ride2: %v", err)
	}

	// Global max redemptions: limit 1 promotion exhausted for rider B.
	limited := promotion("ONCE5", "cr-sj", "USD", model.PromotionDiscountFixedCents, 200, 0)
	mustExec(t, db, `UPDATE promotions SET max_redemptions = 1, per_rider_limit = 0 WHERE id = $1`, limited.ID)
	if _, err := repo.RedeemPromotion(ctx, RedeemPromotionRequest{
		Code: "ONCE5", RiderID: promoITRiderB, RideID: rideB, Now: now,
	}); err != nil {
		t.Fatalf("first ONCE5 redemption: %v", err)
	}
	rideB2 := ride(promoITRiderB, "cr-sj", "USD", "sedan", "pending", 15.0)
	if _, err := repo.RedeemPromotion(ctx, RedeemPromotionRequest{
		Code: "ONCE5", RiderID: promoITRiderB, RideID: rideB2, Now: now,
	}); !errors.Is(err, model.ErrPromotionExhausted) {
		t.Fatalf("max redemptions error = %v, want ErrPromotionExhausted", err)
	}

	// New-riders-only rejects a rider with a completed ride.
	newRider := promotion("NEW5", "cr-sj", "USD", model.PromotionDiscountFixedCents, 100, 0)
	mustExec(t, db, `UPDATE promotions SET new_riders_only = TRUE, per_rider_limit = 0 WHERE id = $1`, newRider.ID)
	newRide := ride(promoITRiderA, "cr-sj", "USD", "sedan", "pending", 12.5)
	if _, err := repo.RedeemPromotion(ctx, RedeemPromotionRequest{
		Code: "NEW5", RiderID: promoITRiderA, RideID: newRide, Now: now,
	}); !errors.Is(err, model.ErrPromotionNewRidersOnly) {
		t.Fatalf("new riders only error = %v, want ErrPromotionNewRidersOnly", err)
	}

	// List availability: effective/active/region/vehicle/per-rider/limit filters.
	promotion("LIMITEDLIST", "cr-sj", "USD", model.PromotionDiscountFixedCents, 100, 0)
	mustExec(t, db, `UPDATE promotions SET eligible_vehicle_types = ARRAY['suv'] WHERE code = 'LIMITEDLIST'`)
	mustExec(t, db, `UPDATE promotions SET region_id = 'cr-lc' WHERE code = 'NEW5'`)

	list, err := repo.ListAvailablePromotions(ctx, PromotionListFilter{
		RiderID: promoITRiderA, RegionID: "cr-sj", VehicleType: "suv", NewRiderEligible: false,
		Limit: 50, Now: now,
	})
	if err != nil {
		t.Fatalf("ListAvailablePromotions: %v", err)
	}
	seen := map[string]bool{}
	for _, p := range list {
		seen[p.Code] = true
		if p.RegionID != "cr-sj" {
			t.Fatalf("cross-region promotion leaked: %+v", p)
		}
	}
	if !seen["LIMITEDLIST"] {
		t.Fatalf("suv list missing LIMITEDLIST: %+v", list)
	}
	if seen["EXPIRED5"] || seen["NEW5"] || seen["WELCOME5"] {
		t.Fatalf("unavailable promotion leaked into list: %+v", seen)
	}

	// Keyset cursor pagination: created_at DESC, id DESC, limit+1 sentinel.
	pageA := promotion("PAGE-A", "cr-pag", "USD", model.PromotionDiscountFixedCents, 100, 0)
	pageB := promotion("PAGE-B", "cr-pag", "USD", model.PromotionDiscountFixedCents, 100, 0)
	mustExec(t, db, `UPDATE promotions SET created_at = $2 WHERE id = $1`,
		pageA.ID, time.Date(2026, 12, 20, 10, 0, 0, 0, time.UTC))
	mustExec(t, db, `UPDATE promotions SET created_at = $2 WHERE id = $1`,
		pageB.ID, time.Date(2026, 12, 21, 10, 0, 0, 0, time.UTC))
	firstPage, err := repo.ListAvailablePromotions(ctx, PromotionListFilter{
		RiderID: promoITRiderA, RegionID: "cr-pag", NewRiderEligible: true, Limit: 1, Now: now,
	})
	if err != nil {
		t.Fatalf("paginated list page 1: %v", err)
	}
	if len(firstPage) != 2 || firstPage[0].ID != pageB.ID || firstPage[1].ID != pageA.ID {
		t.Fatalf("paginated list page 1 = %+v, want pageB then pageA (limit+1)", firstPage)
	}
	secondPage, err := repo.ListAvailablePromotions(ctx, PromotionListFilter{
		RiderID: promoITRiderA, RegionID: "cr-pag", NewRiderEligible: true, Limit: 1, Now: now,
		CursorCreatedAt: &firstPage[0].CreatedAt, CursorID: firstPage[0].ID,
	})
	if err != nil {
		t.Fatalf("paginated list page 2: %v", err)
	}
	if len(secondPage) != 1 || secondPage[0].ID != pageA.ID {
		t.Fatalf("paginated list page 2 = %+v, want only pageA", secondPage)
	}

	// Archive fails closed.
	archived, err := repo.ArchivePromotion(ctx, limited.ID, now)
	if err != nil {
		t.Fatalf("archive promotion: %v", err)
	}
	if archived.Active || archived.ArchivedAt == nil {
		t.Fatalf("archived promotion = %+v", archived)
	}
	rideB3 := ride(promoITRiderB, "cr-sj", "USD", "sedan", "pending", 15.0)
	if _, err := repo.RedeemPromotion(ctx, RedeemPromotionRequest{
		Code: "ONCE5", RiderID: promoITRiderB, RideID: rideB3, Now: now,
	}); !errors.Is(err, model.ErrPromotionInactive) {
		t.Fatalf("archived redemption error = %v, want ErrPromotionInactive", err)
	}
}

// setupPromotionSchema builds a per-test non-TEMP schema usable from every
// pooled connection so the concurrency test exercises real row locks.
func setupPromotionSchema(t *testing.T) *sqlx.DB {
	t.Helper()
	admin := connectPG(t)
	schema := fmt.Sprintf("promotions_it_%d", time.Now().UnixNano())
	mustExec(t, admin, "CREATE SCHEMA "+schema)
	t.Cleanup(func() {
		_, _ = admin.Exec("DROP SCHEMA IF EXISTS " + schema + " CASCADE")
	})
	dsn := config.Load().DatabaseURL() + "&search_path=" + schema + ",public"
	pool := connectDSN(t, dsn)
	pool.SetMaxOpenConns(12)

	mustExec(t, pool, `CREATE TABLE promotions (
		id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
		code                TEXT UNIQUE NOT NULL,
		slug                TEXT NOT NULL DEFAULT '',
		name                TEXT NOT NULL DEFAULT '',
		description         TEXT NOT NULL DEFAULT '',
		region_id           TEXT NOT NULL DEFAULT '',
		currency            TEXT NOT NULL DEFAULT 'USD',
		discount_type       TEXT NOT NULL CHECK (discount_type IN ('fixed_cents','percentage_bps')),
		discount_cents      BIGINT NOT NULL DEFAULT 0 CHECK (discount_cents >= 0),
		discount_bps        INTEGER NOT NULL DEFAULT 0 CHECK (discount_bps >= 0 AND discount_bps <= 10000),
		max_discount_cents  BIGINT NOT NULL DEFAULT 0 CHECK (max_discount_cents >= 0),
		min_fare_cents      BIGINT NOT NULL DEFAULT 0 CHECK (min_fare_cents >= 0),
		eligible_vehicle_types TEXT[] NOT NULL DEFAULT '{}',
		new_riders_only     BOOLEAN NOT NULL DEFAULT FALSE,
		effective_from      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
		effective_to        TIMESTAMPTZ,
		is_active           BOOLEAN NOT NULL DEFAULT TRUE,
		archived_at         TIMESTAMPTZ,
		max_redemptions     INTEGER NOT NULL DEFAULT 0 CHECK (max_redemptions >= 0),
		per_rider_limit     INTEGER NOT NULL DEFAULT 1 CHECK (per_rider_limit >= 0),
		current_uses        INTEGER NOT NULL DEFAULT 0,
		created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
		updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
	)`)
	mustExec(t, pool, `CREATE TABLE promotion_redemptions (
		id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
		promotion_id    UUID NOT NULL REFERENCES promotions(id) ON DELETE CASCADE,
		rider_id        UUID NOT NULL,
		ride_id         UUID,
		idempotency_key TEXT NOT NULL DEFAULT '',
		discount_cents  BIGINT NOT NULL DEFAULT 0 CHECK (discount_cents >= 0),
		fare_cents      BIGINT NOT NULL DEFAULT 0 CHECK (fare_cents >= 0),
		currency        TEXT NOT NULL DEFAULT 'USD',
		status          TEXT NOT NULL DEFAULT 'redeemed' CHECK (status IN ('redeemed','cancelled')),
		created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
		updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
	)`)
	mustExec(t, pool, `CREATE UNIQUE INDEX uq_promotion_redemptions_ride
		ON promotion_redemptions(ride_id) WHERE ride_id IS NOT NULL`)
	mustExec(t, pool, `CREATE UNIQUE INDEX uq_promotion_redemptions_idempotency
		ON promotion_redemptions(rider_id, idempotency_key) WHERE idempotency_key <> ''`)
	mustExec(t, pool, `CREATE TABLE rides (
		id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
		rider_id       UUID NOT NULL,
		status         TEXT NOT NULL DEFAULT 'pending',
		vehicle_type   TEXT NOT NULL DEFAULT 'sedan',
		fare_region_id TEXT,
		fare_currency  TEXT,
		base_fare      DOUBLE PRECISION NOT NULL DEFAULT 0,
		distance_fare  DOUBLE PRECISION NOT NULL DEFAULT 0,
		time_fare      DOUBLE PRECISION NOT NULL DEFAULT 0,
		surge_multiplier DOUBLE PRECISION NOT NULL DEFAULT 1,
		total_fare     DOUBLE PRECISION NOT NULL DEFAULT 0,
		fare_minor_unit_exponent SMALLINT,
		fare_base_minor BIGINT,
		fare_distance_minor BIGINT,
		fare_time_minor BIGINT,
		fare_subtotal_minor BIGINT,
		fare_tax_minor BIGINT,
		fare_tax_added_minor BIGINT,
		fare_tax_included_minor BIGINT,
		fare_fee_minor BIGINT,
		fare_discount_minor BIGINT,
		fare_total_minor BIGINT,
		fare_rules_snapshot JSONB,
		fare_breakdown_lines JSONB,
		fare_breakdown_updated_at TIMESTAMPTZ,
		created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
		updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
	)`)
	mustExec(t, pool, `CREATE TABLE outbox_events (
		id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
		aggregate_type TEXT NOT NULL,
		aggregate_id   TEXT NOT NULL,
		event_type     TEXT NOT NULL,
		payload        JSONB NOT NULL DEFAULT '{}'::jsonb,
		dedup_key      TEXT,
		status         TEXT NOT NULL DEFAULT 'pending',
		available_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
		attempts       INTEGER NOT NULL DEFAULT 0,
		max_attempts   INTEGER NOT NULL DEFAULT 5,
		last_error     TEXT NOT NULL DEFAULT ''
	)`)
	mustExec(t, pool, `CREATE UNIQUE INDEX uq_outbox_events_dedup_key
		ON outbox_events(dedup_key) WHERE dedup_key IS NOT NULL`)
	return pool
}

func TestPromotionRepoConcurrentMaxRedemptions(t *testing.T) {
	pool := setupPromotionSchema(t)
	repo := NewPromotionRepo(pool)
	ctx := context.Background()
	now := time.Now().UTC()
	to := now.Add(time.Hour)
	p := &model.Promotion{
		Code:                 "RACE5",
		Name:                 "Race",
		RegionID:             "cr-sj",
		Currency:             "USD",
		DiscountType:         model.PromotionDiscountFixedCents,
		DiscountCents:        500,
		EligibleVehicleTypes: pq.StringArray{},
		EffectiveFrom:        now.Add(-time.Hour),
		EffectiveTo:          &to,
		Active:               true,
		MaxRedemptions:       2,
		PerRiderLimit:        0,
	}
	if err := repo.CreatePromotion(ctx, p); err != nil {
		t.Fatalf("create promotion: %v", err)
	}

	const workers = 8
	rides := make([]string, workers)
	for i := 0; i < workers; i++ {
		riderID := fmt.Sprintf("00000000-0000-0000-0000-%012d", i+1)
		if err := pool.Get(&rides[i], `INSERT INTO rides
			(rider_id, status, vehicle_type, fare_region_id, fare_currency,
			 base_fare, total_fare, fare_minor_unit_exponent, fare_base_minor,
			 fare_subtotal_minor, fare_total_minor, fare_rules_snapshot, fare_breakdown_lines)
			VALUES ($1, 'pending', 'sedan', 'cr-sj', 'USD',
			 12.5, 12.5, 2, 1250, 1250, 1250, '[]'::jsonb, '[]'::jsonb) RETURNING id`, riderID); err != nil {
			t.Fatalf("seed ride %d: %v", i, err)
		}
	}

	var wg sync.WaitGroup
	results := make([]error, workers)
	for i := 0; i < workers; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			riderID := fmt.Sprintf("00000000-0000-0000-0000-%012d", i+1)
			_, err := repo.RedeemPromotion(ctx, RedeemPromotionRequest{
				Code: "RACE5", RiderID: riderID, RideID: rides[i],
				IdempotencyKey: fmt.Sprintf("race-key-%d", i), Now: now,
			})
			results[i] = err
		}(i)
	}
	wg.Wait()

	wins := 0
	for i, err := range results {
		switch {
		case err == nil:
			wins++
		case errors.Is(err, model.ErrPromotionExhausted):
		default:
			t.Errorf("worker %d: unexpected error %v", i, err)
		}
	}
	if wins != 2 {
		t.Fatalf("wins = %d, want exactly 2 (max_redemptions serialized by row lock)", wins)
	}
	var count int
	if err := pool.Get(&count, `SELECT COUNT(*) FROM promotion_redemptions WHERE status = 'redeemed'`); err != nil {
		t.Fatalf("count redemptions: %v", err)
	}
	if count != 2 {
		t.Fatalf("redemptions = %d, want 2", count)
	}
}

func TestPromotionRepoRedeemLinksRideBreakdownAtomically(t *testing.T) {
	pool := setupPromotionSchema(t)
	repo := NewPromotionRepo(pool)
	ctx := context.Background()
	now := time.Now().UTC()
	to := now.Add(time.Hour)
	newPromotion := func(code string, cents int64) *model.Promotion {
		t.Helper()
		p := &model.Promotion{
			Code: code, Name: code, RegionID: "cr-sj", Currency: "USD",
			DiscountType: model.PromotionDiscountFixedCents, DiscountCents: cents,
			EligibleVehicleTypes: pq.StringArray{}, EffectiveFrom: now.Add(-time.Hour),
			EffectiveTo: &to, Active: true, MaxRedemptions: 10, PerRiderLimit: 0,
		}
		if err := repo.CreatePromotion(ctx, p); err != nil {
			t.Fatalf("create promotion %s: %v", code, err)
		}
		return p
	}
	newPromotion("LINK5", 500)

	const riderID = "00000000-0000-0000-0000-0000000000b1"
	var rideID string
	lines := `[{"code":"vat","kind":"tax","currency":"USD","rate_type":"percentage_bps","rate_bps":1000,"fixed_minor":0,"taxable_base":"subtotal","inclusive":false,"rounding_mode":"half_up","amount_minor":163},{"code":"fee","kind":"fee","currency":"USD","rate_type":"fixed_minor","rate_bps":0,"fixed_minor":50,"taxable_base":"subtotal","inclusive":false,"rounding_mode":"half_up","amount_minor":50}]`
	if err := pool.Get(&rideID, `INSERT INTO rides
		(rider_id, status, vehicle_type, fare_region_id, fare_currency,
		 base_fare, distance_fare, time_fare, surge_multiplier, total_fare,
		 fare_minor_unit_exponent, fare_base_minor, fare_distance_minor, fare_time_minor,
		 fare_subtotal_minor, fare_tax_minor, fare_tax_added_minor, fare_tax_included_minor,
		 fare_fee_minor, fare_discount_minor, fare_total_minor,
		 fare_rules_snapshot, fare_breakdown_lines)
		VALUES ($1, 'pending', 'sedan', 'cr-sj', 'USD',
		 5, 7.5, 3.78, 1, 18.41,
		 2, 500, 750, 378,
		 1628, 163, 163, 0,
		 50, 0, 1841,
		 '[]'::jsonb, $2::jsonb) RETURNING id`, riderID, lines); err != nil {
		t.Fatalf("seed ride with breakdown: %v", err)
	}

	result, err := repo.RedeemPromotion(ctx, RedeemPromotionRequest{
		Code: "LINK5", RiderID: riderID, RideID: rideID, IdempotencyKey: "link-key-1", Now: now,
	})
	if err != nil {
		t.Fatalf("RedeemPromotion: %v", err)
	}
	if result.Replayed || !result.Linked || result.Breakdown == nil {
		t.Fatalf("result = %+v, want newly linked redemption with breakdown", result)
	}
	b := result.Breakdown
	if b.DiscountMinor != 500 || b.SubtotalMinor != 1628 || b.TaxAddedMinor != 163 ||
		b.FeesMinor != 50 || b.TotalMinor != 1341 || b.GrandTotalMinor != 1341 {
		t.Fatalf("linked breakdown = %+v, want discount 500 total 1341", b)
	}
	if err := model.ReconcileFareBreakdown(b); err != nil {
		t.Fatalf("linked breakdown does not reconcile: %v", err)
	}
	if result.TotalMajor == nil || *result.TotalMajor != 13.41 {
		t.Fatalf("total major = %v, want 13.41", result.TotalMajor)
	}

	var stored struct {
		TotalFare     float64 `db:"total_fare"`
		DiscountMinor int64   `db:"fare_discount_minor"`
		TotalMinor    int64   `db:"fare_total_minor"`
		SubtotalMinor int64   `db:"fare_subtotal_minor"`
		TaxAddedMinor int64   `db:"fare_tax_added_minor"`
		FeesMinor     int64   `db:"fare_fee_minor"`
	}
	if err := pool.Get(&stored, `SELECT total_fare, fare_discount_minor, fare_total_minor,
		fare_subtotal_minor, fare_tax_added_minor, fare_fee_minor FROM rides WHERE id = $1`, rideID); err != nil {
		t.Fatalf("query linked ride: %v", err)
	}
	if stored.TotalFare != 13.41 || stored.DiscountMinor != 500 || stored.TotalMinor != 1341 ||
		stored.SubtotalMinor != 1628 || stored.TaxAddedMinor != 163 || stored.FeesMinor != 50 {
		t.Fatalf("stored ride breakdown = %+v, want discounted 1341", stored)
	}
	var outboxPayload string
	if err := pool.Get(&outboxPayload, `SELECT payload::text FROM outbox_events
		WHERE event_type = 'promotion.redeemed' AND aggregate_id = $1`, result.Redemption.ID); err != nil {
		t.Fatalf("query promotion outbox payload: %v", err)
	}
	var payload struct {
		TotalCents    int64 `json:"total_cents"`
		DiscountMinor int64 `json:"discount_minor"`
	}
	if err := json.Unmarshal([]byte(outboxPayload), &payload); err != nil {
		t.Fatalf("decode outbox payload %s: %v", outboxPayload, err)
	}
	if payload.TotalCents != 1341 || payload.DiscountMinor != 500 {
		t.Fatalf("outbox payload = %+v, want total_cents 1341 discount_minor 500", payload)
	}

	// Idempotent replay never double-applies the discount to the ride.
	replay, err := repo.RedeemPromotion(ctx, RedeemPromotionRequest{
		Code: "LINK5", RiderID: riderID, RideID: rideID, IdempotencyKey: "link-key-1", Now: now,
	})
	if err != nil || !replay.Replayed || replay.Redemption.ID != result.Redemption.ID {
		t.Fatalf("replay = %+v, err=%v", replay, err)
	}
	if err := pool.Get(&stored, `SELECT total_fare, fare_discount_minor, fare_total_minor,
		fare_subtotal_minor, fare_tax_added_minor, fare_fee_minor FROM rides WHERE id = $1`, rideID); err != nil {
		t.Fatalf("query replayed ride: %v", err)
	}
	if stored.DiscountMinor != 500 || stored.TotalMinor != 1341 {
		t.Fatalf("replay mutated ride breakdown: %+v", stored)
	}

	// Legacy ride without a stored breakdown fails closed: no zero-tax/fee
	// synthesis and no discount mutation/redemption.
	newPromotion("LEGACY3", 300)
	var legacyRideID string
	if err := pool.Get(&legacyRideID, `INSERT INTO rides
		(rider_id, status, vehicle_type, fare_region_id, fare_currency, total_fare, base_fare)
		VALUES ($1, 'pending', 'sedan', 'cr-sj', 'USD', 12.5, 12.5) RETURNING id`, riderID); err != nil {
		t.Fatalf("seed legacy ride: %v", err)
	}
	if _, err := repo.RedeemPromotion(ctx, RedeemPromotionRequest{
		Code: "LEGACY3", RiderID: riderID, RideID: legacyRideID, Now: now,
	}); !errors.Is(err, model.ErrFareBreakdownMismatch) {
		t.Fatalf("redeem unbackfilled legacy ride error = %v, want ErrFareBreakdownMismatch", err)
	}
	var legacyTotalMinor *int64
	if err := pool.Get(&legacyTotalMinor, `SELECT fare_total_minor FROM rides WHERE id = $1`, legacyRideID); err != nil {
		t.Fatalf("query legacy ride: %v", err)
	}
	if legacyTotalMinor != nil {
		t.Fatalf("unbackfilled legacy ride gained breakdown total %d; must fail closed", *legacyTotalMinor)
	}
	var legacyRedemptions int
	if err := pool.Get(&legacyRedemptions, `SELECT COUNT(*) FROM promotion_redemptions WHERE ride_id = $1`, legacyRideID); err != nil {
		t.Fatalf("count legacy redemptions: %v", err)
	}
	if legacyRedemptions != 0 {
		t.Fatalf("unbackfilled legacy ride redemptions = %d, want 0", legacyRedemptions)
	}
}

func TestPromotionRepoConcurrentIdempotentReplay(t *testing.T) {
	pool := setupPromotionSchema(t)
	repo := NewPromotionRepo(pool)
	ctx := context.Background()
	now := time.Now().UTC()
	to := now.Add(time.Hour)
	p := &model.Promotion{
		Code:                 "IDEM5",
		Name:                 "Idem",
		RegionID:             "cr-sj",
		Currency:             "USD",
		DiscountType:         model.PromotionDiscountFixedCents,
		DiscountCents:        500,
		EligibleVehicleTypes: pq.StringArray{},
		EffectiveFrom:        now.Add(-time.Hour),
		EffectiveTo:          &to,
		Active:               true,
		MaxRedemptions:       10,
		PerRiderLimit:        1,
	}
	if err := repo.CreatePromotion(ctx, p); err != nil {
		t.Fatalf("create promotion: %v", err)
	}
	const riderID = "00000000-0000-0000-0000-0000000000aa"
	var rideID string
	if err := pool.Get(&rideID, `INSERT INTO rides
		(rider_id, status, vehicle_type, fare_region_id, fare_currency,
		 base_fare, total_fare, fare_minor_unit_exponent, fare_base_minor,
		 fare_subtotal_minor, fare_total_minor, fare_rules_snapshot, fare_breakdown_lines)
		VALUES ($1, 'pending', 'sedan', 'cr-sj', 'USD',
		 12.5, 12.5, 2, 1250, 1250, 1250, '[]'::jsonb, '[]'::jsonb) RETURNING id`, riderID); err != nil {
		t.Fatalf("seed ride: %v", err)
	}

	const workers = 8
	var wg sync.WaitGroup
	type outcome struct {
		id       string
		replayed bool
		err      error
	}
	results := make([]outcome, workers)
	for i := 0; i < workers; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			res, err := repo.RedeemPromotion(ctx, RedeemPromotionRequest{
				Code: "IDEM5", RiderID: riderID, RideID: rideID,
				IdempotencyKey: "same-key", Now: now,
			})
			if err != nil {
				results[i] = outcome{err: err}
				return
			}
			results[i] = outcome{id: res.Redemption.ID, replayed: res.Replayed}
		}(i)
	}
	wg.Wait()

	winnerID := ""
	newCount := 0
	for i, r := range results {
		if r.err != nil {
			t.Errorf("worker %d: unexpected error %v", i, r.err)
			continue
		}
		if winnerID == "" {
			winnerID = r.id
		}
		if r.id != winnerID {
			t.Errorf("worker %d: redemption id %s != %s", i, r.id, winnerID)
		}
		if !r.replayed {
			newCount++
		}
	}
	if winnerID == "" || newCount != 1 {
		t.Fatalf("new redemptions = %d (id=%s), want exactly 1", newCount, winnerID)
	}
	var count int
	if err := pool.Get(&count, `SELECT COUNT(*) FROM promotion_redemptions`); err != nil {
		t.Fatalf("count redemptions: %v", err)
	}
	if count != 1 {
		t.Fatalf("redemption rows = %d, want 1", count)
	}
}
