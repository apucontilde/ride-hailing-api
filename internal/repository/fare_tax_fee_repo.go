package repository

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"sort"
	"strings"
	"time"

	"ride-hailing-api/internal/model"
)

// fareTaxFeeRuleCacheMaxAge is the declared bounded max-age for the immutable
// per-region tax/fee rule read cache (same budget as fare rates).
const fareTaxFeeRuleCacheMaxAge = 5 * time.Minute

const activeFareTaxFeeRulesSQL = `
	SELECT id, region_id, code, name, kind, jurisdiction, currency,
	       rate_type, rate_bps, fixed_minor, max_amount_minor, taxable_base,
	       inclusive, rounding_mode, effective_from, effective_to, created_at
	FROM fare_tax_fee_rules
	WHERE region_id = $1
	  AND (effective_to IS NULL OR effective_to > $2)
	ORDER BY code ASC, effective_from DESC, id ASC`

func cloneFareTaxFeeRules(in []model.FareTaxFeeRule) []model.FareTaxFeeRule {
	if in == nil {
		return []model.FareTaxFeeRule{}
	}
	out := make([]model.FareTaxFeeRule, len(in))
	copy(out, in)
	for i := range out {
		if out[i].EffectiveTo != nil {
			t := *out[i].EffectiveTo
			out[i].EffectiveTo = &t
		}
	}
	return out
}

// selectActiveFareTaxFeeRules mirrors the effective-window SQL over rows: per
// code the newest row with effective_from <= at wins; future rows and active
// rows' effective_to bound the next cache invalidation instant. No rows is a
// valid empty rule set (unlike fare_rates, tax/fee rules are optional).
func selectActiveFareTaxFeeRules(rows []model.FareTaxFeeRule, at time.Time) ([]model.FareTaxFeeRule, time.Time, error) {
	sorted := cloneFareTaxFeeRules(rows)
	sort.SliceStable(sorted, func(i, j int) bool {
		if sorted[i].Code != sorted[j].Code {
			return sorted[i].Code < sorted[j].Code
		}
		if !sorted[i].EffectiveFrom.Equal(sorted[j].EffectiveFrom) {
			return sorted[i].EffectiveFrom.After(sorted[j].EffectiveFrom)
		}
		return sorted[i].ID < sorted[j].ID
	})

	active := make(map[string]*model.FareTaxFeeRule)
	var boundary time.Time
	for i := range sorted {
		row := &sorted[i]
		if row.EffectiveTo != nil && !row.EffectiveTo.After(at) {
			continue
		}
		if !row.EffectiveFrom.After(at) {
			if _, exists := active[row.Code]; !exists {
				cp := *row
				if cp.EffectiveTo != nil {
					t := *cp.EffectiveTo
					cp.EffectiveTo = &t
				}
				active[row.Code] = &cp
				if row.EffectiveTo != nil && (boundary.IsZero() || row.EffectiveTo.Before(boundary)) {
					boundary = *row.EffectiveTo
				}
			}
			continue
		}
		if row.EffectiveTo != nil && !row.EffectiveTo.After(row.EffectiveFrom) {
			continue
		}
		if boundary.IsZero() || row.EffectiveFrom.Before(boundary) {
			boundary = row.EffectiveFrom
		}
	}

	out := make([]model.FareTaxFeeRule, 0, len(active))
	for _, r := range active {
		out = append(out, *r)
	}
	sort.SliceStable(out, func(i, j int) bool {
		if out[i].Code != out[j].Code {
			return out[i].Code < out[j].Code
		}
		return out[i].ID < out[j].ID
	})
	return out, boundary, nil
}

func (r *FareRepo) ListActiveFareTaxFeeRules(regionID string, at time.Time) ([]model.FareTaxFeeRule, error) {
	return r.rulesCache.get(
		regionID,
		func(time.Time) ([]model.FareTaxFeeRule, time.Time, time.Time, error) {
			var rows []model.FareTaxFeeRule
			if err := r.db.Select(&rows, activeFareTaxFeeRulesSQL, regionID, at); err != nil {
				return nil, time.Time{}, time.Time{}, wrapDB("load fare tax/fee rules", err)
			}
			rules, boundary, err := selectActiveFareTaxFeeRules(rows, at)
			if err != nil {
				return nil, time.Time{}, time.Time{}, err
			}
			return rules, at, boundary, nil
		},
		cloneFareTaxFeeRules,
		func(_ []model.FareTaxFeeRule, validFrom, boundary time.Time) bool {
			if at.Before(validFrom) {
				return false
			}
			if !boundary.IsZero() && !at.Before(boundary) {
				return false
			}
			return true
		},
	)
}

