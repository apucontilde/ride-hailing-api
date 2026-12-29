package service

import (
	"context"
	"errors"
	"testing"
	"time"

	"ride-hailing-api/internal/model"
	"ride-hailing-api/internal/repository"
)

func promotionDiscountBreakdown(t *testing.T, discount int64) model.FareBreakdown {
	t.Helper()
	from := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	b, err := model.EvaluateFareTaxFees(model.FareTaxFeeInput{
		RegionID: "cr-sj", Currency: "USD",
		SubtotalMinor: 1628, BaseMinor: 500, DistanceMinor: 750, TimeMinor: 378,
		DiscountMinor: 0,
		Rules: []model.FareTaxFeeRule{{
			ID: "rule-tax", RegionID: "cr-sj", Code: "tax", Kind: model.FareChargeKindTax,
			Currency: "USD", RateType: model.FareRateTypePercentageBps, RateBps: 1000,
			TaxableBase: model.FareTaxableBaseSubtotal, RoundingMode: model.FareRoundingHalfUp,
			EffectiveFrom: from,
		}, {
			ID: "rule-fee", RegionID: "cr-sj", Code: "fee", Kind: model.FareChargeKindFee,
			Currency: "USD", RateType: model.FareRateTypeFixedMinor, FixedMinor: 50,
			TaxableBase: model.FareTaxableBaseSubtotal, RoundingMode: model.FareRoundingHalfUp,
			EffectiveFrom: from,
		}},
	})
	if err != nil {
		t.Fatalf("fixture EvaluateFareTaxFees: %v", err)
	}
	return b
}

func TestApplyFareDiscountReconcilesClampsAndRejectsNegative(t *testing.T) {
	base := promotionDiscountBreakdown(t, 0)
	if base.SubtotalMinor != 1628 || base.TaxAddedMinor != 163 || base.FeesMinor != 50 || base.TotalMinor != 1841 {
		t.Fatalf("fixture = %+v, want subtotal 1628 tax 163 fees 50 total 1841", base)
	}
	applied, err := applyFareDiscount(base, 300)
	if err != nil {
		t.Fatalf("applyFareDiscount: %v", err)
	}
	if applied.DiscountMinor != 300 || applied.TotalMinor != 1541 || applied.GrandTotalMinor != 1541 {
		t.Fatalf("applied = %+v, want discount 300 total/grand 1541", applied)
	}
	if recErr := model.ReconcileFareBreakdown(&applied); recErr != nil {
		t.Fatalf("applied breakdown does not reconcile: %v", recErr)
	}

	// Discount above the chargeable amount is clamped to zero total, never
	// negative; the recorded discount is the exact applied integer.
	clamped, err := applyFareDiscount(base, 999999)
	if err != nil {
		t.Fatalf("clamped applyFareDiscount: %v", err)
	}
	if clamped.DiscountMinor != 1841 || clamped.TotalMinor != 0 || clamped.GrandTotalMinor != 0 {
		t.Fatalf("clamped = %+v, want discount 1841 total 0", clamped)
	}

	if _, err := applyFareDiscount(base, -1); !errors.Is(err, model.ErrInvalidMoneyAmount) {
		t.Fatalf("negative discount error = %v, want ErrInvalidMoneyAmount", err)
	}
}

func TestBuildFareBreakdownWithDiscountKeepsExactDiscountInTotal(t *testing.T) {
	b, err := buildFareBreakdownWithDiscount("cr-sj", "USD", nil,
		500, 750, 378, 1.0, 250)
	if err != nil {
		t.Fatalf("buildFareBreakdownWithDiscount: %v", err)
	}
	if b.SubtotalMinor != 1628 || b.DiscountMinor != 250 || b.TotalMinor != 1378 {
		t.Fatalf("breakdown = %+v, want subtotal 1628 discount 250 total 1378", b)
	}
	if b.BaseFareMinor+b.DistanceFareMinor+b.TimeFareMinor != b.SubtotalMinor {
		t.Fatalf("components do not sum to subtotal: %+v", b)
	}
	if b.SubtotalMinor+b.TaxAddedMinor+b.FeesMinor-b.DiscountMinor != b.TotalMinor {
		t.Fatalf("total does not reconcile: %+v", b)
	}
}

func TestRecomputeActualFarePreservesBookedPromotionDiscount(t *testing.T) {
	fares := newFakeFareRepo()
	cardID := fares.rates["cr-sj|sedan"].ID
	// Book a ride at 10 km / 10 min: subtotal 2500c; redeemed discount 500c.
	fares.breakdowns["ride-promo"] = &model.RideFareBreakdown{
		RideID: "ride-promo",
		Breakdown: model.FareBreakdown{
			Currency: "USD", MinorUnitExponent: 2,
			BaseFareMinor: 500, DistanceFareMinor: 1500, TimeFareMinor: 500,
			SubtotalMinor: 2500, DiscountMinor: 500, TotalMinor: 2000, GrandTotalMinor: 2000,
			Lines: []model.FareChargeLine{},
		},
		Rules: []model.FareTaxFeeRule{},
	}
	svc := NewFareService(nil, nil, fares, testFareConfig())
	ride := actualRide(cardID, 10000, 600, 1.0)
	ride.ID = "ride-promo"
	est, err := svc.RecomputeActualFare(ride)
	if err != nil {
		t.Fatalf("RecomputeActualFare: %v", err)
	}
	if est == nil {
		t.Fatal("expected recompute, got nil fallback")
	}
	if est.Breakdown.DiscountMinor != 500 {
		t.Fatalf("discount = %d, want booked 500", est.Breakdown.DiscountMinor)
	}
	if est.Breakdown.TotalMinor != 2000 || est.Total != 20.0 {
		t.Fatalf("total minor=%d major=%v, want 2000/20.00", est.Breakdown.TotalMinor, est.Total)
	}
	if recErr := model.ReconcileFareBreakdown(&est.Breakdown); recErr != nil {
		t.Fatalf("recomputed breakdown does not reconcile: %v", recErr)
	}

	// An actual below the booked discount keeps the discount snapshot but caps
	// it at the chargeable total so the final charge can never go negative.
	shortRide := actualRide(cardID, 0, 0, 1.0) // base-only 500c, equal to the booked discount
	shortRide.ID = "ride-promo"
	short, err := svc.RecomputeActualFare(shortRide)
	if err != nil {
		t.Fatalf("short RecomputeActualFare: %v", err)
	}
	if short == nil || short.Breakdown.TotalMinor != 0 {
		t.Fatalf("short recompute = %+v, want zero total", short)
	}
	if short.Breakdown.DiscountMinor != short.Breakdown.SubtotalMinor {
		t.Fatalf("short discount = %d, want clamped to subtotal %d",
			short.Breakdown.DiscountMinor, short.Breakdown.SubtotalMinor)
	}
}

