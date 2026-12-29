package handler

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/gin-gonic/gin"

	"ride-hailing-api/internal/model"
	"ride-hailing-api/internal/repository"
)

type stubCancellationPaymentRepo struct {
	repository.PaymentDomainRepository
	payment *model.Payment
	totals  *model.PaymentTotals
	err     error
}

func (s *stubCancellationPaymentRepo) FindPaymentByRide(_ context.Context, _ string, kind string) (*model.Payment, error) {
	if s.err != nil {
		return nil, s.err
	}
	if s.payment == nil || (kind != "" && kind != model.PaymentKindCancellationFee) {
		return nil, repository.ErrNotFound
	}
	cp := *s.payment
	return &cp, nil
}

func (s *stubCancellationPaymentRepo) GetPaymentTotals(_ context.Context, _ string) (*model.PaymentTotals, error) {
	if s.err != nil {
		return nil, s.err
	}
	cp := *s.totals
	return &cp, nil
}

func TestGetRideReceiptExposesCancellationReasonAndFee(t *testing.T) {
	region := "cr-sj"
	currency := "USD"
	ride := &model.Ride{
		ID:                          "cccccccc-cccc-cccc-cccc-cccccccccccc",
		RiderID:                     "11111111-1111-1111-1111-111111111111",
		DriverID:                    func() *string { v := "22222222-2222-2222-2222-222222222222"; return &v }(),
		Status:                      "cancelled",
		FareRegionID:                &region,
		FareCurrency:                &currency,
		TotalFare:                   12.5,
		BaseFare:                    12.5,
		SurgeMultiplier:             1,
		CancelledBy:                 "rider",
		CancellationReasonCode:      "rider_changed_plan",
		CancellationReasonLabel:     "Rider changed plans",
		CancellationNote:            "plans changed",
		CancellationFeeCents:        350,
		CancellationCurrency:        "USD",
		CancellationFeePolicyID:     func() *string { v := "pol-1"; return &v }(),
		CancellationAssessedAt:      nil,
		CancellationFeeWaiverReason: "",
	}
	paymentRepo := &stubCancellationPaymentRepo{
		payment: &model.Payment{
			ID: "pay-1", RideID: ride.ID, Kind: model.PaymentKindCancellationFee,
			AmountCents: 350, Currency: "USD", Status: model.PaymentDomainStatusPending,
		},
		totals: &model.PaymentTotals{
			PaymentID: "pay-1", Currency: "USD", AmountCents: 350, FeeCents: 350, NetCents: 0,
		},
	}
	rideSvc := receiptRideService(t, ride.ID, simpleReceiptBreakdown(t, currency, 1250, 0, 0))
	t.Run("owner rider gets reason fee and pending payment summary", func(t *testing.T) {
		h := NewRideHandler(rideSvc, nil, stubRideFinder{ride: ride}, 8)
		h.SetPaymentDomainRepository(paymentRepo)
		c, w := newTestContext()
		c.Request = httptest.NewRequest(http.MethodGet, "/api/v1/rides/"+ride.ID+"/receipt", nil)
		c.Set("user_id", ride.RiderID)
		c.Set("role", "rider")
		c.Params = gin.Params{{Key: "id", Value: ride.ID}}
		h.GetRideReceipt(c)
		if w.Code != http.StatusOK {
			t.Fatalf("status = %d, want 200 (body: %s)", w.Code, w.Body.String())
		}
		var body struct {
			Receipt struct {
				Cancellation *RideReceiptCancellation `json:"cancellation"`
			} `json:"receipt"`
		}
		if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
			t.Fatalf("decode receipt: %v", err)
		}
		got := body.Receipt.Cancellation
		if got == nil {
			t.Fatal("receipt.cancellation missing")
		}
		if got.ReasonCode != "rider_changed_plan" || got.ReasonLabel != "Rider changed plans" ||
			got.CancelledBy != "rider" || got.FeeCents != 350 || got.Currency != "USD" || got.Note != "plans changed" {
			t.Errorf("cancellation = %+v", got)
		}
		if got.Payment == nil || got.Payment.Status != model.PaymentDomainStatusPending ||
			got.Payment.AmountCents != 350 || got.Payment.NetCents != 0 {
			t.Errorf("cancellation.payment = %+v, want honest pending 350 net 0", got.Payment)
		}
	})

	t.Run("assigned driver sees reason fee but no payment detail", func(t *testing.T) {
		h := NewRideHandler(rideSvc, nil, stubRideFinder{ride: ride}, 8)
		h.SetPaymentDomainRepository(paymentRepo)
		c, w := newTestContext()
		c.Request = httptest.NewRequest(http.MethodGet, "/api/v1/rides/"+ride.ID+"/receipt", nil)
		c.Set("user_id", *ride.DriverID)
		c.Set("role", "driver")
		c.Params = gin.Params{{Key: "id", Value: ride.ID}}
		h.GetRideReceipt(c)
		if w.Code != http.StatusOK {
			t.Fatalf("status = %d, want 200 (body: %s)", w.Code, w.Body.String())
		}
		var body struct {
			Receipt struct {
				Cancellation *RideReceiptCancellation `json:"cancellation"`
			} `json:"receipt"`
		}
		if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
			t.Fatalf("decode receipt: %v", err)
		}
		got := body.Receipt.Cancellation
		if got == nil || got.ReasonCode != "rider_changed_plan" || got.FeeCents != 350 {
			t.Fatalf("cancellation = %+v", got)
		}
		if got.Payment != nil {
			t.Errorf("driver received cancellation payment detail: %+v", got.Payment)
		}
		if containsJSONKey(w.Body.Bytes(), "cancellation", "payment") {
			t.Fatalf("driver receipt unexpectedly contains cancellation.payment key: %s", w.Body.String())
		}
	})

	t.Run("free cancellation exposes zero fee reason and no payment", func(t *testing.T) {
		free := *ride
		free.CancellationFeeCents = 0
		free.CancellationFeeWaiverReason = model.CancellationWaiverNoPolicy
		h := NewRideHandler(rideSvc, nil, stubRideFinder{ride: &free}, 8)
		h.SetPaymentDomainRepository(&stubCancellationPaymentRepo{})
		c, w := newTestContext()
		c.Request = httptest.NewRequest(http.MethodGet, "/api/v1/rides/"+ride.ID+"/receipt", nil)
		c.Set("user_id", ride.RiderID)
		c.Set("role", "rider")
		c.Params = gin.Params{{Key: "id", Value: ride.ID}}
		h.GetRideReceipt(c)
		if w.Code != http.StatusOK {
			t.Fatalf("status = %d, want 200 (body: %s)", w.Code, w.Body.String())
		}
		var body struct {
			Receipt struct {
				Cancellation *RideReceiptCancellation `json:"cancellation"`
			} `json:"receipt"`
		}
		if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
			t.Fatalf("decode receipt: %v", err)
		}
		got := body.Receipt.Cancellation
		if got == nil || got.FeeCents != 0 || got.WaiverReason != model.CancellationWaiverNoPolicy || got.Payment != nil {
			t.Errorf("free cancellation = %+v", got)
		}
	})
}

func containsJSONKey(raw []byte, parent string, key string) bool {
	var body map[string]any
	if err := json.Unmarshal(raw, &body); err != nil {
		return false
	}
	receipt, _ := body["receipt"].(map[string]any)
	if receipt == nil {
		return false
	}
	cancel, _ := receipt[parent].(map[string]any)
	if cancel == nil {
		return false
	}
	_, ok := cancel[key]
	return ok
}
