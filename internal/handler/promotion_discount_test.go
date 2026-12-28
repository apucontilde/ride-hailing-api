package handler

import (
	"encoding/json"
	"net/http"
	"testing"
	"time"

	"github.com/gin-gonic/gin"

	"ride-hailing-api/internal/model"
	"ride-hailing-api/internal/service"
)

func discountedReceiptBreakdownFixture(t *testing.T, discount int64) model.FareBreakdown {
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
		DiscountMinor: discount,
		Rules:         []model.FareTaxFeeRule{tax, fee},
	})
	if err != nil {
		t.Fatalf("fixture EvaluateFareTaxFees: %v", err)
	}
	return b
}

func TestGetRideReceiptLegacyRideWithoutPromotionKeepsZeroDiscount(t *testing.T) {
	currency := "USD"
	ride := &model.Ride{
		ID:              "eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee",
		RiderID:         "55555555-5555-5555-5555-555555555555",
		FareCurrency:    &currency,
		BaseFare:        6.25,
		DistanceFare:    4.0,
		TimeFare:        2.25,
		SurgeMultiplier: 1,
		TotalFare:       12.5,
	}
	c, w := newTestContext()
	c.Set("user_id", ride.RiderID)
	c.Set("role", "rider")
	c.Params = gin.Params{{Key: "id", Value: ride.ID}}
	NewRideHandler(nil, nil, stubRideFinder{ride: ride}, 8).GetRideReceipt(c)
	if w.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200 (body: %s)", w.Code, w.Body.String())
	}
	var body struct {
		Receipt struct {
			Total     float64              `json:"total"`
			Breakdown RideReceiptBreakdown `json:"breakdown"`
		} `json:"receipt"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode receipt: %v", err)
	}
	got := body.Receipt.Breakdown
	if got.DiscountMinor != 0 || got.TotalMinor != 1250 || got.GrandTotalMinor != 1250 {
		t.Fatalf("legacy receipt breakdown = %+v, want zero discount total 1250", got)
	}
	if body.Receipt.Total != 12.5 {
		t.Fatalf("legacy receipt total = %v, want unchanged 12.5", body.Receipt.Total)
	}
}

func TestGetRideReceiptExposesRedeemedPromotionDiscountBreakdown(t *testing.T) {
	b := discountedReceiptBreakdownFixture(t, 500)
	currency := "USD"
	region := "cr-sj"
	ride := &model.Ride{
		ID:              "dddddddd-dddd-dddd-dddd-dddddddddddd",
		RiderID:         "44444444-4444-4444-4444-444444444444",
		FareRegionID:    &region,
		FareCurrency:    &currency,
		BaseFare:        5,
		DistanceFare:    7.5,
		TimeFare:        3.78,
		SurgeMultiplier: 1,
		TotalFare:       13.41,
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
			Total     float64              `json:"total"`
			Breakdown RideReceiptBreakdown `json:"breakdown"`
		} `json:"receipt"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode receipt: %v", err)
	}
	got := body.Receipt.Breakdown
	if got.DiscountMinor != 500 || got.TotalMinor != 1341 || got.GrandTotalMinor != 1341 {
		t.Errorf("receipt breakdown = %+v, want discount 500 total/grand 1341", got)
	}
	if got.SubtotalMinor+got.TaxAddedMinor+got.FeesMinor-got.DiscountMinor != got.TotalMinor {
		t.Errorf("discount reconciliation failed: %+v", got)
	}
	if got.BaseFareMinor+got.DistanceFareMinor+got.TimeFareMinor != got.SubtotalMinor {
		t.Errorf("component reconciliation failed: %+v", got)
	}
	if body.Receipt.Total != 13.41 {
		t.Errorf("legacy receipt total = %v, want discounted 13.41", body.Receipt.Total)
	}
}
