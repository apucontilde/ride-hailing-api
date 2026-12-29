package handler

import (
	"encoding/json"
	"errors"
	"net/http"
	"testing"
	"time"

	"github.com/gin-gonic/gin"

	"ride-hailing-api/internal/model"
	"ride-hailing-api/internal/repository"
	"ride-hailing-api/internal/service"
)

type stubReceiptFareRepo struct {
	repository.FareRepository
	breakdown *model.RideFareBreakdown
	err       error
}

func (s *stubReceiptFareRepo) GetRideFareBreakdown(string) (*model.RideFareBreakdown, error) {
	if s.err != nil {
		return nil, s.err
	}
	if s.breakdown == nil {
		return nil, repository.ErrNotFound
	}
	cp := *s.breakdown
	return &cp, nil
}

func receiptBreakdownFixture(t *testing.T) model.FareBreakdown {
	t.Helper()
	from := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	tax := model.FareTaxFeeRule{
		ID: "r-vat", RegionID: "cr-sj", Code: "vat", Name: "VAT", Kind: model.FareChargeKindTax,
		Jurisdiction: "CR", Currency: "USD", RateType: model.FareRateTypePercentageBps, RateBps: 1000,
		TaxableBase: model.FareTaxableBaseSubtotal, RoundingMode: model.FareRoundingHalfUp,
		EffectiveFrom: from,
	}
	fee := model.FareTaxFeeRule{
		ID: "r-fee", RegionID: "cr-sj", Code: "platform_fee", Name: "Platform", Kind: model.FareChargeKindFee,
		Jurisdiction: "CR", Currency: "USD", RateType: model.FareRateTypeFixedMinor, FixedMinor: 50,
		TaxableBase: model.FareTaxableBaseSubtotal, RoundingMode: model.FareRoundingHalfUp,
		EffectiveFrom: from,
	}
	b, err := model.EvaluateFareTaxFees(model.FareTaxFeeInput{
		RegionID: "cr-sj", Currency: "USD",
		SubtotalMinor: 1628, BaseMinor: 500, DistanceMinor: 750, TimeMinor: 378,
		Rules: []model.FareTaxFeeRule{tax, fee},
	})
	if err != nil {
		t.Fatalf("fixture EvaluateFareTaxFees: %v", err)
	}
	return b
}

func simpleReceiptBreakdown(t *testing.T, currency string, base, distance, timeMinor int64) model.FareBreakdown {
	t.Helper()
	exp, err := model.CurrencyMinorUnitExponent(currency)
	if err != nil {
		t.Fatalf("exponent %s: %v", currency, err)
	}
	total := base + distance + timeMinor
	return model.FareBreakdown{
		Currency:          currency,
		MinorUnitExponent: exp,
		BaseFareMinor:     base,
		DistanceFareMinor: distance,
		TimeFareMinor:     timeMinor,
		SubtotalMinor:     total,
		TotalMinor:        total,
		GrandTotalMinor:   total,
		Lines:             []model.FareChargeLine{},
	}
}

func receiptRideService(t *testing.T, rideID string, b model.FareBreakdown) *service.RideService {
	t.Helper()
	return receiptRideServiceWithError(t, &stubReceiptFareRepo{
		breakdown: &model.RideFareBreakdown{RideID: rideID, Breakdown: b, Rules: []model.FareTaxFeeRule{}},
	})
}

func receiptRideServiceWithError(t *testing.T, fake *stubReceiptFareRepo) *service.RideService {
	t.Helper()
	fareSvc := service.NewFareService(nil, nil, fake, nil)
	return service.NewRideService(nil, nil, nil, fareSvc)
}

