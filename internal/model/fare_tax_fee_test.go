package model

import (
	"errors"
	"testing"
	"time"
)

func testRule(code, kind string, from time.Time) FareTaxFeeRule {
	return FareTaxFeeRule{
		ID:            "rule-" + code,
		RegionID:      "cr-sj",
		Code:          code,
		Name:          code,
		Kind:          kind,
		Jurisdiction:  "CR",
		Currency:      "USD",
		RateType:      FareRateTypePercentageBps,
		RateBps:       0,
		TaxableBase:   FareTaxableBaseSubtotal,
		RoundingMode:  FareRoundingHalfUp,
		EffectiveFrom: from,
	}
}

func baseInput(rules ...FareTaxFeeRule) FareTaxFeeInput {
	return FareTaxFeeInput{
		RegionID:      "cr-sj",
		Currency:      "USD",
		SubtotalMinor: 5000,
		BaseMinor:     500,
		DistanceMinor: 3000,
		TimeMinor:     1500,
		Rules:         rules,
	}
}

func TestEvaluateFareTaxFees_ExclusiveTaxAndFixedFee(t *testing.T) {
	from := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	tax := testRule("vat", FareChargeKindTax, from)
	tax.RateBps = 1300 // 13% of 5000 = 650
	fee := testRule("platform_fee", FareChargeKindFee, from)
	fee.RateType = FareRateTypeFixedMinor
	fee.FixedMinor = 250

	b, err := EvaluateFareTaxFees(baseInput(tax, fee))
	if err != nil {
		t.Fatalf("EvaluateFareTaxFees: %v", err)
	}
	if b.SubtotalMinor != 5000 || b.TaxAddedMinor != 650 || b.TaxIncludedMinor != 0 ||
		b.TaxMinor != 650 || b.FeesMinor != 250 || b.TotalMinor != 5900 {
		t.Errorf("breakdown = %+v, want subtotal 5000 tax_added 650 tax_included 0 fees 250 total 5900", b)
	}
	if b.GrandTotalMinor != b.TotalMinor || b.MinorUnitExponent != 2 || b.Currency != "USD" {
		t.Errorf("grand/exponent/currency = %d/%d/%s", b.GrandTotalMinor, b.MinorUnitExponent, b.Currency)
	}
	if len(b.Lines) != 2 {
		t.Fatalf("lines = %d, want 2", len(b.Lines))
	}
	if b.Lines[0].Code != "platform_fee" || b.Lines[1].Code != "vat" {
		t.Errorf("lines order = %q,%q, want deterministic code order", b.Lines[0].Code, b.Lines[1].Code)
	}
}

func TestEvaluateFareTaxFees_ZeroRate(t *testing.T) {
	from := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	tax := testRule("zero", FareChargeKindTax, from)
	b, err := EvaluateFareTaxFees(baseInput(tax))
	if err != nil {
		t.Fatalf("zero-rate: %v", err)
	}
	if b.TaxMinor != 0 || b.TaxAddedMinor != 0 || b.TotalMinor != 5000 {
		t.Errorf("zero-rate breakdown = %+v, want zero tax and unchanged total", b)
	}
	if len(b.Lines) != 1 || b.Lines[0].AmountMinor != 0 {
		t.Errorf("zero-rate lines = %+v, want one zero line", b.Lines)
	}
}