type rideBreakdownRow struct {
	HasBreakdown bool      `db:"has_breakdown"`
	Currency     string    `db:"currency"`
	Exponent     int       `db:"exponent"`
	BaseMinor    int64     `db:"base_minor"`
	Distance     int64     `db:"distance_minor"`
	TimeMinor    int64     `db:"time_minor"`
	Subtotal     int64     `db:"subtotal_minor"`
	TaxMinor     int64     `db:"tax_minor"`
	TaxAdded     int64     `db:"tax_added_minor"`
	TaxIncluded  int64     `db:"tax_included_minor"`
	FeeMinor     int64     `db:"fee_minor"`
	Discount     int64     `db:"discount_minor"`
	TotalMinor   int64     `db:"total_minor"`
	RulesRaw     []byte    `db:"rules_raw"`
	LinesRaw     []byte    `db:"lines_raw"`
	UpdatedAt    time.Time `db:"updated_at"`
}

// GetRideFareBreakdown reads the additive breakdown snapshot from the rides row.
// It deliberately queries only the fare-owned additive columns, so ride_repo.go
// remains the owner of the ride read/write projection.
func (r *FareRepo) GetRideFareBreakdown(rideID string) (*model.RideFareBreakdown, error) {
	var row rideBreakdownRow
	err := r.db.Get(&row, `
		SELECT fare_total_minor IS NOT NULL AS has_breakdown,
		       COALESCE(NULLIF(btrim(fare_currency), ''), 'USD') AS currency,
		       COALESCE(fare_minor_unit_exponent, 0) AS exponent,
		       COALESCE(fare_base_minor, 0) AS base_minor,
		       COALESCE(fare_distance_minor, 0) AS distance_minor,
		       COALESCE(fare_time_minor, 0) AS time_minor,
		       COALESCE(fare_subtotal_minor, 0) AS subtotal_minor,
		       COALESCE(fare_tax_minor, 0) AS tax_minor,
		       COALESCE(fare_tax_added_minor, 0) AS tax_added_minor,
		       COALESCE(fare_tax_included_minor, 0) AS tax_included_minor,
		       COALESCE(fare_fee_minor, 0) AS fee_minor,
		       COALESCE(fare_discount_minor, 0) AS discount_minor,
		       COALESCE(fare_total_minor, 0) AS total_minor,
		       COALESCE(fare_rules_snapshot, '[]'::jsonb) AS rules_raw,
		       COALESCE(fare_breakdown_lines, '[]'::jsonb) AS lines_raw,
		       COALESCE(fare_breakdown_updated_at, now()) AS updated_at
		FROM rides
		WHERE id = $1`, rideID)
	if err != nil {
		return nil, wrapDB("load ride fare breakdown", err)
	}
	if !row.HasBreakdown {
		return nil, wrapDB("load ride fare breakdown", sql.ErrNoRows)
	}
	rules := []model.FareTaxFeeRule{}
	if len(row.RulesRaw) > 0 {
		if err := json.Unmarshal(row.RulesRaw, &rules); err != nil {
			return nil, fmt.Errorf("load ride fare breakdown: decode rules snapshot: %w", err)
		}
	}
	lines := []model.FareChargeLine{}
	if len(row.LinesRaw) > 0 {
		if err := json.Unmarshal(row.LinesRaw, &lines); err != nil {
			return nil, fmt.Errorf("load ride fare breakdown: decode charge lines: %w", err)
		}
	}
	breakdown := model.FareBreakdown{
		Currency:          row.Currency,
		MinorUnitExponent: row.Exponent,
		BaseFareMinor:     row.BaseMinor,
		DistanceFareMinor: row.Distance,
		TimeFareMinor:     row.TimeMinor,
		SubtotalMinor:     row.Subtotal,
		TaxMinor:          row.TaxMinor,
		TaxAddedMinor:     row.TaxAdded,
		TaxIncludedMinor:  row.TaxIncluded,
		FeesMinor:         row.FeeMinor,
		DiscountMinor:     row.Discount,
		TotalMinor:        row.TotalMinor,
		// Tip is recorded on ride_tips, not inside the ride's fare snapshot; the
		// receipt boundary folds it into grand_total. The stored fare snapshot
		// therefore reconciles with tip=0 and grand=total until then.
		TipMinor:        0,
		GrandTotalMinor: row.TotalMinor,
		Lines:           lines,
	}
	if err := model.ReconcileFareBreakdown(&breakdown); err != nil {
		return nil, fmt.Errorf("load ride fare breakdown: %w", err)
	}
	return &model.RideFareBreakdown{
		RideID:    rideID,
		Breakdown: breakdown,
		Rules:     rules,
		UpdatedAt: row.UpdatedAt,
	}, nil
}

