package service

import (
	"errors"
	"math"
	"testing"
	"time"

	"ride-hailing-api/internal/config"
	"ride-hailing-api/internal/model"
	"ride-hailing-api/internal/repository"
	"ride-hailing-api/internal/websocket"
)

func svcRule(code, kind, region, currency, rateType string, bps int, fixed int64, from time.Time) model.FareTaxFeeRule {
	return model.FareTaxFeeRule{
		ID:            "rule-" + region + "-" + code,
		RegionID:      region,
		Code:          code,
		Name:          code,
		Kind:          kind,
		Jurisdiction:  region,
		Currency:      currency,
		RateType:      rateType,
		RateBps:       bps,
		FixedMinor:    fixed,
		TaxableBase:   model.FareTaxableBaseSubtotal,
		RoundingMode:  model.FareRoundingHalfUp,
		EffectiveFrom: from,
	}
}

func TestFareService_TaxAndFeeRulesAppliedToEstimate(t *testing.T) {
	now := time.Date(2026, 12, 28, 12, 0, 0, 0, time.UTC)
	fares := newFakeFareRepo()
	tax := svcRule("vat", model.FareChargeKindTax, "cr-sj", "USD", model.FareRateTypePercentageBps, 1000, 0, now.Add(-time.Hour))
	fee := svcRule("platform_fee", model.FareChargeKindFee, "cr-sj", "USD", model.FareRateTypeFixedMinor, 0, 50, now.Add(-time.Hour))
	fares.setTaxFeeRules("cr-sj", tax, fee)
	svc := NewFareService(fixedRouteGeo(10), legacyNav(), fares, testFareConfig())
	svc.now = func() time.Time { return now }

	est, err := svc.CalculateEstimate(9.93, -84.08, 9.94, -84.07, "sedan")
	if err != nil {
		t.Fatalf("CalculateEstimate: %v", err)
	}
	// Tariff subtotal = round((500 + 750 + 454/60*50)) = 1628c.
	// 10% tax = 162.8 -> 163c; fixed fee = 50c; total = 1841c = $18.41.
	if est.Breakdown.SubtotalMinor != 1628 || est.Breakdown.TaxMinor != 163 ||
		est.Breakdown.FeesMinor != 50 || est.Breakdown.TotalMinor != 1841 {
		t.Errorf("breakdown = %+v, want subtotal 1628 tax 163 fees 50 total 1841", est.Breakdown)
	}
	if math.Abs(est.Total-18.41) > 1e-9 {
		t.Errorf("Total = %v, want 18.41 (derived once from integer minor 1841)", est.Total)
	}
	if len(est.Breakdown.Lines) != 2 || len(est.TaxFeeRules) != 2 {
		t.Errorf("lines/rules = %d/%d, want 2/2", len(est.Breakdown.Lines), len(est.TaxFeeRules))
	}
	if err := model.ReconcileFareBreakdown(&est.Breakdown); err != nil {
		t.Errorf("breakdown does not reconcile: %v", err)
	}
}

func TestFareService_InclusiveTaxNotAddedToTotal(t *testing.T) {
	now := time.Date(2026, 12, 28, 12, 0, 0, 0, time.UTC)
	fares := newFakeFareRepo()
	tax := svcRule("vat_inclusive", model.FareChargeKindTax, "cr-sj", "USD", model.FareRateTypePercentageBps, 1000, 0, now.Add(-time.Hour))
	tax.Inclusive = true
	fares.setTaxFeeRules("cr-sj", tax)
	svc := NewFareService(fixedRouteGeo(10), legacyNav(), fares, testFareConfig())
	svc.now = func() time.Time { return now }

	est, err := svc.CalculateEstimate(9.93, -84.08, 9.94, -84.07, "sedan")
	if err != nil {
		t.Fatalf("CalculateEstimate: %v", err)
	}
	// 1628 * 10% / 110% = 148 exactly; total stays 1628c = $16.28.
	if est.Breakdown.TaxIncludedMinor != 148 || est.Breakdown.TaxAddedMinor != 0 ||
		est.Breakdown.TaxMinor != 148 || est.Breakdown.TotalMinor != 1628 {
		t.Errorf("inclusive breakdown = %+v, want tax_included 148 tax_added 0 total 1628", est.Breakdown)
	}
	if math.Abs(est.Total-16.28) > 1e-9 {
		t.Errorf("Total = %v, want 16.28 (inclusive tax not double counted)", est.Total)
	}
}