func TestGetRideReceiptReturnsStoredIntegerBreakdown(t *testing.T) {
	b := receiptBreakdownFixture(t)
	currency := "USD"
	region := "cr-sj"
	ride := &model.Ride{
		ID:              "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
		RiderID:         "11111111-1111-1111-1111-111111111111",
		FareRegionID:    &region,
		FareCurrency:    &currency,
		BaseFare:        5,
		DistanceFare:    7.5,
		TimeFare:        3.78,
		SurgeMultiplier: 1,
		TotalFare:       18.41,
	}
	fake := &stubReceiptFareRepo{breakdown: &model.RideFareBreakdown{
		RideID: ride.ID, Breakdown: b, Rules: []model.FareTaxFeeRule{},
	}}
	fareSvc := service.NewFareService(nil, nil, fake, nil)
	rideSvc := service.NewRideService(nil, nil, nil, fareSvc)

	c, w := newTestContext()
	c.Set("user_id", ride.RiderID)
	c.Set("role", "rider")
	c.Params = gin.Params{{Key: "id", Value: ride.ID}}
	NewRideHandler(rideSvc, nil, stubRideFinder{ride: ride}, 8).GetRideReceipt(c)
	if w.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200 (body: %s)", w.Code, w.Body.String())
	}

	var body struct {
		Receipt struct {
			Breakdown RideReceiptBreakdown `json:"breakdown"`
		} `json:"receipt"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode receipt: %v", err)
	}
	got := body.Receipt.Breakdown
	if got.TotalMinor != 1841 || got.SubtotalMinor != 1628 || got.TaxMinor != 163 ||
		got.FeesMinor != 50 || got.DiscountMinor != 0 || got.Lines == nil || len(got.Lines) != 2 {
		t.Errorf("receipt breakdown = %+v, want total 1841 subtotal 1628 tax 163 fees 50 lines 2", got)
	}
	if got.BaseFareMinor+got.DistanceFareMinor+got.TimeFareMinor != got.SubtotalMinor {
		t.Errorf("component sum does not reconcile: %+v", got)
	}
	if got.SubtotalMinor+got.TaxAddedMinor+got.FeesMinor-got.DiscountMinor != got.TotalMinor {
		t.Errorf("total does not reconcile: %+v", got)
	}
	if got.MinorUnitExponent != 2 || got.Currency != "USD" {
		t.Errorf("currency/exponent = %q/%d, want USD/2", got.Currency, got.MinorUnitExponent)
	}
	var raw map[string]map[string]json.RawMessage
	if err := json.Unmarshal(w.Body.Bytes(), &raw); err != nil {
		t.Fatalf("decode raw receipt: %v", err)
	}
	for _, legacy := range []string{"base_fare", "distance_fare", "time_fare", "total", "tip_amount"} {
		if _, exists := raw["receipt"][legacy]; exists {
			t.Errorf("receipt still exposes legacy float field %q: %s", legacy, w.Body.String())
		}
	}
}

func TestGetRideReceiptLegacyRideWithoutStoredBreakdownFailsClosed(t *testing.T) {
	currency := "USD"
	ride := &model.Ride{
		ID:              "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb",
		RiderID:         "22222222-2222-2222-2222-222222222222",
		FareCurrency:    &currency,
		BaseFare:        5,
		DistanceFare:    7.5,
		TimeFare:        3.783333333333333,
		SurgeMultiplier: 1,
		TotalFare:       16.28,
	}
	for name, rideSvc := range map[string]*service.RideService{
		"nil fare service": nil,
		"missing snapshot": receiptRideServiceWithError(t, &stubReceiptFareRepo{err: repository.ErrNotFound}),
	} {
		t.Run(name, func(t *testing.T) {
			c, w := newTestContext()
			c.Set("user_id", ride.RiderID)
			c.Set("role", "rider")
			c.Params = gin.Params{{Key: "id", Value: ride.ID}}
			NewRideHandler(rideSvc, nil, stubRideFinder{ride: ride}, 8).GetRideReceipt(c)
			if w.Code != http.StatusInternalServerError {
				t.Fatalf("status = %d, want 500 fail-closed (body: %s)", w.Code, w.Body.String())
			}
			if json.Valid(w.Body.Bytes()) {
				var body map[string]any
				if err := json.Unmarshal(w.Body.Bytes(), &body); err == nil {
					if _, ok := body["receipt"]; ok {
						t.Fatalf("fail-closed response fabricated a receipt: %s", w.Body.String())
					}
				}
			}
		})
	}
}

func TestGetRideReceiptRejectsMissingFareCurrency(t *testing.T) {
	b := receiptBreakdownFixture(t)
	ride := &model.Ride{
		ID:              "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb",
		RiderID:         "22222222-2222-2222-2222-222222222222",
		SurgeMultiplier: 1,
	}
	rideSvc := receiptRideService(t, ride.ID, b)
	c, w := newTestContext()
	c.Set("user_id", ride.RiderID)
	c.Set("role", "rider")
	c.Params = gin.Params{{Key: "id", Value: ride.ID}}
	NewRideHandler(rideSvc, nil, stubRideFinder{ride: ride}, 8).GetRideReceipt(c)
	if w.Code != http.StatusInternalServerError {
		t.Fatalf("status = %d, want 500 for missing ride fare currency (body: %s)", w.Code, w.Body.String())
	}
}

func TestGetRideReceiptRejectsStoredCurrencyMismatch(t *testing.T) {
	b := receiptBreakdownFixture(t)
	currency := "USD"
	ride := &model.Ride{
		ID:           "cccccccc-cccc-cccc-cccc-cccccccccccc",
		RiderID:      "33333333-3333-3333-3333-333333333333",
		FareCurrency: &currency,
		TotalFare:    18.41,
	}
	b.Currency = "EUR"
	fake := &stubReceiptFareRepo{breakdown: &model.RideFareBreakdown{RideID: ride.ID, Breakdown: b}}
	fareSvc := service.NewFareService(nil, nil, fake, nil)
	rideSvc := service.NewRideService(nil, nil, nil, fareSvc)

	c, w := newTestContext()
	c.Set("user_id", ride.RiderID)
	c.Set("role", "rider")
	c.Params = gin.Params{{Key: "id", Value: ride.ID}}
	NewRideHandler(rideSvc, nil, stubRideFinder{ride: ride}, 8).GetRideReceipt(c)
	if w.Code != http.StatusInternalServerError {
		t.Fatalf("status = %d, want 500 for cross-currency stored breakdown (body: %s)", w.Code, w.Body.String())
	}
}

func TestGetRideReceiptFailsWhenBreakdownReadErrors(t *testing.T) {
	currency := "USD"
	ride := &model.Ride{
		ID:           "dddddddd-dddd-dddd-dddd-dddddddddddd",
		RiderID:      "44444444-4444-4444-4444-444444444444",
		FareCurrency: &currency,
		TotalFare:    10,
	}
	fake := &stubReceiptFareRepo{err: errors.New("db down")}
	fareSvc := service.NewFareService(nil, nil, fake, nil)
	rideSvc := service.NewRideService(nil, nil, nil, fareSvc)

	c, w := newTestContext()
	c.Set("user_id", ride.RiderID)
	c.Set("role", "rider")
	c.Params = gin.Params{{Key: "id", Value: ride.ID}}
	NewRideHandler(rideSvc, nil, stubRideFinder{ride: ride}, 8).GetRideReceipt(c)
	if w.Code != http.StatusInternalServerError {
		t.Fatalf("status = %d, want 500 (body: %s)", w.Code, w.Body.String())
	}
}

func TestBuildRideReceiptBreakdownTipAndGrandTotal(t *testing.T) {
	b := receiptBreakdownFixture(t)
	currency := "USD"
	ride := &model.Ride{ID: "ride-tip", FareCurrency: &currency, TotalFare: 18.41}
	tip := &model.RideTip{AmountCents: 250, Currency: "USD"}
	got, err := buildRideReceiptBreakdown(ride, &model.RideFareBreakdown{RideID: ride.ID, Breakdown: b}, currency, tip)
	if err != nil {
		t.Fatalf("buildRideReceiptBreakdown: %v", err)
	}
	if got.TipMinor != 250 || got.TotalMinor != 1841 || got.GrandTotalMinor != 2091 {
		t.Errorf("tip breakdown = tip %d total %d grand %d, want 250/1841/2091",
			got.TipMinor, got.TotalMinor, got.GrandTotalMinor)
	}
	// Driver receipt visibility: no tip passed -> tip_minor 0 and grand == total.
	got, err = buildRideReceiptBreakdown(ride, &model.RideFareBreakdown{RideID: ride.ID, Breakdown: b}, currency, nil)
	if err != nil {
		t.Fatalf("buildRideReceiptBreakdown(no tip): %v", err)
	}
	if got.TipMinor != 0 || got.GrandTotalMinor != got.TotalMinor {
		t.Errorf("driver breakdown tip/grand = %d/%d, want 0/%d", got.TipMinor, got.GrandTotalMinor, got.TotalMinor)
	}
	// Cross-currency tip fails closed.
	if _, err := buildRideReceiptBreakdown(ride, &model.RideFareBreakdown{RideID: ride.ID, Breakdown: b},
		currency, &model.RideTip{AmountCents: 250, Currency: "EUR"}); !errors.Is(err, model.ErrFareCurrencyMismatch) {
		t.Errorf("cross-currency tip error = %v, want ErrFareCurrencyMismatch", err)
	}
	// Missing stored breakdown fails closed instead of synthesizing zero tax/fee.
	if _, err := buildRideReceiptBreakdown(ride, nil, currency, nil); !errors.Is(err, repository.ErrNotFound) {
		t.Errorf("missing breakdown error = %v, want ErrNotFound", err)
	}
}

func TestBuildRideReceiptBreakdownJPY(t *testing.T) {
	currency := "JPY"
	ride := &model.Ride{
		ID: "ride-jpy", FareCurrency: &currency,
		SurgeMultiplier: 1, TotalFare: 1628,
	}
	stored := simpleReceiptBreakdown(t, currency, 500, 750, 378)
	got, err := buildRideReceiptBreakdown(ride, &model.RideFareBreakdown{RideID: ride.ID, Breakdown: stored}, currency, nil)
	if err != nil {
		t.Fatalf("JPY breakdown: %v", err)
	}
	if got.MinorUnitExponent != 0 || got.TotalMinor != 1628 || got.Currency != "JPY" {
		t.Errorf("JPY breakdown = %+v, want exp 0 total 1628", got)
	}
}
