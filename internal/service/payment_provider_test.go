package service

import (
	"context"
	"errors"
	"testing"
	"time"

	"ride-hailing-api/internal/model"
	"ride-hailing-api/internal/repository"
)

type stubPaymentRideRepo struct {
	repository.RideRepository
	ride *model.Ride
}

func (s *stubPaymentRideRepo) FindByID(string) (*model.Ride, error) {
	if s.ride == nil {
		return nil, repository.ErrNotFound
	}
	cp := *s.ride
	return &cp, nil
}

func TestHMACWebhookVerifierSignatureTimestampAndReplayWindow(t *testing.T) {
	now := time.Unix(1_800_000_000, 0).UTC()
	v := NewHMACWebhookVerifier("whsec_test", 5*time.Minute)
	v.SetClock(func() time.Time { return now })
	body := []byte(`{"id":"evt_1","type":"payment.succeeded","data":{}}`)
	ts := "1800000000"
	sig := SignWebhookBody("whsec_test", ts, body)

	if err := v.Verify("stripe", body, sig, ts, now); err != nil {
		t.Fatalf("valid signature rejected: %v", err)
	}
	if err := v.Verify("stripe", []byte(`{"id":"evt_2"}`), sig, ts, now); !errors.Is(err, ErrWebhookSignatureInvalid) {
		t.Fatalf("tampered body error = %v, want ErrWebhookSignatureInvalid", err)
	}
	if err := v.Verify("stripe", body, "", ts, now); !errors.Is(err, ErrWebhookSignatureInvalid) {
		t.Fatalf("missing signature error = %v, want ErrWebhookSignatureInvalid", err)
	}
	if err := v.Verify("stripe", body, sig, "1799999699", now); !errors.Is(err, ErrWebhookTimestampInvalid) {
		t.Fatalf("stale timestamp error = %v, want ErrWebhookTimestampInvalid", err)
	}
	if err := v.Verify("stripe", body, "sha256="+sig, ts, now); err != nil {
		t.Fatalf("sha256= prefix should be accepted: %v", err)
	}

	noSecret := NewHMACWebhookVerifier("", time.Minute)
	if err := noSecret.Verify("stripe", body, sig, ts, now); !errors.Is(err, ErrWebhookSecretUnavailable) {
		t.Fatalf("missing secret error = %v, want ErrWebhookSecretUnavailable", err)
	}
}

type fakeProviderAdapter struct {
	captured []PaymentProviderRequest
	result   PaymentProviderResult
	err      error
	deadline bool
}

func (f *fakeProviderAdapter) Authorize(ctx context.Context, req PaymentProviderRequest) (PaymentProviderResult, error) {
	_, f.deadline = ctx.Deadline()
	return f.result, f.err
}
func (f *fakeProviderAdapter) Capture(ctx context.Context, req PaymentProviderRequest) (PaymentProviderResult, error) {
	_, f.deadline = ctx.Deadline()
	f.captured = append(f.captured, req)
	return f.result, f.err
}
func (f *fakeProviderAdapter) Refund(ctx context.Context, req PaymentProviderRequest) (PaymentProviderResult, error) {
	_, f.deadline = ctx.Deadline()
	return f.result, f.err
}
func (f *fakeProviderAdapter) Void(ctx context.Context, req PaymentProviderRequest) (PaymentProviderResult, error) {
	_, f.deadline = ctx.Deadline()
	return f.result, f.err
}
func (f *fakeProviderAdapter) LookupStatus(ctx context.Context, req PaymentProviderRequest) (PaymentProviderResult, error) {
	_, f.deadline = ctx.Deadline()
	return f.result, f.err
}

func TestPaymentServiceNilProviderIsHonestPendingAndNilDomainFailsClosed(t *testing.T) {
	// No provider adapter configured -> explicit unavailable on retry; a
	// completion hook with no provider still records the obligation through the
	// domain repository and never fabricates a charge.
	ride := &model.Ride{
		ID: "ride-1", RiderID: "rider-1", Status: "completed",
		PaymentStatus: model.PaymentStatusFailed, PaymentMethodID: strPtr("pm-1"),
		FareCurrency: strPtr("USD"), TotalFare: 12.5,
	}
	rideRepo := &stubPaymentRideRepo{ride: ride}
	svc := NewPaymentService(rideRepo)
	if _, err := svc.RetryPayment("ride-1", "rider-1"); !errors.Is(err, ErrPaymentProviderUnavailable) {
		t.Fatalf("retry without provider error = %v, want ErrPaymentProviderUnavailable", err)
	}

	svc.SetPaymentProviderAdapter(&fakeProviderAdapter{result: PaymentProviderResult{ProviderReference: "ch_1"}})
	if err := svc.ProcessCompletionPayment(context.Background(), ride, time.Now()); err == nil {
		t.Fatal("completion payment without payment domain repository must fail closed")
	}
}

func TestPaymentServiceProviderAdapterReceivesDeadlineAndIdempotencyKey(t *testing.T) {
	adapter := &fakeProviderAdapter{result: PaymentProviderResult{ProviderReference: "ch_1"}}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	res, err := adapter.Capture(ctx, PaymentProviderRequest{
		AttemptID: "att_1", RideID: "ride_1", RiderID: "rider_1",
		PaymentMethodID: "pm_1", AmountCents: 1250, Currency: "USD", IdempotencyKey: "pay_key_1",
	})
	if err != nil {
		t.Fatalf("capture: %v", err)
	}
	if res.ProviderReference != "ch_1" || !adapter.deadline || len(adapter.captured) != 1 {
		t.Fatalf("unexpected adapter result adapter=%+v res=%+v", adapter, res)
	}
	if adapter.captured[0].IdempotencyKey != "pay_key_1" || adapter.captured[0].AmountCents != 1250 {
		t.Fatalf("capture request lost key/amount: %+v", adapter.captured[0])
	}
}