func TestFareService_TaxFeeRulesEffectiveDateVersioning(t *testing.T) {
	now := time.Date(2026, 12, 28, 12, 0, 0, 0, time.UTC)
	fares := newFakeFareRepo()
	v1 := svcRule("vat", model.FareChargeKindTax, "cr-sj", "USD", model.FareRateTypePercentageBps, 500, 0, now.Add(-72*time.Hour))
	v1.ID = "vat-v1"
	end1 := now.Add(-24 * time.Hour)
	v1.EffectiveTo = &end1
	v2 := svcRule("vat", model.FareChargeKindTax, "cr-sj", "USD", model.FareRateTypePercentageBps, 1000, 0, now.Add(-24*time.Hour))
	v2.ID = "vat-v2"
	end2 := now.Add(24 * time.Hour)
	v2.EffectiveTo = &end2
	v3 := svcRule("vat", model.FareChargeKindTax, "cr-sj", "USD", model.FareRateTypePercentageBps, 2000, 0, now.Add(24*time.Hour))
	v3.ID = "vat-v3"
	fares.setTaxFeeRules("cr-sj", v1, v2, v3)

	svc := NewFareService(fixedRouteGeo(10), legacyNav(), fares, testFareConfig())
	svc.now = func() time.Time { return now }
	est, err := svc.CalculateEstimate(9.93, -84.08, 9.94, -84.07, "sedan")
	if err != nil {
		t.Fatalf("at now: %v", err)
	}
	if est.Breakdown.TaxMinor != 163 || len(est.TaxFeeRules) != 1 || est.TaxFeeRules[0].ID != "vat-v2" {
		t.Errorf("now applied tax/rules = %d/%+v, want v2 tax 163", est.Breakdown.TaxMinor, est.TaxFeeRules)
	}

	svc.now = func() time.Time { return now.Add(48 * time.Hour) }
	future, err := svc.CalculateEstimate(9.93, -84.08, 9.94, -84.07, "sedan")
	if err != nil {
		t.Fatalf("future: %v", err)
	}
	// 1628 * 20% = 325.6 -> 326.
	if future.Breakdown.TaxMinor != 326 || len(future.TaxFeeRules) != 1 || future.TaxFeeRules[0].ID != "vat-v3" {
		t.Errorf("future applied tax/rules = %d/%+v, want v3 tax 326", future.Breakdown.TaxMinor, future.TaxFeeRules)
	}

	svc.now = func() time.Time { return now.Add(-48 * time.Hour) }
	past, err := svc.CalculateEstimate(9.93, -84.08, 9.94, -84.07, "sedan")
	if err != nil {
		t.Fatalf("past: %v", err)
	}
	if past.Breakdown.TaxMinor != 81 || len(past.TaxFeeRules) != 1 || past.TaxFeeRules[0].ID != "vat-v1" {
		t.Errorf("past applied tax/rules = %d/%+v, want v1 tax 81", past.Breakdown.TaxMinor, past.TaxFeeRules)
	}
}