func TestPersistFallbackRideDiscountFailsClosedWithoutStoredBreakdown(t *testing.T) {
	fares := newFakeFareRepo()
	svc := NewPromotionService(nil, fares)
	ride := &model.Ride{
		ID:              "legacy-promo-ride",
		TotalFare:       12.5,
		BaseFare:        5,
		DistanceFare:    5,
		TimeFare:        2.5,
		SurgeMultiplier: 1,
	}
	if _, err := svc.persistFallbackRideDiscount(context.Background(), ride, "USD", 500); !errors.Is(err, model.ErrFareBreakdownMismatch) {
		t.Fatalf("persistFallbackRideDiscount error = %v, want ErrFareBreakdownMismatch (no zero-tax/fee synthesis)", err)
	}
	if _, err := fares.GetRideFareBreakdown(ride.ID); !errors.Is(err, repository.ErrNotFound) {
		t.Fatalf("unexpected persisted breakdown for legacy ride: %v", err)
	}
}

func TestPersistFallbackRideDiscountAppliesToStoredBreakdown(t *testing.T) {
	fares := newFakeFareRepo()
	svc := NewPromotionService(nil, fares)
	fares.breakdowns["promo-ride"] = &model.RideFareBreakdown{
		RideID: "promo-ride",
		Breakdown: model.FareBreakdown{
			Currency: "USD", MinorUnitExponent: 2,
			BaseFareMinor: 500, DistanceFareMinor: 500, TimeFareMinor: 250,
			SubtotalMinor: 1250, TotalMinor: 1250, GrandTotalMinor: 1250,
			Lines: []model.FareChargeLine{},
		},
		Rules: []model.FareTaxFeeRule{},
	}
	ride := &model.Ride{ID: "promo-ride", TotalFare: 12.5}
	applied, err := svc.persistFallbackRideDiscount(context.Background(), ride, "USD", 500)
	if err != nil {
		t.Fatalf("persistFallbackRideDiscount: %v", err)
	}
	if applied == nil || applied.DiscountMinor != 500 || applied.TotalMinor != 750 || applied.SubtotalMinor != 1250 {
		t.Fatalf("applied = %+v, want subtotal 1250 discount 500 total 750", applied)
	}
	stored, err := fares.GetRideFareBreakdown(ride.ID)
	if err != nil {
		t.Fatalf("stored breakdown not persisted: %v", err)
	}
	if stored.Breakdown.DiscountMinor != 500 || stored.Breakdown.TotalMinor != 750 {
		t.Fatalf("stored = %+v, want discount 500 total 750", stored.Breakdown)
	}
	if err := model.ReconcileFareBreakdown(&stored.Breakdown); err != nil {
		t.Fatalf("stored breakdown does not reconcile: %v", err)
	}
}

func TestPersistFallbackRideDiscountPreservesBookedTaxFeeRulesAndRejectsCurrencyMismatch(t *testing.T) {
	fares := newFakeFareRepo()
	svc := NewPromotionService(nil, fares)
	base := promotionDiscountBreakdown(t, 0)
	fares.breakdowns["taxed-promo-ride"] = &model.RideFareBreakdown{
		RideID:    "taxed-promo-ride",
		Breakdown: base,
		Rules:     []model.FareTaxFeeRule{{ID: "rule-tax", Code: "tax", Kind: model.FareChargeKindTax, Currency: "USD"}},
	}
	ride := &model.Ride{ID: "taxed-promo-ride", TotalFare: 18.41}
	applied, err := svc.persistFallbackRideDiscount(context.Background(), ride, "USD", 300)
	if err != nil {
		t.Fatalf("persistFallbackRideDiscount: %v", err)
	}
	if applied.DiscountMinor != 300 || applied.TotalMinor != 1541 || applied.SubtotalMinor != 1628 ||
		applied.TaxAddedMinor != 163 || applied.FeesMinor != 50 {
		t.Fatalf("applied = %+v, want taxed breakdown minus 300", applied)
	}
	stored, err := fares.GetRideFareBreakdown("taxed-promo-ride")
	if err != nil {
		t.Fatalf("load stored: %v", err)
	}
	if len(stored.Rules) != 1 || stored.Rules[0].ID != "rule-tax" {
		t.Fatalf("stored rules = %+v, want booked rule preserved", stored.Rules)
	}
	if _, err := svc.persistFallbackRideDiscount(context.Background(), ride, "EUR", 100); !errors.Is(err, model.ErrFareCurrencyMismatch) {
		t.Fatalf("currency mismatch error = %v, want ErrFareCurrencyMismatch", err)
	}
}
