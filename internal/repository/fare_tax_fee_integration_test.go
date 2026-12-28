//go:build integration

package repository

import (
	"errors"
	"testing"
	"time"

	"ride-hailing-api/internal/model"
)

// TestFareTaxFeeRepoIntegration exercises migration 043's SQL against a live DB
// using TEMP fixtures: effective-dated rule versioning, the per-ride breakdown
// snapshot round-trip, and cross-currency rejection on save.
func TestFareTaxFeeRepoIntegration(t *testing.T) {
	db := connectPG(t)
	db.SetMaxOpenConns(1)
	t.Cleanup(func() { _, _ = db.Exec("DROP TABLE IF EXISTS rides") })
	t.Cleanup(func() { _, _ = db.Exec("DROP TABLE IF EXISTS fare_tax_fee_rules") })
	t.Cleanup(func() { _, _ = db.Exec("DROP TABLE IF EXISTS fare_regions") })

	createFareRegionsTable(t, db)
	mustExec(t, db, `CREATE TEMP TABLE fare_tax_fee_rules (
		id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
		region_id        TEXT NOT NULL,
		code             TEXT NOT NULL,
		name             TEXT NOT NULL DEFAULT '',
		kind             TEXT NOT NULL,
		jurisdiction     TEXT NOT NULL DEFAULT '',
		currency         TEXT NOT NULL,
		rate_type        TEXT NOT NULL,
		rate_bps         INTEGER NOT NULL DEFAULT 0,
		fixed_minor      BIGINT NOT NULL DEFAULT 0,
		max_amount_minor BIGINT NOT NULL DEFAULT 0,
		taxable_base     TEXT NOT NULL DEFAULT 'subtotal',
		inclusive        BOOLEAN NOT NULL DEFAULT FALSE,
		rounding_mode    TEXT NOT NULL DEFAULT 'half_up',
		effective_from   TIMESTAMPTZ NOT NULL DEFAULT now(),
		effective_to     TIMESTAMPTZ,
		created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
	)`)
	mustExec(t, db, `CREATE TEMP TABLE rides (
		id                        UUID PRIMARY KEY,
		fare_currency             TEXT,
		fare_minor_unit_exponent  SMALLINT,
		fare_base_minor           BIGINT,
		fare_distance_minor       BIGINT,
		fare_time_minor           BIGINT,
		fare_subtotal_minor       BIGINT,
		fare_tax_minor            BIGINT,
		fare_tax_added_minor      BIGINT,
		fare_tax_included_minor   BIGINT,
		fare_fee_minor            BIGINT,
		fare_discount_minor       BIGINT,
		fare_total_minor          BIGINT,
		fare_rules_snapshot       JSONB,
		fare_breakdown_lines      JSONB,
		fare_breakdown_updated_at TIMESTAMPTZ
	)`)

	mustExec(t, db, `INSERT INTO fare_regions (region_id, currency, timezone) VALUES
		('cr-sj', 'USD', 'America/Costa_Rica'),
		('jp', 'JPY', 'Asia/Tokyo')`)
	now := time.Now().UTC().Truncate(time.Second)
	mustExec(t, db, `INSERT INTO fare_tax_fee_rules
		(region_id, code, name, kind, jurisdiction, currency, rate_type, rate_bps, effective_from, effective_to)
		VALUES
		('cr-sj', 'vat', 'Old VAT', 'tax', 'CR', 'USD', 'percentage_bps', 500, $1, $2),
		('cr-sj', 'vat', 'Current VAT', 'tax', 'CR', 'USD', 'percentage_bps', 1000, $2, NULL),
		('cr-sj', 'fee', 'Platform fee', 'fee', 'CR', 'USD', 'fixed_minor', 0, $1, NULL),
		('cr-sj', 'future', 'Future fee', 'fee', 'CR', 'USD', 'fixed_minor', 0, $3, NULL)
		ON CONFLICT DO NOTHING`, now.Add(-48*time.Hour), now.Add(-24*time.Hour), now.Add(48*time.Hour))
	// fixed_minor for fee/future rows is set below (keeps the insert compact).
	mustExec(t, db, `UPDATE fare_tax_fee_rules SET fixed_minor = 25 WHERE code = 'fee'`)
	mustExec(t, db, `INSERT INTO rides (id, fare_currency) VALUES
		('11111111-1111-1111-1111-111111111111', 'USD')`)

	repo := NewFareRepo(db)

	active, err := repo.ListActiveFareTaxFeeRules("cr-sj", now)
	if err != nil {
		t.Fatalf("ListActiveFareTaxFeeRules(now): %v", err)
	}
	byCode := map[string]model.FareTaxFeeRule{}
	for _, r := range active {
		byCode[r.Code] = r
	}
	if byCode["vat"].Name != "Current VAT" || byCode["vat"].RateBps != 1000 {
		t.Errorf("active vat = %+v, want Current VAT 1000 bps", byCode["vat"])
	}
	if _, ok := byCode["future"]; ok {
		t.Errorf("future rule was returned active before effective_from: %+v", byCode["future"])
	}
	if byCode["fee"].FixedMinor != 25 || byCode["fee"].Name != "Platform fee" {
		t.Errorf("active fee = %+v, want fixed 25", byCode["fee"])
	}

	past, err := repo.ListActiveFareTaxFeeRules("cr-sj", now.Add(-36*time.Hour))
	if err != nil {
		t.Fatalf("ListActiveFareTaxFeeRules(past): %v", err)
	}
	for _, r := range past {
		if r.Code == "vat" && (r.Name != "Old VAT" || r.RateBps != 500) {
			t.Errorf("past vat = %+v, want Old VAT 500 bps", r)
		}
	}

	empty, err := repo.ListActiveFareTaxFeeRules("jp", now)
	if err != nil {
		t.Fatalf("ListActiveFareTaxFeeRules(empty): %v", err)
	}
	if empty == nil || len(empty) != 0 {
		t.Errorf("jp rules = %+v, want empty non-nil slice", empty)
	}

	// Breakdown snapshot round-trip.
	b, err := model.EvaluateFareTaxFees(model.FareTaxFeeInput{
		RegionID: "cr-sj", Currency: "USD",
		SubtotalMinor: 1628, BaseMinor: 500, DistanceMinor: 750, TimeMinor: 378,
		Rules: []model.FareTaxFeeRule{byCode["vat"], byCode["fee"]},
	})
	if err != nil {
		t.Fatalf("EvaluateFareTaxFees: %v", err)
	}
	rideID := "11111111-1111-1111-1111-111111111111"
	if err := repo.SaveRideFareBreakdown(&model.RideFareBreakdown{
		RideID: rideID, Breakdown: b,
		Rules: []model.FareTaxFeeRule{byCode["vat"], byCode["fee"]},
	}); err != nil {
		t.Fatalf("SaveRideFareBreakdown: %v", err)
	}
	got, err := repo.GetRideFareBreakdown(rideID)
	if err != nil {
		t.Fatalf("GetRideFareBreakdown: %v", err)
	}
	if got.Breakdown.TotalMinor != b.TotalMinor || got.Breakdown.TaxMinor != b.TaxMinor ||
		len(got.Rules) != 2 || len(got.Breakdown.Lines) != 2 {
		t.Errorf("round-trip breakdown = %+v, want total %d tax %d rules 2 lines 2",
			got.Breakdown, b.TotalMinor, b.TaxMinor)
	}

	// Legacy ride without a snapshot is ErrNotFound.
	var otherID string
	if err := db.Get(&otherID, `INSERT INTO rides (id, fare_currency)
		VALUES ('22222222-2222-2222-2222-222222222222', 'USD') RETURNING id`); err != nil {
		t.Fatalf("insert legacy ride: %v", err)
	}
	if _, err := repo.GetRideFareBreakdown(otherID); !errors.Is(err, ErrNotFound) {
		t.Errorf("legacy GetRideFareBreakdown error = %v, want ErrNotFound", err)
	}

	// Cross-currency breakdown is rejected fail-closed.
	bad := b
	bad.Currency = "EUR"
	bad.Lines = append([]model.FareChargeLine(nil), b.Lines...)
	for i := range bad.Lines {
		bad.Lines[i].Currency = "EUR"
	}
	if err := repo.SaveRideFareBreakdown(&model.RideFareBreakdown{RideID: rideID, Breakdown: bad}); !errors.Is(err, model.ErrFareCurrencyMismatch) {
		t.Errorf("cross-currency save error = %v, want ErrFareCurrencyMismatch", err)
	}
}