func TestFareService_NonTwoDecimalCurrencyPricing(t *testing.T) {
	now := time.Date(2026, 12, 28, 12, 0, 0, 0, time.UTC)

	t.Run("JPY zero decimal", func(t *testing.T) {
		fares := newFakeFareRepo()
		fares.addRegion("jp", "JPY", "Asia/Tokyo")
		fares.addRate("jp", "sedan", "JPY", 500, 150, 50)
		fares.defaultRegion = "jp"
		tax := svcRule("jtax", model.FareChargeKindTax, "jp", "JPY", model.FareRateTypePercentageBps, 1000, 0, now.Add(-time.Hour))
		fares.setTaxFeeRules("jp", tax)
		svc := NewFareService(fixedRouteGeo(10), NewNavigationService(&mockNavRepo{
			regionID: "jp",
			pathFunc: func(_, _, _, _ float64) ([]repository.RouteResult, error) {
				return []repository.RouteResult{
					{NodeID: 1, AggCost: 0},
					{NodeID: 2, AggCost: 5000},
				}, nil
			},
		}), fares, &config.Config{
			FareCurrency: "JPY", FareMaxMultiplier: 3.0,
		})
		svc.now = func() time.Time { return now }
		est, err := svc.CalculateEstimate(9.93, -84.08, 9.94, -84.07, "sedan")
		if err != nil {
			t.Fatalf("JPY estimate: %v", err)
		}
		// 500 + 750 + 378.333 = 1628 JPY; 10% tax = 163; total 1791 JPY.
		if est.Breakdown.MinorUnitExponent != 0 || est.Breakdown.SubtotalMinor != 1628 ||
			est.Breakdown.TaxMinor != 163 || est.Breakdown.TotalMinor != 1791 {
			t.Errorf("JPY breakdown = %+v, want exp 0 subtotal 1628 tax 163 total 1791", est.Breakdown)
		}
		if est.Total != 1791 || est.BaseFare != 500 {
			t.Errorf("JPY Total/BaseFare = %v/%v, want 1791/500 major(=minor)", est.Total, est.BaseFare)
		}
	})

	t.Run("KWD three decimal", func(t *testing.T) {
		fares := newFakeFareRepo()
		fares.addRegion("kw", "KWD", "Asia/Kuwait")
		fares.addRate("kw", "sedan", "KWD", 500, 150, 50)
		fares.defaultRegion = "kw"
		tax := svcRule("ktax", model.FareChargeKindTax, "kw", "KWD", model.FareRateTypePercentageBps, 125, 0, now.Add(-time.Hour))
		fares.setTaxFeeRules("kw", tax)
		svc := NewFareService(fixedRouteGeo(10), NewNavigationService(&mockNavRepo{
			regionID: "kw",
			pathFunc: func(_, _, _, _ float64) ([]repository.RouteResult, error) {
				return []repository.RouteResult{
					{NodeID: 1, AggCost: 0},
					{NodeID: 2, AggCost: 5000},
				}, nil
			},
		}), fares, &config.Config{
			FareCurrency: "KWD", FareMaxMultiplier: 3.0,
		})
		svc.now = func() time.Time { return now }
		est, err := svc.CalculateEstimate(9.93, -84.08, 9.94, -84.07, "sedan")
		if err != nil {
			t.Fatalf("KWD estimate: %v", err)
		}
		// 1628 fils; 1.25% = 20.35 -> 20; total 1648 fils = 1.648 KWD.
		if est.Breakdown.MinorUnitExponent != 3 || est.Breakdown.TaxMinor != 20 ||
			est.Breakdown.TotalMinor != 1648 {
			t.Errorf("KWD breakdown = %+v, want exp 3 tax 20 total 1648", est.Breakdown)
		}
		if math.Abs(est.Total-1.648) > 1e-12 {
			t.Errorf("KWD Total = %v, want 1.648", est.Total)
		}
	})
}