func TestEvaluateFareTaxFees_TaxInclusiveNotDoubleCounted(t *testing.T) {
	from := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	in := baseInput()
	in.SubtotalMinor = 11000
	in.BaseMinor = 1000
	in.DistanceMinor = 6000
	in.TimeMinor = 4000
	tax := testRule("vat_inclusive", FareChargeKindTax, from)
	tax.RateBps = 1000
	tax.Inclusive = true
	in.Rules = []FareTaxFeeRule{tax}

	b, err := EvaluateFareTaxFees(in)
	if err != nil {
		t.Fatalf("inclusive: %v", err)
	}
	if b.TaxIncludedMinor != 1000 || b.TaxAddedMinor != 0 || b.TaxMinor != 1000 {
		t.Errorf("inclusive tax = %+v, want extracted 1000 with added 0", b)
	}
	if b.TotalMinor != 11000 {
		t.Errorf("inclusive total = %d, want 11000 (tax already inside subtotal, not added)", b.TotalMinor)
	}
	if len(b.Lines) != 1 || !b.Lines[0].Inclusive || b.Lines[0].AmountMinor != 1000 {
		t.Errorf("inclusive line = %+v", b.Lines)
	}

	// Fractional extraction rounds half-up once: 1000 * 10% / 110% = 90.909 -> 91.
	in.SubtotalMinor = 1000
	in.BaseMinor = 100
	in.DistanceMinor = 500
	in.TimeMinor = 400
	b, err = EvaluateFareTaxFees(in)
	if err != nil {
		t.Fatalf("inclusive fractional: %v", err)
	}
	if b.TaxIncludedMinor != 91 || b.TotalMinor != 1000 {
		t.Errorf("inclusive fractional = tax %d total %d, want 91/1000", b.TaxIncludedMinor, b.TotalMinor)
	}

	// Include an exclusive fee alongside an inclusive tax: only the fee is
	// added to the total.
	fee := testRule("fee", FareChargeKindFee, from)
	fee.RateType = FareRateTypeFixedMinor
	fee.FixedMinor = 25
	in.Rules = []FareTaxFeeRule{tax, fee}
	b, err = EvaluateFareTaxFees(in)
	if err != nil {
		t.Fatalf("inclusive + fee: %v", err)
	}
	if b.TotalMinor != 1025 || b.FeesMinor != 25 || b.TaxIncludedMinor != 91 {
		t.Errorf("inclusive+fee breakdown = %+v, want total 1025 fee 25 tax_included 91", b)
	}
}

func TestEvaluateFareTaxFees_TaxableBases(t *testing.T) {
	from := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	cases := []struct {
		name       string
		base       string
		wantAmount int64
	}{
		{"subtotal", FareTaxableBaseSubtotal, 500}, // 10% of 5000
		{"base", FareTaxableBaseBase, 50},          // 10% of 500
		{"distance", FareTaxableBaseDistance, 300}, // 10% of 3000
		{"time", FareTaxableBaseTime, 150},         // 10% of 1500
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			tax := testRule("t", FareChargeKindTax, from)
			tax.RateBps = 1000
			tax.TaxableBase = tc.base
			b, err := EvaluateFareTaxFees(baseInput(tax))
			if err != nil {
				t.Fatalf("EvaluateFareTaxFees: %v", err)
			}
			if b.TaxMinor != tc.wantAmount {
				t.Errorf("tax on %s = %d, want %d", tc.base, b.TaxMinor, tc.wantAmount)
			}
		})
	}
}

