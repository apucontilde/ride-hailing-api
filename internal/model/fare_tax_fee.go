package model

import (
	"errors"
	"fmt"
	"sort"
	"strings"
	"time"
)

// Fare tax/fee policy (api_plans/[fare]_tax_fees_currency.md).
//
// Rules are region-scoped, versioned rows (migration 043). A rule is either a
// tax or a platform/regulatory fee, expressed as basis points of a taxable base
// or a fixed integer minor-unit amount, with an optional max_amount_minor cap,
// effective window, inclusive/exclusive tax semantics and an explicit half-up
// rounding mode. All amounts are integer minor units with an explicit currency
// that MUST match the pricing region/card currency — there is no FX guess.

const (
	FareChargeKindTax = "tax"
	FareChargeKindFee = "fee"

	FareRateTypePercentageBps = "percentage_bps"
	FareRateTypeFixedMinor    = "fixed_minor"

	FareTaxableBaseSubtotal = "subtotal"
	FareTaxableBaseBase     = "base"
	FareTaxableBaseDistance = "distance"
	FareTaxableBaseTime     = "time"

	FareRoundingHalfUp = "half_up"
)

// Rule/model sentinel errors. Service callers surface these as configuration
// errors (500) rather than client validation errors: a malformed tax/fee row is
// operator misconfiguration and must fail closed.
var (
	ErrInvalidFareTaxFeeRule    = errors.New("invalid fare tax/fee rule")
	ErrFareTaxFeeRegionMismatch = errors.New("tax/fee rule region mismatch")
	ErrFareBreakdownMismatch    = errors.New("fare breakdown does not reconcile")
)

// FareTaxFeeRule is one effective-dated version of a region's tax or fee rule
// (migration 043). History is immutable in effect: a change closes the active
// row (effective_to) and appends a successor; rides snapshot the booked rule
// rows so later rule changes never reprice an existing ride.
type FareTaxFeeRule struct {
	ID             string     `db:"id" json:"id"`
	RegionID       string     `db:"region_id" json:"region_id"`
	Code           string     `db:"code" json:"code"`
	Name           string     `db:"name" json:"name"`
	Kind           string     `db:"kind" json:"kind"`
	Jurisdiction   string     `db:"jurisdiction" json:"jurisdiction"`
	Currency       string     `db:"currency" json:"currency"`
	RateType       string     `db:"rate_type" json:"rate_type"`
	RateBps        int        `db:"rate_bps" json:"rate_bps"`
	FixedMinor     int64      `db:"fixed_minor" json:"fixed_minor"`
	MaxAmountMinor int64      `db:"max_amount_minor" json:"max_amount_minor"`
	TaxableBase    string     `db:"taxable_base" json:"taxable_base"`
	Inclusive      bool       `db:"inclusive" json:"inclusive"`
	RoundingMode   string     `db:"rounding_mode" json:"rounding_mode"`
	EffectiveFrom  time.Time  `db:"effective_from" json:"effective_from"`
	EffectiveTo    *time.Time `db:"effective_to" json:"effective_to"`
	CreatedAt      time.Time  `db:"created_at" json:"created_at"`
}

// FareChargeLine is one evaluated tax/fee line in a fare breakdown. AmountMinor
// is the rounded integer minor-unit contribution; for inclusive tax lines it is
// the tax EXTRACTED from (already contained in) the taxable base, while
// exclusive tax/fee lines are added to the total.
type FareChargeLine struct {
	RuleID       string `json:"rule_id,omitempty"`
	Code         string `json:"code"`
	Name         string `json:"name,omitempty"`
	Kind         string `json:"kind"`
	Jurisdiction string `json:"jurisdiction,omitempty"`
	Currency     string `json:"currency"`
	RateType     string `json:"rate_type"`
	RateBps      int    `json:"rate_bps"`
	FixedMinor   int64  `json:"fixed_minor"`
	TaxableBase  string `json:"taxable_base"`
	Inclusive    bool   `json:"inclusive"`
	RoundingMode string `json:"rounding_mode"`
	AmountMinor  int64  `json:"amount_minor"`
}

