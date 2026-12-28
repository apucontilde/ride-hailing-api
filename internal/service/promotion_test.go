package service

import (
	"context"
	"encoding/base64"
	"errors"
	"testing"
	"time"

	"github.com/lib/pq"

	"ride-hailing-api/internal/model"
)

func TestValidateAdminPromotionNormalizesAndRejects(t *testing.T) {
	s := &PromotionService{} // no fare repo: config-only validation
	now := time.Now().UTC()
	to := now.Add(time.Hour)
	p := &model.Promotion{
		Code:                 " welcome10 ",
		Name:                 " Welcome ",
		Description:          " 10% off ",
		RegionID:             " cr-sj ",
		Currency:             " usd ",
		DiscountType:         " PERCENTAGE_BPS ",
		DiscountBps:          1000,
		EffectiveFrom:        now.Add(-time.Hour),
		EffectiveTo:          &to,
		Active:               true,
		EligibleVehicleTypes: pq.StringArray{" SUV ", "suv", ""},
	}
	if err := s.validateAdminPromotion(context.Background(), p); err != nil {
		t.Fatalf("valid admin promotion rejected: %v", err)
	}
	if p.Code != "WELCOME10" || p.Slug != "welcome10" || p.RegionID != "cr-sj" ||
		p.Currency != "USD" || p.DiscountType != model.PromotionDiscountPercentageBps {
		t.Fatalf("normalized promotion = %+v", p)
	}
	if len(p.EligibleVehicleTypes) != 1 || p.EligibleVehicleTypes[0] != "suv" {
		t.Fatalf("normalized vehicles = %+v, want [suv]", p.EligibleVehicleTypes)
	}

	invalid := []func(*model.Promotion){
		func(p *model.Promotion) { p.Code = " " },
		func(p *model.Promotion) { p.RegionID = "" },
		func(p *model.Promotion) { p.Currency = "" },
		func(p *model.Promotion) { p.DiscountBps = 0 },
		func(p *model.Promotion) {
			p.DiscountType = model.PromotionDiscountFixedCents
			p.DiscountCents = 0
			p.DiscountBps = 0
		},
		func(p *model.Promotion) { p.EligibleVehicleTypes = pq.StringArray{"bike"} },
	}
	for i, mutate := range invalid {
		cp := *p
		cp.EligibleVehicleTypes = append(pq.StringArray(nil), p.EligibleVehicleTypes...)
		mutate(&cp)
		var verr *ValidationError
		if err := s.validateAdminPromotion(context.Background(), &cp); !errors.As(err, &verr) {
			t.Errorf("case %d: error = %v, want ValidationError", i, err)
		}
	}
}

func TestPromotionCursorRoundTrip(t *testing.T) {
	created := time.Date(2026, 12, 28, 10, 11, 12, 123456789, time.UTC)
	p := &model.Promotion{ID: "11111111-1111-1111-1111-111111111111", CreatedAt: created}
	cursor := encodePromotionCursor(p)
	gotTime, gotID, err := decodePromotionCursor(cursor)
	if err != nil {
		t.Fatalf("decode cursor: %v", err)
	}
	if gotTime == nil || !gotTime.Equal(created) || gotID != p.ID {
		t.Fatalf("decoded cursor = %v/%s, want %v/%s", gotTime, gotID, created, p.ID)
	}
	bad := []string{
		"not-base64!",
		base64.RawURLEncoding.EncodeToString([]byte("no-separator")),
		base64.RawURLEncoding.EncodeToString([]byte("bad-time|11111111-1111-1111-1111-111111111111")),
		base64.RawURLEncoding.EncodeToString([]byte(created.Format(time.RFC3339Nano) + "|not-a-uuid")),
	}
	for _, raw := range bad {
		var verr *ValidationError
		if _, _, err := decodePromotionCursor(raw); !errors.As(err, &verr) {
			t.Errorf("decodePromotionCursor(%q) = %v, want ValidationError", raw, err)
		}
	}
}