func TestEvaluateFareTaxFees_CapsAndRoundingBoundaries(t *testing.T) {
	from := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)

	t.Run("percentage cap applies after single half-up rounding", func(t *testing.T) {
		fee := testRule("capped", FareChargeKindFee, from)
		fee.RateBps = 1000 // 500 on 5000
		fee.MaxAmountMinor = 200
		b, err := EvaluateFareTaxFees(baseInput(fee))
		if err != nil {
			t.Fatalf("cap: %v", err)
		}
		if b.FeesMinor != 200 || b.TotalMinor != 5200 {
			t.Errorf("capped fee = %d total %d, want 200/5200", b.FeesMinor, b.TotalMinor)
		}
	})

	t.Run("sub-cent boundaries round half-up once per component", func(t *testing.T) {
		in := FareTaxFeeInput{
			RegionID: "cr-sj", Currency: "USD",
			SubtotalMinor: 101, BaseMinor: 101,
		}
		fee := testRule("half", FareChargeKindFee, from)
		fee.RateBps = 5000 // 101 * 50% = 50.5 -> 51
		b, err := EvaluateFareTaxFees(func() FareTaxFeeInput { in.Rules = []FareTaxFeeRule{fee}; return in }())
		if err != nil {
			t.Fatalf("half boundary: %v", err)
		}
		if b.FeesMinor != 51 || b.TotalMinor != 152 {
			t.Errorf("half-up fee = %d total %d, want 51/152", b.FeesMinor, b.TotalMinor)
		}

		// Two independent 5% rules on 101 each compute 5.05 -> 5; combined tax
		// is 10 (each component rounded once, no combined re-rounding).
		r1 := testRule("t1", FareChargeKindTax, from)
		r1.RateBps = 500
		r2 := testRule("t2", FareChargeKindTax, from)
		r2.RateBps = 500
		in.Rules = []FareTaxFeeRule{r1, r2}
		b, err = EvaluateFareTaxFees(in)
		if err != nil {
			t.Fatalf("two rules: %v", err)
		}
		if b.TaxMinor != 10 || b.TotalMinor != 111 {
			t.Errorf("two 5%% rules on 101 = tax %d total %d, want 10/111", b.TaxMinor, b.TotalMinor)
		}
	})

	t.Run("inclusive fixed tax cannot exceed its base", func(t *testing.T) {
		in := FareTaxFeeInput{
			RegionID: "cr-sj", Currency: "USD",
			SubtotalMinor: 100, BaseMinor: 100,
		}
		tax := testRule("flat_inclusive", FareChargeKindTax, from)
		tax.RateType = FareRateTypeFixedMinor
		tax.FixedMinor = 999
		tax.Inclusive = true
		in.Rules = []FareTaxFeeRule{tax}
		b, err := EvaluateFareTaxFees(in)
		if err != nil {
			t.Fatalf("inclusive cap: %v", err)
		}
		if b.TaxIncludedMinor != 100 || b.TotalMinor != 100 {
			t.Errorf("inclusive fixed cap = tax %d total %d, want 100/100", b.TaxIncludedMinor, b.TotalMinor)
		}
	})
}

func TestEvaluateFareTaxFees_NonTwoDecimalCurrencies(t *testing.T) {
	from := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)

	t.Run("JPY zero-decimal", func(t *testing.T) {
		tax := testRule("jpy_tax", FareChargeKindTax, from)
		tax.RegionID = "jp"
		tax.Currency = "JPY"
		tax.RateBps = 1000 // 10% of ¥500 = ¥50
		fee := testRule("jpy_fee", FareChargeKindFee, from)
		fee.RegionID = "jp"
		fee.Currency = "JPY"
		fee.RateType = FareRateTypeFixedMinor
		fee.FixedMinor = 100
		b, err := EvaluateFareTaxFees(FareTaxFeeInput{
			RegionID: "jp", Currency: "JPY",
			SubtotalMinor: 500, BaseMinor: 100, DistanceMinor: 300, TimeMinor: 100,
			Rules: []FareTaxFeeRule{tax, fee},
		})
		if err != nil {
			t.Fatalf("JPY: %v", err)
		}
		if b.MinorUnitExponent != 0 || b.TaxMinor != 50 || b.FeesMinor != 100 || b.TotalMinor != 650 {
			t.Errorf("JPY breakdown = %+v, want exp 0 tax 50 fee 100 total 650", b)
		}
	})

	t.Run("KWD three-decimal", func(t *testing.T) {
		tax := testRule("kwd_tax", FareChargeKindTax, from)
		tax.RegionID = "kw"
		tax.Currency = "KWD"
		tax.RateBps = 125 // 1.25% of 1234 fils = 15.425 -> 15
		b, err := EvaluateFareTaxFees(FareTaxFeeInput{
			RegionID: "kw", Currency: "KWD",
			SubtotalMinor: 1234, BaseMinor: 234, DistanceMinor: 600, TimeMinor: 400,
			Rules: []FareTaxFeeRule{tax},
		})
		if err != nil {
			t.Fatalf("KWD: %v", err)
		}
		if b.MinorUnitExponent != 3 || b.TaxMinor != 15 || b.TotalMinor != 1249 {
			t.Errorf("KWD breakdown = %+v, want exp 3 tax 15 total 1249", b)
		}
	})
}