// FareBreakdown is the reconciling integer-minor-unit breakdown of one fare.
//
// Invariants (checked by ReconcileFareBreakdown):
//
//	SubtotalMinor = BaseFareMinor + DistanceFareMinor + TimeFareMinor
//	TaxMinor      = TaxAddedMinor + TaxIncludedMinor
//	TotalMinor    = SubtotalMinor + TaxAddedMinor + FeesMinor - DiscountMinor
//	GrandTotalMinor = TotalMinor + TipMinor
//
// TaxIncludedMinor is the tax EXTRACTED from an inclusive-tax subtotal: it is
// already inside SubtotalMinor, so only TaxAddedMinor is added when deriving
// TotalMinor (no double counting). TipMinor is the accounting-only tip recorded
// separately from the ride charge; GrandTotalMinor is TotalMinor + TipMinor.
type FareBreakdown struct {
	Currency          string           `json:"currency"`
	MinorUnitExponent int              `json:"minor_unit_exponent"`
	BaseFareMinor     int64            `json:"base_fare_minor"`
	DistanceFareMinor int64            `json:"distance_fare_minor"`
	TimeFareMinor     int64            `json:"time_fare_minor"`
	SubtotalMinor     int64            `json:"subtotal_minor"`
	TaxMinor          int64            `json:"tax_minor"`
	TaxAddedMinor     int64            `json:"tax_added_minor"`
	TaxIncludedMinor  int64            `json:"tax_included_minor"`
	FeesMinor         int64            `json:"fees_minor"`
	DiscountMinor     int64            `json:"discount_minor"`
	TotalMinor        int64            `json:"total_minor"`
	TipMinor          int64            `json:"tip_minor"`
	GrandTotalMinor   int64            `json:"grand_total_minor"`
	Lines             []FareChargeLine `json:"lines"`
}

// FareTaxFeeInput is the server-owned integer-minor context for evaluating a
// region's tax/fee rules against one tariff subtotal. BaseMinor/DistanceMinor/
// TimeMinor are the already-rounded charged components whose sum is
// SubtotalMinor; DiscountMinor is the already-rounded integer discount (0 until
// the promotions domain wires its redemption seam into the fare).
type FareTaxFeeInput struct {
	RegionID      string
	Currency      string
	SubtotalMinor int64
	BaseMinor     int64
	DistanceMinor int64
	TimeMinor     int64
	DiscountMinor int64
	TipMinor      int64
	Rules         []FareTaxFeeRule
}

// RideFareBreakdown is the persisted booked breakdown snapshot on a ride
// (migration 043 additive rides columns). Rules is the booked rule snapshot
// used by the completion recompute so a later rule change cannot reprice an
// existing ride. Pre-043/pre-019 legacy rides are backfilled by migration 048
// where defensible; rides that remain without a snapshot/currency fail closed
// at receipt/promotion boundaries (no runtime zero-tax/fee or USD synthesis).
type RideFareBreakdown struct {
	RideID    string
	Breakdown FareBreakdown
	Rules     []FareTaxFeeRule
	UpdatedAt time.Time
}