func TestFareService_UnsupportedAndMismatchedCurrencyFailClosed(t *testing.T) {
	t.Run("invalid config currency", func(t *testing.T) {
		cfg := &config.Config{FareCurrency: "XYZ", FareMaxMultiplier: 3.0}
		svc := NewFareService(fixedRouteGeo(10), legacyNav(), newFakeFareRepo(), cfg)
		_, err := svc.CalculateEstimate(9.93, -84.08, 9.94, -84.07, "sedan")
		var cfgErr *FareConfigurationError
		if !errors.As(err, &cfgErr) || !errors.Is(err, model.ErrUnsupportedCurrency) {
			t.Fatalf("error = %v, want FareConfigurationError wrapping ErrUnsupportedCurrency", err)
		}
	})

	t.Run("config currency error propagates", func(t *testing.T) {
		cfg := &config.Config{
			FareCurrency:      "USD",
			FareCurrencyError: errors.New("invalid FARE_CURRENCY"),
			FareMaxMultiplier: 3.0,
		}
		svc := NewFareService(fixedRouteGeo(10), legacyNav(), newFakeFareRepo(), cfg)
		if _, err := svc.CalculateEstimate(9.93, -84.08, 9.94, -84.07, "sedan"); err == nil {
			t.Fatal("expected a configuration error for an invalid FARE_CURRENCY")
		}
	})

	t.Run("unsupported region currency", func(t *testing.T) {
		fares := newFakeFareRepo()
		fares.regions["cr-sj"].Currency = "ZZZ"
		fares.rates["cr-sj|sedan"].Currency = "ZZZ"
		svc := NewFareService(fixedRouteGeo(10), legacyNav(), fares, testFareConfig())
		_, err := svc.CalculateEstimate(9.93, -84.08, 9.94, -84.07, "sedan")
		var cfgErr *FareConfigurationError
		if !errors.As(err, &cfgErr) || !errors.Is(err, model.ErrUnsupportedCurrency) {
			t.Fatalf("error = %v, want FareConfigurationError wrapping ErrUnsupportedCurrency", err)
		}
	})

	t.Run("rule currency mismatch", func(t *testing.T) {
		fares := newFakeFareRepo()
		now := time.Date(2026, 12, 28, 12, 0, 0, 0, time.UTC)
		bad := svcRule("eur_vat", model.FareChargeKindTax, "cr-sj", "EUR", model.FareRateTypePercentageBps, 1000, 0, now.Add(-time.Hour))
		fares.setTaxFeeRules("cr-sj", bad)
		svc := NewFareService(fixedRouteGeo(10), legacyNav(), fares, testFareConfig())
		svc.now = func() time.Time { return now }
		_, err := svc.CalculateEstimate(9.93, -84.08, 9.94, -84.07, "sedan")
		var cfgErr *FareConfigurationError
		if !errors.As(err, &cfgErr) || !errors.Is(err, model.ErrFareCurrencyMismatch) {
			t.Fatalf("error = %v, want FareConfigurationError wrapping ErrFareCurrencyMismatch", err)
		}
	})
}

type bookingCaptureRideRepo struct {
	repository.RideRepository
	created *model.Ride
}

func (r *bookingCaptureRideRepo) CreateRide(ride *model.Ride) error {
	ride.ID = "ride-created-tax"
	cp := *ride
	r.created = &cp
	return nil
}
func (r *bookingCaptureRideRepo) CreateEvent(*model.RideEvent) error { return nil }

func TestRequestRideSnapshotsBookedBreakdownAndRules(t *testing.T) {
	now := time.Date(2026, 12, 28, 12, 0, 0, 0, time.UTC)
	fares := newFakeFareRepo()
	tax := svcRule("vat", model.FareChargeKindTax, "cr-sj", "USD", model.FareRateTypePercentageBps, 1000, 0, now.Add(-time.Hour))
	tax.ID = "vat-booked-at-create"
	fares.setTaxFeeRules("cr-sj", tax)
	fareSvc := NewFareService(fixedRouteGeo(10), legacyNav(), fares, testFareConfig())
	fareSvc.now = func() time.Time { return now }
	rideRepo := &bookingCaptureRideRepo{}
	rideSvc := NewRideService(rideRepo, nil, websocket.NewHub(), fareSvc)

	ride, err := rideSvc.RequestRide("rider-1", 9.93, -84.08, 9.94, -84.07, "Pickup", "Dropoff", "sedan", "idem-tax", nil, nil, "cash")
	if err != nil {
		t.Fatalf("RequestRide: %v", err)
	}
	if ride.TotalFare != 17.91 { // 16.28 subtotal + 1.63 tax
		t.Errorf("ride TotalFare = %v, want 17.91 (tax included)", ride.TotalFare)
	}
	booked, err := fares.GetRideFareBreakdown(ride.ID)
	if err != nil {
		t.Fatalf("booked breakdown not snapshotted: %v", err)
	}
	if booked.Breakdown.TotalMinor != 1791 || booked.Breakdown.TaxMinor != 163 {
		t.Errorf("booked breakdown = %+v, want total 1791 tax 163", booked.Breakdown)
	}
	if len(booked.Rules) != 1 || booked.Rules[0].ID != "vat-booked-at-create" {
		t.Errorf("booked rules = %+v, want the booked vat snapshot", booked.Rules)
	}
}