// SaveRideFareBreakdown persists the breakdown snapshot + booked rules on the
// ride row. Currency is checked against rides.fare_currency (fail-closed
// cross-currency rejection) and the breakdown must reconcile before write.
func (r *FareRepo) SaveRideFareBreakdown(b *model.RideFareBreakdown) error {
	if b == nil {
		return fmt.Errorf("save ride fare breakdown: %w", model.ErrInvalidMoneyAmount)
	}
	currency, err := model.CanonicalCurrency(b.Breakdown.Currency)
	if err != nil {
		return fmt.Errorf("save ride fare breakdown: %w", err)
	}
	b.Breakdown.Currency = currency
	if rerr := model.ReconcileFareBreakdown(&b.Breakdown); rerr != nil {
		return fmt.Errorf("save ride fare breakdown: %w", rerr)
	}
	rules := b.Rules
	if rules == nil {
		rules = []model.FareTaxFeeRule{}
	}
	for i := range rules {
		if verr := model.ValidateFareTaxFeeRule(&rules[i]); verr != nil {
			return fmt.Errorf("save ride fare breakdown: rule %q: %w", rules[i].Code, verr)
		}
		rc, cerr := model.CanonicalCurrency(rules[i].Currency)
		if cerr != nil || rc != currency {
			return fmt.Errorf("save ride fare breakdown: rule %q currency %s != %s: %w",
				rules[i].Code, rules[i].Currency, currency, model.ErrFareCurrencyMismatch)
		}
	}
	lines := b.Breakdown.Lines
	if lines == nil {
		lines = []model.FareChargeLine{}
	}
	rulesRaw, err := json.Marshal(rules)
	if err != nil {
		return fmt.Errorf("save ride fare breakdown: encode rules: %w", err)
	}
	linesRaw, err := json.Marshal(lines)
	if err != nil {
		return fmt.Errorf("save ride fare breakdown: encode lines: %w", err)
	}

	var rideCurrency sql.NullString
	if gerr := r.db.Get(&rideCurrency, `SELECT fare_currency FROM rides WHERE id = $1`, b.RideID); gerr != nil {
		return wrapDB("save ride fare breakdown", gerr)
	}
	if rideCurrency.Valid && strings.TrimSpace(rideCurrency.String) != "" &&
		!strings.EqualFold(strings.TrimSpace(rideCurrency.String), currency) {
		return fmt.Errorf("save ride fare breakdown: ride %s currency %s != breakdown currency %s: %w",
			b.RideID, rideCurrency.String, currency, model.ErrFareCurrencyMismatch)
	}

	res, err := r.db.Exec(`
		UPDATE rides SET
			fare_minor_unit_exponent = $2,
			fare_base_minor = $3,
			fare_distance_minor = $4,
			fare_time_minor = $5,
			fare_subtotal_minor = $6,
			fare_tax_minor = $7,
			fare_tax_added_minor = $8,
			fare_tax_included_minor = $9,
			fare_fee_minor = $10,
			fare_discount_minor = $11,
			fare_total_minor = $12,
			fare_rules_snapshot = $13,
			fare_breakdown_lines = $14,
			fare_breakdown_updated_at = now()
		WHERE id = $1`,
		b.RideID,
		b.Breakdown.MinorUnitExponent,
		b.Breakdown.BaseFareMinor,
		b.Breakdown.DistanceFareMinor,
		b.Breakdown.TimeFareMinor,
		b.Breakdown.SubtotalMinor,
		b.Breakdown.TaxMinor,
		b.Breakdown.TaxAddedMinor,
		b.Breakdown.TaxIncludedMinor,
		b.Breakdown.FeesMinor,
		b.Breakdown.DiscountMinor,
		b.Breakdown.TotalMinor,
		rulesRaw,
		linesRaw,
	)
	if err != nil {
		return wrapDB("save ride fare breakdown", err)
	}
	affected, err := res.RowsAffected()
	if err != nil {
		return fmt.Errorf("save ride fare breakdown: rows affected: %w", err)
	}
	if affected == 0 {
		return wrapDB("save ride fare breakdown", sql.ErrNoRows)
	}
	return nil
}