// ValidateFareTaxFeeRule checks all database-independent invariants of a rule
// row. It is called before evaluation as well as by repository writers, so a
// manually edited/invalid row fails closed rather than mispricing.
func ValidateFareTaxFeeRule(r *FareTaxFeeRule) error {
	if r == nil {
		return fmt.Errorf("%w: rule is nil", ErrInvalidFareTaxFeeRule)
	}
	code := strings.TrimSpace(r.Code)
	if code == "" || len(code) > 64 {
		return fmt.Errorf("%w: code must be 1..64 characters", ErrInvalidFareTaxFeeRule)
	}
	if strings.TrimSpace(r.RegionID) == "" {
		return fmt.Errorf("%w: region_id is required", ErrInvalidFareTaxFeeRule)
	}
	if _, err := CanonicalCurrency(r.Currency); err != nil {
		return fmt.Errorf("%w: %v", ErrInvalidFareTaxFeeRule, err)
	}
	switch r.Kind {
	case FareChargeKindTax, FareChargeKindFee:
	default:
		return fmt.Errorf("%w: unsupported kind %q", ErrInvalidFareTaxFeeRule, r.Kind)
	}
	if r.Kind == FareChargeKindFee && r.Inclusive {
		return fmt.Errorf("%w: a fee cannot be tax-inclusive", ErrInvalidFareTaxFeeRule)
	}
	switch r.RateType {
	case FareRateTypePercentageBps:
		if r.RateBps < 0 || r.RateBps > 10000 {
			return fmt.Errorf("%w: rate_bps must be between 0 and 10000", ErrInvalidFareTaxFeeRule)
		}
		if r.FixedMinor != 0 {
			return fmt.Errorf("%w: percentage_bps must not set fixed_minor", ErrInvalidFareTaxFeeRule)
		}
	case FareRateTypeFixedMinor:
		if r.FixedMinor < 0 {
			return fmt.Errorf("%w: fixed_minor must be non-negative", ErrInvalidFareTaxFeeRule)
		}
		if r.RateBps != 0 {
			return fmt.Errorf("%w: fixed_minor must not set rate_bps", ErrInvalidFareTaxFeeRule)
		}
	default:
		return fmt.Errorf("%w: unsupported rate_type %q", ErrInvalidFareTaxFeeRule, r.RateType)
	}
	if r.MaxAmountMinor < 0 {
		return fmt.Errorf("%w: max_amount_minor must be non-negative", ErrInvalidFareTaxFeeRule)
	}
	switch r.TaxableBase {
	case FareTaxableBaseSubtotal, FareTaxableBaseBase, FareTaxableBaseDistance, FareTaxableBaseTime:
	default:
		return fmt.Errorf("%w: unsupported taxable_base %q", ErrInvalidFareTaxFeeRule, r.TaxableBase)
	}
	if r.RoundingMode != FareRoundingHalfUp {
		return fmt.Errorf("%w: unsupported rounding_mode %q (only half_up is supported)", ErrInvalidFareTaxFeeRule, r.RoundingMode)
	}
	if r.EffectiveFrom.IsZero() {
		return fmt.Errorf("%w: effective_from is required", ErrInvalidFareTaxFeeRule)
	}
	if r.EffectiveTo != nil && !r.EffectiveTo.After(r.EffectiveFrom) {
		return fmt.Errorf("%w: effective_to must be after effective_from", ErrInvalidFareTaxFeeRule)
	}
	return nil
}

// FareRuleEffectiveAt reports whether a rule's effective window covers at
// ([effective_from, effective_to)).
func FareRuleEffectiveAt(r FareTaxFeeRule, at time.Time) bool {
	if r.EffectiveFrom.After(at) {
		return false
	}
	if r.EffectiveTo != nil && !r.EffectiveTo.After(at) {
		return false
	}
	return true
}

func taxableBaseFor(in FareTaxFeeInput, base string) (int64, error) {
	switch base {
	case FareTaxableBaseSubtotal:
		return in.SubtotalMinor, nil
	case FareTaxableBaseBase:
		return in.BaseMinor, nil
	case FareTaxableBaseDistance:
		return in.DistanceMinor, nil
	case FareTaxableBaseTime:
		return in.TimeMinor, nil
	default:
		return 0, fmt.Errorf("%w: unsupported taxable_base %q", ErrInvalidFareTaxFeeRule, base)
	}
}