func TestEvaluateFareTaxFees_RejectsUnsupportedAndMismatches(t *testing.T) {
	from := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)

	t.Run("unsupported fare currency", func(t *testing.T) {
		in := baseInput()
		in.Currency = "XYZ"
		if _, err := EvaluateFareTaxFees(in); !errors.Is(err, ErrUnsupportedCurrency) {
			t.Fatalf("error = %v, want ErrUnsupportedCurrency", err)
		}
	})

	t.Run("cross-currency rule", func(t *testing.T) {
		tax := testRule("eur_tax", FareChargeKindTax, from)
		tax.Currency = "EUR"
		tax.RateBps = 1000
		if _, err := EvaluateFareTaxFees(baseInput(tax)); !errors.Is(err, ErrFareCurrencyMismatch) {
			t.Fatalf("error = %v, want ErrFareCurrencyMismatch", err)
		}
	})

	t.Run("region mismatch", func(t *testing.T) {
		tax := testRule("other_region", FareChargeKindTax, from)
		tax.RegionID = "cr-lc"
		tax.RateBps = 1000
		if _, err := EvaluateFareTaxFees(baseInput(tax)); !errors.Is(err, ErrFareTaxFeeRegionMismatch) {
			t.Fatalf("error = %v, want ErrFareTaxFeeRegionMismatch", err)
		}
	})

	t.Run("component sum mismatch", func(t *testing.T) {
		in := baseInput()
		in.TimeMinor = 1499
		if _, err := EvaluateFareTaxFees(in); !errors.Is(err, ErrFareBreakdownMismatch) {
			t.Fatalf("error = %v, want ErrFareBreakdownMismatch", err)
		}
	})

	t.Run("discount exceeds charge", func(t *testing.T) {
		in := baseInput()
		in.DiscountMinor = 5001
		if _, err := EvaluateFareTaxFees(in); !errors.Is(err, ErrFareBreakdownMismatch) {
			t.Fatalf("error = %v, want ErrFareBreakdownMismatch", err)
		}
	})
}

func TestValidateFareTaxFeeRule(t *testing.T) {
	from := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	to := from.Add(24 * time.Hour)

	valid := func() FareTaxFeeRule {
		r := testRule("ok", FareChargeKindTax, from)
		r.RateBps = 1000
		return r
	}
	if err := ValidateFareTaxFeeRule(func() *FareTaxFeeRule { r := valid(); return &r }()); err != nil {
		t.Fatalf("valid rule rejected: %v", err)
	}

	cases := []struct {
		name string
		mut  func(*FareTaxFeeRule)
	}{
		{"empty code", func(r *FareTaxFeeRule) { r.Code = " " }},
		{"empty region", func(r *FareTaxFeeRule) { r.RegionID = "" }},
		{"unsupported currency", func(r *FareTaxFeeRule) { r.Currency = "XYZ" }},
		{"bad kind", func(r *FareTaxFeeRule) { r.Kind = "surcharge" }},
		{"fee inclusive", func(r *FareTaxFeeRule) { r.Kind = FareChargeKindFee; r.Inclusive = true }},
		{"bps > 10000", func(r *FareTaxFeeRule) { r.RateBps = 10001 }},
		{"bps with fixed", func(r *FareTaxFeeRule) { r.FixedMinor = 1 }},
		{"fixed with bps", func(r *FareTaxFeeRule) { r.RateType = FareRateTypeFixedMinor }},
		{"negative fixed", func(r *FareTaxFeeRule) { r.RateType = FareRateTypeFixedMinor; r.RateBps = 0; r.FixedMinor = -1 }},
		{"negative cap", func(r *FareTaxFeeRule) { r.MaxAmountMinor = -1 }},
		{"bad taxable base", func(r *FareTaxFeeRule) { r.TaxableBase = "fees" }},
		{"bad rounding mode", func(r *FareTaxFeeRule) { r.RoundingMode = "bankers" }},
		{"zero effective_from", func(r *FareTaxFeeRule) { r.EffectiveFrom = time.Time{} }},
		{"effective_to before from", func(r *FareTaxFeeRule) { r.EffectiveFrom = to; r.EffectiveTo = &from }},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			r := valid()
			tc.mut(&r)
			if err := ValidateFareTaxFeeRule(&r); !errors.Is(err, ErrInvalidFareTaxFeeRule) {
				t.Errorf("error = %v, want ErrInvalidFareTaxFeeRule", err)
			}
		})
	}
	if err := ValidateFareTaxFeeRule(nil); !errors.Is(err, ErrInvalidFareTaxFeeRule) {
		t.Errorf("nil rule error = %v", err)
	}
}