func TestFareService_RecomputeUsesBookedRulesNotLaterVersion(t *testing.T) {
	now := time.Date(2026, 12, 28, 12, 0, 0, 0, time.UTC)
	fares := newFakeFareRepo()
	v1 := svcRule("vat", model.FareChargeKindTax, "cr-sj", "USD", model.FareRateTypePercentageBps, 1000, 0, now.Add(-2*time.Hour))
	v1.ID = "vat-booked"
	fares.setTaxFeeRules("cr-sj", v1)
	svc := NewFareService(fixedRouteGeo(10), legacyNav(), fares, testFareConfig())
	svc.now = func() time.Time { return now }

	// Book a quote under v1 (10% tax).
	est, err := svc.CalculateEstimate(9.93, -84.08, 9.94, -84.07, "sedan")
	if err != nil {
		t.Fatalf("booked estimate: %v", err)
	}
	if len(est.TaxFeeRules) != 1 || est.TaxFeeRules[0].ID != "vat-booked" {
		t.Fatalf("booked rules = %+v, want vat-booked", est.TaxFeeRules)
	}
	if serr := svc.SaveRideFareBreakdown("ride-booked-tax", est); serr != nil {
		t.Fatalf("SaveRideFareBreakdown: %v", serr)
	}

	// Operator closes v1 and publishes v2 at 20% after booking.
	v2 := svcRule("vat", model.FareChargeKindTax, "cr-sj", "USD", model.FareRateTypePercentageBps, 2000, 0, now.Add(time.Hour))
	v2.ID = "vat-new"
	fares.setTaxFeeRules("cr-sj", v2)

	cardID := fares.rates["cr-sj|sedan"].ID
	dist := 10000.0
	dur := 600
	ride := &model.Ride{
		ID:              "ride-booked-tax",
		FareRateID:      &cardID,
		ActualDistanceM: &dist,
		ActualDurationS: &dur,
		SurgeMultiplier: 1.0,
	}
	recomputed, err := svc.RecomputeActualFare(ride)
	if err != nil {
		t.Fatalf("RecomputeActualFare: %v", err)
	}
	if recomputed == nil {
		t.Fatal("expected recompute")
	}
	// Actual subtotal 500 + 1500 + 500 = 2500c. Booked 10% tax = 250c
	// (the later 20% rule would be 500c and must not apply).
	if recomputed.Breakdown.SubtotalMinor != 2500 || recomputed.Breakdown.TaxMinor != 250 ||
		recomputed.Breakdown.TotalMinor != 2750 {
		t.Errorf("recompute breakdown = %+v, want subtotal 2500 tax 250 total 2750 (booked rule)",
			recomputed.Breakdown)
	}
	if math.Abs(recomputed.Total-27.50) > 1e-9 {
		t.Errorf("recomputed Total = %v, want 27.50", recomputed.Total)
	}
	if len(recomputed.TaxFeeRules) != 1 || recomputed.TaxFeeRules[0].ID != "vat-booked" {
		t.Errorf("recomputed rules = %+v, want the booked vat-booked snapshot", recomputed.TaxFeeRules)
	}
}