// EvaluateFareTaxFees evaluates the supplied (already active or booked) rules
// over an integer-minor tariff subtotal. Every rule is rounded once, half-up,
// on its integer taxable base; caps apply after rounding; the total is exact
// integer addition/subtraction with no second rounding. Rules are evaluated in
// deterministic (code, id) order so line items and totals are reproducible.
func EvaluateFareTaxFees(in FareTaxFeeInput) (FareBreakdown, error) {
	currency, err := CanonicalCurrency(in.Currency)
	if err != nil {
		return FareBreakdown{}, err
	}
	exp, err := CurrencyMinorUnitExponent(currency)
	if err != nil {
		return FareBreakdown{}, err
	}
	if in.BaseMinor < 0 || in.DistanceMinor < 0 || in.TimeMinor < 0 || in.SubtotalMinor < 0 ||
		in.DiscountMinor < 0 || in.TipMinor < 0 {
		return FareBreakdown{}, fmt.Errorf("%w: negative fare component", ErrInvalidMoneyAmount)
	}
	if in.BaseMinor+in.DistanceMinor+in.TimeMinor != in.SubtotalMinor {
		return FareBreakdown{}, fmt.Errorf("%w: components %d+%d+%d != subtotal %d",
			ErrFareBreakdownMismatch, in.BaseMinor, in.DistanceMinor, in.TimeMinor, in.SubtotalMinor)
	}

	rules := append([]FareTaxFeeRule(nil), in.Rules...)
	sort.SliceStable(rules, func(i, j int) bool {
		if rules[i].Code != rules[j].Code {
			return rules[i].Code < rules[j].Code
		}
		return rules[i].ID < rules[j].ID
	})

	b := FareBreakdown{
		Currency:          currency,
		MinorUnitExponent: exp,
		BaseFareMinor:     in.BaseMinor,
		DistanceFareMinor: in.DistanceMinor,
		TimeFareMinor:     in.TimeMinor,
		SubtotalMinor:     in.SubtotalMinor,
		DiscountMinor:     in.DiscountMinor,
		TipMinor:          in.TipMinor,
		Lines:             make([]FareChargeLine, 0, len(rules)),
	}
	if b.Lines == nil {
		b.Lines = []FareChargeLine{}
	}

	for i := range rules {
		r := &rules[i]
		if verr := ValidateFareTaxFeeRule(r); verr != nil {
			return FareBreakdown{}, verr
		}
		ruleCurrency, cerr := CanonicalCurrency(r.Currency)
		if cerr != nil {
			return FareBreakdown{}, fmt.Errorf("%w: rule %q: %v", ErrFareCurrencyMismatch, r.Code, cerr)
		}
		if ruleCurrency != currency {
			return FareBreakdown{}, fmt.Errorf("%w: rule %q currency %s != fare currency %s",
				ErrFareCurrencyMismatch, r.Code, ruleCurrency, currency)
		}
		if strings.TrimSpace(in.RegionID) != "" && r.RegionID != in.RegionID {
			return FareBreakdown{}, fmt.Errorf("%w: rule %q region %q != fare region %q",
				ErrFareTaxFeeRegionMismatch, r.Code, r.RegionID, in.RegionID)
		}

		base, berr := taxableBaseFor(in, r.TaxableBase)
		if berr != nil {
			return FareBreakdown{}, berr
		}
		var amount int64
		if r.Kind == FareChargeKindTax && r.Inclusive && r.RateType == FareRateTypePercentageBps {
			// Inclusive tax is already contained in the taxable base; EXTRACT
			// it (base × bps / (10000 + bps), half-up) instead of adding it.
			amount, err = ExtractInclusiveBpsHalfUp(base, r.RateBps)
			if err != nil {
				return FareBreakdown{}, err
			}
		} else {
			switch r.RateType {
			case FareRateTypePercentageBps:
				amount, err = ApplyBpsHalfUp(base, r.RateBps)
				if err != nil {
					return FareBreakdown{}, err
				}
			case FareRateTypeFixedMinor:
				amount = r.FixedMinor
			default:
				return FareBreakdown{}, fmt.Errorf("%w: unsupported rate_type %q", ErrInvalidFareTaxFeeRule, r.RateType)
			}
		}
		if r.MaxAmountMinor > 0 && amount > r.MaxAmountMinor {
			amount = r.MaxAmountMinor
		}
		if r.Kind == FareChargeKindTax && r.Inclusive && amount > base {
			// An inclusive tax can never extract more than the base it is
			// contained in (especially for fixed-amount inclusive rules).
			amount = base
		}

		switch r.Kind {
		case FareChargeKindTax:
			b.TaxMinor += amount
			if r.Inclusive {
				b.TaxIncludedMinor += amount
			} else {
				b.TaxAddedMinor += amount
			}
		case FareChargeKindFee:
			b.FeesMinor += amount
		}
		b.Lines = append(b.Lines, FareChargeLine{
			RuleID:       r.ID,
			Code:         r.Code,
			Name:         r.Name,
			Kind:         r.Kind,
			Jurisdiction: r.Jurisdiction,
			Currency:     currency,
			RateType:     r.RateType,
			RateBps:      r.RateBps,
			FixedMinor:   r.FixedMinor,
			TaxableBase:  r.TaxableBase,
			Inclusive:    r.Inclusive,
			RoundingMode: r.RoundingMode,
			AmountMinor:  amount,
		})
	}

	// Total is exact integer arithmetic over already-rounded components; the
	// inclusive tax extracted from the subtotal is NOT added again.
	if in.DiscountMinor > b.SubtotalMinor+b.TaxAddedMinor+b.FeesMinor {
		return FareBreakdown{}, fmt.Errorf("%w: discount %d exceeds charged subtotal %d",
			ErrFareBreakdownMismatch, in.DiscountMinor, b.SubtotalMinor+b.TaxAddedMinor+b.FeesMinor)
	}
	b.TotalMinor = b.SubtotalMinor + b.TaxAddedMinor + b.FeesMinor - b.DiscountMinor
	b.GrandTotalMinor = b.TotalMinor + b.TipMinor
	if err := ReconcileFareBreakdown(&b); err != nil {
		return FareBreakdown{}, err
	}
	return b, nil
}

