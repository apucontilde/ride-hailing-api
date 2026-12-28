package model

import (
	"errors"
	"testing"
	"time"

	"github.com/lib/pq"
)

func testPromotion(now time.Time) *Promotion {
	to := now.Add(24 * time.Hour)
	return &Promotion{
		ID:               "11111111-1111-1111-1111-111111111111",
		Code:             "WELCOME10",
		Slug:             "welcome10",
		Name:             "Welcome 10",
		RegionID:         "cr-sj",
		Currency:         "USD",
		DiscountType:     PromotionDiscountPercentageBps,
		DiscountBps:      1000,
		MaxDiscountCents: 0,
		MinFareCents:     0,
		EffectiveFrom:    now.Add(-time.Hour),
		EffectiveTo:      &to,
		Active:           true,
		PerRiderLimit:    1,
	}
}

func TestEvaluatePromotionDiscountMathAndValidation(t *testing.T) {
	now := time.Date(2026, 12, 28, 12, 0, 0, 0, time.UTC)
	base := PromotionEvaluationInput{
		RiderID:     "22222222-2222-2222-2222-222222222222",
		RegionID:    "cr-sj",
		Currency:    "USD",
		VehicleType: "sedan",
		FareCents:   1255,
		Now:         now,
	}

	t.Run("percentage bps half-up rounding", func(t *testing.T) {
		p := testPromotion(now)
		discount, err := EvaluatePromotionDiscount(p, base)
		if err != nil {
			t.Fatalf("evaluate: %v", err)
		}
		// 1255 * 1000bps = 125.5 cents -> half-up 126.
		if discount != 126 {
			t.Fatalf("discount = %d, want 126", discount)
		}
	})

	t.Run("percentage cap and fare floor", func(t *testing.T) {
		p := testPromotion(now)
		p.DiscountBps = 5000
		p.MaxDiscountCents = 300
		in := base
		in.FareCents = 1000
		discount, err := EvaluatePromotionDiscount(p, in)
		if err != nil {
			t.Fatalf("evaluate: %v", err)
		}
		if discount != 300 {
			t.Fatalf("capped discount = %d, want 300", discount)
		}
		p.MaxDiscountCents = 0
		p.DiscountBps = 10000
		in.FareCents = 100
		discount, err = EvaluatePromotionDiscount(p, in)
		if err != nil {
			t.Fatalf("evaluate: %v", err)
		}
		if discount != 100 {
			t.Fatalf("discount must not exceed fare: got %d", discount)
		}
	})

	t.Run("fixed cents capped by fare", func(t *testing.T) {
		p := testPromotion(now)
		p.DiscountType = PromotionDiscountFixedCents
		p.DiscountCents = 500
		p.DiscountBps = 0
		in := base
		in.FareCents = 400
		discount, err := EvaluatePromotionDiscount(p, in)
		if err != nil {
			t.Fatalf("evaluate: %v", err)
		}
		if discount != 400 {
			t.Fatalf("fixed discount = %d, want 400", discount)
		}
	})

	errorCases := []struct {
		name   string
		mutate func(p *Promotion, in *PromotionEvaluationInput)
		want   error
	}{
		{"inactive", func(p *Promotion, _ *PromotionEvaluationInput) { p.Active = false }, ErrPromotionInactive},
		{"archived", func(p *Promotion, _ *PromotionEvaluationInput) { at := now; p.ArchivedAt = &at }, ErrPromotionInactive},
		{"not started", func(p *Promotion, _ *PromotionEvaluationInput) { p.EffectiveFrom = now.Add(time.Hour) }, ErrPromotionNotStarted},
		{"region mismatch", func(_ *Promotion, in *PromotionEvaluationInput) { in.RegionID = "cr-lc" }, ErrPromotionRegionMismatch},
		{"empty region", func(_ *Promotion, in *PromotionEvaluationInput) { in.RegionID = "" }, ErrPromotionRegionMismatch},
		{"currency mismatch", func(_ *Promotion, in *PromotionEvaluationInput) { in.Currency = "CRC" }, ErrPromotionCurrencyMismatch},
		{"empty currency", func(_ *Promotion, in *PromotionEvaluationInput) { in.Currency = "" }, ErrPromotionCurrencyMismatch},
		{"vehicle mismatch", func(p *Promotion, in *PromotionEvaluationInput) {
			p.EligibleVehicleTypes = pq.StringArray{"suv"}
			in.VehicleType = "sedan"
		}, ErrPromotionVehicleIneligible},
		{"new riders only", func(p *Promotion, in *PromotionEvaluationInput) {
			p.NewRidersOnly = true
			in.PriorCompletedRides = 1
		}, ErrPromotionNewRidersOnly},
		{"min fare", func(p *Promotion, in *PromotionEvaluationInput) {
			p.MinFareCents = 2000
		}, ErrPromotionMinFare},
		{"exhausted", func(p *Promotion, in *PromotionEvaluationInput) {
			p.MaxRedemptions = 2
			in.TotalRedemptions = 2
		}, ErrPromotionExhausted},
		{"per rider limit", func(p *Promotion, in *PromotionEvaluationInput) {
			p.PerRiderLimit = 1
			in.RiderRedemptions = 1
		}, ErrPromotionRiderLimit},
		{"invalid fare", func(_ *Promotion, in *PromotionEvaluationInput) { in.FareCents = 0 }, ErrPromotionInvalidRequest},
	}
	for _, tc := range errorCases {
		t.Run(tc.name, func(t *testing.T) {
			p := testPromotion(now)
			in := base
			tc.mutate(p, &in)
			_, err := EvaluatePromotionDiscount(p, in)
			if !errors.Is(err, tc.want) {
				t.Fatalf("error = %v, want errors.Is(%v)", err, tc.want)
			}
		})
	}

	t.Run("expired at effective_to boundary", func(t *testing.T) {
		p := testPromotion(now)
		at := now
		p.EffectiveTo = &at
		if _, err := EvaluatePromotionDiscount(p, base); !errors.Is(err, ErrPromotionExpired) {
			t.Fatalf("error = %v, want ErrPromotionExpired", err)
		}
	})
}