func TestFareRuleEffectiveAtVersioningBoundaries(t *testing.T) {
	from := time.Date(2026, 2, 1, 0, 0, 0, 0, time.UTC)
	to := from.Add(10 * 24 * time.Hour)
	r := testRule("versioned", FareChargeKindTax, from)
	r.EffectiveTo = &to

	if FareRuleEffectiveAt(r, from.Add(-time.Nanosecond)) {
		t.Error("rule effective before effective_from")
	}
	if !FareRuleEffectiveAt(r, from) {
		t.Error("rule not effective at inclusive effective_from")
	}
	if !FareRuleEffectiveAt(r, to.Add(-time.Nanosecond)) {
		t.Error("rule not effective just before effective_to")
	}
	if FareRuleEffectiveAt(r, to) {
		t.Error("rule effective at exclusive effective_to")
	}
	r.EffectiveTo = nil
	if !FareRuleEffectiveAt(r, to.Add(365*24*time.Hour)) {
		t.Error("open-ended rule not effective after from")
	}
}

func TestReconcileFareBreakdownDetectsDrift(t *testing.T) {
	b := FareBreakdown{
		Currency: "USD", MinorUnitExponent: 2,
		BaseFareMinor: 100, DistanceFareMinor: 200, TimeFareMinor: 300,
		SubtotalMinor: 600,
		TaxMinor:      50, TaxAddedMinor: 50,
		FeesMinor: 25, TotalMinor: 675, GrandTotalMinor: 675,
		Lines: []FareChargeLine{
			{Code: "tax", Kind: FareChargeKindTax, Currency: "USD", AmountMinor: 50},
			{Code: "fee", Kind: FareChargeKindFee, Currency: "USD", AmountMinor: 25},
		},
	}
	if err := ReconcileFareBreakdown(&b); err != nil {
		t.Fatalf("valid breakdown rejected: %v", err)
	}
	bad := b
	bad.TotalMinor++
	if err := ReconcileFareBreakdown(&bad); !errors.Is(err, ErrFareBreakdownMismatch) {
		t.Errorf("total drift error = %v", err)
	}
	bad = b
	bad.MinorUnitExponent = 0
	if err := ReconcileFareBreakdown(&bad); !errors.Is(err, ErrFareBreakdownMismatch) {
		t.Errorf("exponent drift error = %v", err)
	}
	bad = b
	bad.Lines = append([]FareChargeLine(nil), b.Lines...)
	bad.Lines[0].Currency = "EUR"
	if err := ReconcileFareBreakdown(&bad); !errors.Is(err, ErrFareBreakdownMismatch) {
		t.Errorf("line currency drift error = %v", err)
	}
	if err := ReconcileFareBreakdown(nil); !errors.Is(err, ErrFareBreakdownMismatch) {
		t.Errorf("nil breakdown error = %v", err)
	}
}