// ReconcileFareBreakdown verifies every integer-minor invariant of a breakdown
// (component sum, tax split, total equation, tip/grand total, line sums and
// currency precision). It returns ErrFareBreakdownMismatch on any drift.
func ReconcileFareBreakdown(b *FareBreakdown) error {
	if b == nil {
		return fmt.Errorf("%w: nil breakdown", ErrFareBreakdownMismatch)
	}
	exp, err := CurrencyMinorUnitExponent(b.Currency)
	if err != nil {
		return err
	}
	if b.MinorUnitExponent != exp {
		return fmt.Errorf("%w: currency %s exponent %d != declared %d",
			ErrFareBreakdownMismatch, b.Currency, b.MinorUnitExponent, exp)
	}
	if b.BaseFareMinor < 0 || b.DistanceFareMinor < 0 || b.TimeFareMinor < 0 ||
		b.SubtotalMinor < 0 || b.TaxMinor < 0 || b.TaxAddedMinor < 0 ||
		b.TaxIncludedMinor < 0 || b.FeesMinor < 0 || b.DiscountMinor < 0 ||
		b.TotalMinor < 0 || b.TipMinor < 0 || b.GrandTotalMinor < 0 {
		return fmt.Errorf("%w: negative breakdown component", ErrFareBreakdownMismatch)
	}
	if b.BaseFareMinor+b.DistanceFareMinor+b.TimeFareMinor != b.SubtotalMinor {
		return fmt.Errorf("%w: base %d + distance %d + time %d != subtotal %d",
			ErrFareBreakdownMismatch, b.BaseFareMinor, b.DistanceFareMinor, b.TimeFareMinor, b.SubtotalMinor)
	}
	if b.TaxAddedMinor+b.TaxIncludedMinor != b.TaxMinor {
		return fmt.Errorf("%w: tax added %d + included %d != tax %d",
			ErrFareBreakdownMismatch, b.TaxAddedMinor, b.TaxIncludedMinor, b.TaxMinor)
	}
	if b.SubtotalMinor+b.TaxAddedMinor+b.FeesMinor-b.DiscountMinor != b.TotalMinor {
		return fmt.Errorf("%w: subtotal %d + tax_added %d + fees %d - discount %d != total %d",
			ErrFareBreakdownMismatch, b.SubtotalMinor, b.TaxAddedMinor, b.FeesMinor, b.DiscountMinor, b.TotalMinor)
	}
	if b.TotalMinor+b.TipMinor != b.GrandTotalMinor {
		return fmt.Errorf("%w: total %d + tip %d != grand total %d",
			ErrFareBreakdownMismatch, b.TotalMinor, b.TipMinor, b.GrandTotalMinor)
	}
	var taxLines, feeLines int64
	for _, line := range b.Lines {
		if line.AmountMinor < 0 {
			return fmt.Errorf("%w: negative line amount", ErrFareBreakdownMismatch)
		}
		if line.Currency != b.Currency {
			return fmt.Errorf("%w: line %q currency %s != breakdown currency %s",
				ErrFareBreakdownMismatch, line.Code, line.Currency, b.Currency)
		}
		switch line.Kind {
		case FareChargeKindTax:
			taxLines += line.AmountMinor
		case FareChargeKindFee:
			feeLines += line.AmountMinor
		default:
			return fmt.Errorf("%w: line %q unsupported kind %q", ErrFareBreakdownMismatch, line.Code, line.Kind)
		}
	}
	if taxLines != b.TaxMinor || feeLines != b.FeesMinor {
		return fmt.Errorf("%w: lines tax %d/fee %d != breakdown tax %d/fee %d",
			ErrFareBreakdownMismatch, taxLines, feeLines, b.TaxMinor, b.FeesMinor)
	}
	return nil
}