func TestValidatePromotionConfig(t *testing.T) {
	now := time.Now().UTC()
	valid := testPromotion(now)
	if err := ValidatePromotionConfig(valid); err != nil {
		t.Fatalf("valid promotion rejected: %v", err)
	}
	cases := []func(p *Promotion){
		func(p *Promotion) { p.Code = " " },
		func(p *Promotion) { p.RegionID = "" },
		func(p *Promotion) { p.Currency = "" },
		func(p *Promotion) { p.DiscountType = "percentage" },
		func(p *Promotion) { p.DiscountBps = 0 },
		func(p *Promotion) { p.DiscountBps = 10001 },
		func(p *Promotion) {
			p.DiscountType = PromotionDiscountFixedCents
			p.DiscountCents = 0
			p.DiscountBps = 0
		},
		func(p *Promotion) {
			p.DiscountType = PromotionDiscountFixedCents
			p.DiscountCents = 100
			p.DiscountBps = 10
		},
		func(p *Promotion) {
			p.DiscountType = PromotionDiscountFixedCents
			p.DiscountCents = 100
			p.DiscountBps = 0
			p.MaxDiscountCents = -1
		},
		func(p *Promotion) { p.MaxRedemptions = -1 },
		func(p *Promotion) { p.PerRiderLimit = -1 },
		func(p *Promotion) { p.EffectiveFrom = time.Time{} },
		func(p *Promotion) { p.EffectiveTo = &now; p.EffectiveFrom = now.Add(time.Hour) },
		func(p *Promotion) { p.EligibleVehicleTypes = pq.StringArray{"bike"} },
	}
	for i, mutate := range cases {
		p := testPromotion(now)
		mutate(p)
		if err := ValidatePromotionConfig(p); !errors.Is(err, ErrPromotionInvalidConfig) {
			t.Errorf("case %d: error = %v, want ErrPromotionInvalidConfig", i, err)
		}
	}
}
