package service

import (
	"context"
	"errors"
	"testing"
	"time"

	"ride-hailing-api/internal/model"
	"ride-hailing-api/internal/repository"
	"ride-hailing-api/internal/websocket"
)

type fakeCancellationDomainRepo struct {
	repository.PaymentDomainRepository
	payment *model.Payment
	totals  *model.PaymentTotals
}

func (f *fakeCancellationDomainRepo) FindPaymentByRide(_ context.Context, rideID, kind string) (*model.Payment, error) {
	if f.payment == nil || f.payment.RideID != rideID || f.payment.Kind != kind {
		return nil, repository.ErrNotFound
	}
	cp := *f.payment
	if cp.PaymentMethodID != nil {
		v := *cp.PaymentMethodID
		cp.PaymentMethodID = &v
	}
	return &cp, nil
}

func (f *fakeCancellationDomainRepo) GetPaymentTotals(_ context.Context, _ string) (*model.PaymentTotals, error) {
	if f.totals == nil {
		return &model.PaymentTotals{Currency: f.payment.Currency, AmountCents: f.payment.AmountCents}, nil
	}
	cp := *f.totals
	return &cp, nil
}

type fakeCancellationAttemptRepo struct {
	repository.PaymentAttemptRepository
	domain      *fakeCancellationDomainRepo
	claimReq    repository.ClaimAttemptRequest
	finalizeReq repository.FinalizeAttemptRequest
	claims      int
	finalizes   int
	claimErr    error
	finalizeErr error
}

func (f *fakeCancellationAttemptRepo) ClaimAttempt(_ context.Context, req repository.ClaimAttemptRequest) (*model.PaymentAttempt, error) {
	f.claims++
	f.claimReq = req
	if f.claimErr != nil {
		return nil, f.claimErr
	}
	paymentID := ""
	if f.domain != nil && f.domain.payment != nil {
		paymentID = f.domain.payment.ID
	}
	return &model.PaymentAttempt{
		ID:                     "att-1",
		PaymentID:              &paymentID,
		RideID:                 req.RideID,
		RiderID:                req.RiderID,
		PaymentMethodID:        req.PaymentMethodID,
		Status:                 model.PaymentAttemptStatusProcessing,
		AmountCents:            req.AmountCents,
		Currency:               req.Currency,
		ProviderIdempotencyKey: "pay_key_1",
	}, nil
}

func (f *fakeCancellationAttemptRepo) FinalizeAttempt(_ context.Context, req repository.FinalizeAttemptRequest) (*model.PaymentAttempt, error) {
	f.finalizes++
	f.finalizeReq = req
	if f.finalizeErr != nil {
		return nil, f.finalizeErr
	}
	if f.domain != nil && f.domain.payment != nil {
		f.domain.payment.Status = req.Status
		f.domain.payment.FailureReason = req.FailureCode
	}
	return &model.PaymentAttempt{
		ID: req.AttemptID,
		PaymentID: func() *string {
			if f.domain != nil && f.domain.payment != nil {
				id := f.domain.payment.ID
				return &id
			}
			return nil
		}(),
		Status:           req.Status,
		ProviderChargeID: req.ProviderChargeID,
		FailureCode:      req.FailureCode,
	}, nil
}

func cancellationFeeFixture(t *testing.T) (*model.Ride, *model.Payment, *fakeCancellationDomainRepo, *fakeCancellationAttemptRepo) {
	t.Helper()
	method := "pm-1"
	ride := &model.Ride{
		ID:                   "ride-cancel-1",
		RiderID:              "rider-1",
		Status:               "cancelled",
		PaymentStatus:        model.PaymentStatusPending,
		PaymentMethodID:      &method,
		CancellationFeeCents: 350,
		CancellationCurrency: "USD",
	}
	payment := &model.Payment{
		ID:              "pay-cancel-1",
		RideID:          ride.ID,
		RiderID:         ride.RiderID,
		Kind:            model.PaymentKindCancellationFee,
		AmountCents:     350,
		Currency:        "USD",
		Status:          model.PaymentDomainStatusPending,
		PaymentMethodID: &method,
	}
	domain := &fakeCancellationDomainRepo{payment: payment}
	attempts := &fakeCancellationAttemptRepo{domain: domain}
	return ride, payment, domain, attempts
}

func TestRetryCancellationFeeChargesConfiguredProcessorWithoutTouchingRidePaymentStatus(t *testing.T) {
	ride, _, domain, attempts := cancellationFeeFixture(t)
	provider := &fakeProviderAdapter{result: PaymentProviderResult{ProviderReference: "ch_cancel_1"}}
	ps := NewPaymentService(&stubPaymentRideRepo{ride: ride})
	ps.SetPaymentDomainRepository(domain)
	ps.SetAttemptRepository(attempts)
	ps.SetPaymentProviderAdapter(provider)

	got, err := ps.RetryCancellationFee(ride.ID, ride.RiderID)
	if err != nil {
		t.Fatalf("RetryCancellationFee: %v", err)
	}
	if got == nil || got.Status != "cancelled" {
		t.Fatalf("returned ride = %+v", got)
	}
	if ride.PaymentStatus != model.PaymentStatusPending {
		t.Fatalf("cancellation fee attempt mutated ride.payment_status to %q", ride.PaymentStatus)
	}
	if attempts.claims != 1 || attempts.claimReq.Kind != model.PaymentKindCancellationFee ||
		attempts.claimReq.AmountCents != 350 || attempts.claimReq.Currency != "USD" ||
		attempts.claimReq.PaymentMethodID == nil || *attempts.claimReq.PaymentMethodID != "pm-1" {
		t.Fatalf("claim request = %+v (claims=%d)", attempts.claimReq, attempts.claims)
	}
	if len(provider.captured) != 1 {
		t.Fatalf("provider calls = %d, want 1", len(provider.captured))
	}
	captured := provider.captured[0]
	if captured.PaymentID != "pay-cancel-1" || captured.AmountCents != 350 || captured.Currency != "USD" ||
		captured.Reason != model.PaymentKindCancellationFee || captured.IdempotencyKey != "pay_key_1" {
		t.Errorf("provider request = %+v", captured)
	}
	if !provider.deadline {
		t.Error("provider capture missing bounded context deadline")
	}
	if attempts.finalizeReq.Status != model.PaymentAttemptStatusPaid || attempts.finalizeReq.ProviderChargeID != "ch_cancel_1" {
		t.Errorf("finalize request = %+v", attempts.finalizeReq)
	}
	if domain.payment.Status != model.PaymentDomainStatusPaid {
		t.Errorf("payment status = %q, want paid", domain.payment.Status)
	}
}

func TestRetryCancellationFeeDeclinePersistsFailedWithPublicCode(t *testing.T) {
	ride, _, domain, attempts := cancellationFeeFixture(t)
	provider := &fakeProviderAdapter{err: &PaymentFailureError{Reason: "card_declined"}}
	ps := NewPaymentService(&stubPaymentRideRepo{ride: ride})
	ps.SetPaymentDomainRepository(domain)
	ps.SetAttemptRepository(attempts)
	ps.SetPaymentProviderAdapter(provider)

	if _, err := ps.RetryCancellationFee(ride.ID, ride.RiderID); err != nil {
		t.Fatalf("decline should be persisted on the obligation, not returned as error: %v", err)
	}
	if attempts.finalizeReq.Status != model.PaymentAttemptStatusFailed ||
		attempts.finalizeReq.FailureCode != model.PaymentFailureCardDeclined {
		t.Errorf("finalize request = %+v", attempts.finalizeReq)
	}
	if domain.payment.Status != model.PaymentDomainStatusFailed ||
		domain.payment.FailureReason != model.PaymentFailureCardDeclined {
		t.Errorf("payment = %+v, want failed card_declined", domain.payment)
	}
	if ride.PaymentStatus != model.PaymentStatusPending {
		t.Errorf("ride.payment_status changed to %q on fee decline", ride.PaymentStatus)
	}
}

func TestRetryCancellationFeeRejectsUnavailableAndNonChargeableStates(t *testing.T) {
	t.Run("no provider answers payment unavailable without claiming an attempt", func(t *testing.T) {
		ride, _, domain, attempts := cancellationFeeFixture(t)
		ps := NewPaymentService(&stubPaymentRideRepo{ride: ride})
		ps.SetPaymentDomainRepository(domain)
		ps.SetAttemptRepository(attempts)
		if _, err := ps.RetryCancellationFee(ride.ID, ride.RiderID); !errors.Is(err, ErrPaymentProviderUnavailable) {
			t.Fatalf("err = %v, want ErrPaymentProviderUnavailable", err)
		}
		if attempts.claims != 0 {
			t.Fatalf("provider-less retry claimed %d attempts", attempts.claims)
		}
	})

	t.Run("foreign rider hidden", func(t *testing.T) {
		ride, _, domain, attempts := cancellationFeeFixture(t)
		ps := NewPaymentService(&stubPaymentRideRepo{ride: ride})
		ps.SetPaymentDomainRepository(domain)
		ps.SetAttemptRepository(attempts)
		ps.SetPaymentProviderAdapter(&fakeProviderAdapter{})
		if _, err := ps.RetryCancellationFee(ride.ID, "other-rider"); !errors.Is(err, ErrNotRideRider) {
			t.Fatalf("err = %v, want ErrNotRideRider", err)
		}
	})

	t.Run("zero fee not chargeable", func(t *testing.T) {
		ride, _, domain, attempts := cancellationFeeFixture(t)
		ride.CancellationFeeCents = 0
		ps := NewPaymentService(&stubPaymentRideRepo{ride: ride})
		ps.SetPaymentDomainRepository(domain)
		ps.SetAttemptRepository(attempts)
		ps.SetPaymentProviderAdapter(&fakeProviderAdapter{})
		if _, err := ps.RetryCancellationFee(ride.ID, ride.RiderID); !errors.Is(err, ErrCancellationFeeRetryNotAllowed) {
			t.Fatalf("err = %v, want ErrCancellationFeeRetryNotAllowed", err)
		}
	})

	t.Run("already paid not chargeable", func(t *testing.T) {
		ride, _, domain, attempts := cancellationFeeFixture(t)
		domain.payment.Status = model.PaymentDomainStatusPaid
		ps := NewPaymentService(&stubPaymentRideRepo{ride: ride})
		ps.SetPaymentDomainRepository(domain)
		ps.SetAttemptRepository(attempts)
		ps.SetPaymentProviderAdapter(&fakeProviderAdapter{})
		if _, err := ps.RetryCancellationFee(ride.ID, ride.RiderID); !errors.Is(err, ErrCancellationFeeRetryNotAllowed) {
			t.Fatalf("err = %v, want ErrCancellationFeeRetryNotAllowed", err)
		}
	})

	t.Run("no payment method not chargeable", func(t *testing.T) {
		ride, _, domain, attempts := cancellationFeeFixture(t)
		domain.payment.PaymentMethodID = nil
		ps := NewPaymentService(&stubPaymentRideRepo{ride: ride})
		ps.SetPaymentDomainRepository(domain)
		ps.SetAttemptRepository(attempts)
		ps.SetPaymentProviderAdapter(&fakeProviderAdapter{})
		if _, err := ps.RetryCancellationFee(ride.ID, ride.RiderID); !errors.Is(err, ErrCancellationFeeRetryNotAllowed) {
			t.Fatalf("err = %v, want ErrCancellationFeeRetryNotAllowed", err)
		}
	})

	t.Run("missing obligation not chargeable", func(t *testing.T) {
		ride, _, domain, attempts := cancellationFeeFixture(t)
		domain.payment = nil
		ps := NewPaymentService(&stubPaymentRideRepo{ride: ride})
		ps.SetPaymentDomainRepository(domain)
		ps.SetAttemptRepository(attempts)
		ps.SetPaymentProviderAdapter(&fakeProviderAdapter{})
		if _, err := ps.RetryCancellationFee(ride.ID, ride.RiderID); !errors.Is(err, ErrCancellationFeeRetryNotAllowed) {
			t.Fatalf("err = %v, want ErrCancellationFeeRetryNotAllowed", err)
		}
	})
}

func TestCancelRideWithReasonAttemptsConfiguredFeeProcessorAfterCommit(t *testing.T) {
	const riderID = "rider-1"
	ride := &model.Ride{
		ID: "ride-cancel-auto", RiderID: riderID, Status: "accepted",
		PaymentStatus: model.PaymentStatusPending,
	}
	rideRepo := &cancelRideRepo{ride: ride}
	feePayment := &model.Payment{
		ID: "pay-auto", RideID: ride.ID, RiderID: riderID, Kind: model.PaymentKindCancellationFee,
		AmountCents: 350, Currency: "USD", Status: model.PaymentDomainStatusPending,
		PaymentMethodID: strPtr("pm-1"),
	}
	domain := &fakeCancellationDomainRepo{payment: feePayment}
	attempts := &fakeCancellationAttemptRepo{domain: domain}
	provider := &fakeProviderAdapter{result: PaymentProviderResult{ProviderReference: "ch_auto_cancel"}}

	svc := NewRideService(rideRepo, nil, websocket.NewHub(), nil)
	svc.payments.SetPaymentDomainRepository(domain)
	svc.payments.SetAttemptRepository(attempts)
	svc.payments.SetPaymentProviderAdapter(provider)

	stub := &stubCancellationRepo{}
	stub.cancelFn = func(_ context.Context, req repository.CancelRideRequest) (*repository.CancelRideResult, error) {
		updated := *rideRepo.ride
		updated.Status = "cancelled"
		updated.CancelledBy = req.Actor
		updated.CancellationReasonCode = req.ReasonCode
		updated.CancellationReasonLabel = "Rider changed plans"
		updated.CancellationFeeCents = 350
		updated.CancellationCurrency = "USD"
		rideRepo.ride = &updated
		return &repository.CancelRideResult{
			Ride: &updated, FeeCents: 350, Currency: "USD",
			Reason: &model.CancellationReason{Code: req.ReasonCode, Label: "Rider changed plans"},
		}, nil
	}
	svc.SetCancellationRepository(stub)

	got, err := svc.CancelRideWithReason(ride.ID, "rider", riderID, CancellationInput{ReasonCode: model.CancellationReasonRiderChangedPlan})
	if err != nil {
		t.Fatalf("CancelRideWithReason: %v", err)
	}
	if got.Status != "cancelled" || got.CancellationFeeCents != 350 {
		t.Fatalf("cancelled ride = %+v", got)
	}
	if attempts.claims != 1 || attempts.claimReq.Kind != model.PaymentKindCancellationFee {
		t.Fatalf("attempt claim = %+v (claims=%d)", attempts.claimReq, attempts.claims)
	}
	if len(provider.captured) != 1 || provider.captured[0].Reason != model.PaymentKindCancellationFee ||
		provider.captured[0].AmountCents != 350 {
		t.Fatalf("provider captures = %+v", provider.captured)
	}
	if domain.payment.Status != model.PaymentDomainStatusPaid {
		t.Fatalf("cancellation fee payment status = %q, want paid", domain.payment.Status)
	}
	if got.PaymentStatus != model.PaymentStatusPending {
		t.Fatalf("ride.payment_status = %q, want unchanged pending", got.PaymentStatus)
	}
}

func TestProcessCancellationFeePaymentHonestyAndFailureSurfacing(t *testing.T) {
	t.Run("nil provider leaves pending untouched", func(t *testing.T) {
		ride, _, domain, attempts := cancellationFeeFixture(t)
		ps := NewPaymentService(&stubPaymentRideRepo{ride: ride})
		ps.SetPaymentDomainRepository(domain)
		ps.SetAttemptRepository(attempts)
		if err := ps.ProcessCancellationFeePayment(context.Background(), ride, time.Now()); err != nil {
			t.Fatalf("nil provider process: %v", err)
		}
		if attempts.claims != 0 || domain.payment.Status != model.PaymentDomainStatusPending {
			t.Fatalf("nil provider changed state: claims=%d status=%s", attempts.claims, domain.payment.Status)
		}
	})

	t.Run("configured provider charges and skips paid obligation", func(t *testing.T) {
		ride, _, domain, attempts := cancellationFeeFixture(t)
		provider := &fakeProviderAdapter{result: PaymentProviderResult{ProviderReference: "ch_auto"}}
		ps := NewPaymentService(&stubPaymentRideRepo{ride: ride})
		ps.SetPaymentDomainRepository(domain)
		ps.SetAttemptRepository(attempts)
		ps.SetPaymentProviderAdapter(provider)
		if err := ps.ProcessCancellationFeePayment(context.Background(), ride, time.Now()); err != nil {
			t.Fatalf("process: %v", err)
		}
		if attempts.claims != 1 || domain.payment.Status != model.PaymentDomainStatusPaid {
			t.Fatalf("claims=%d status=%s, want 1/paid", attempts.claims, domain.payment.Status)
		}
		if ride.PaymentStatus != model.PaymentStatusPending {
			t.Fatalf("ride.payment_status = %q, want unchanged pending", ride.PaymentStatus)
		}
		if err := ps.ProcessCancellationFeePayment(context.Background(), ride, time.Now()); err != nil {
			t.Fatalf("second process: %v", err)
		}
		if attempts.claims != 1 {
			t.Fatalf("paid obligation was recharged: claims=%d", attempts.claims)
		}
	})

	t.Run("active attempt is left alone", func(t *testing.T) {
		ride, _, domain, attempts := cancellationFeeFixture(t)
		attempts.claimErr = repository.ErrPaymentAttemptInProgress
		ps := NewPaymentService(&stubPaymentRideRepo{ride: ride})
		ps.SetPaymentDomainRepository(domain)
		ps.SetAttemptRepository(attempts)
		ps.SetPaymentProviderAdapter(&fakeProviderAdapter{})
		if err := ps.ProcessCancellationFeePayment(context.Background(), ride, time.Now()); err != nil {
			t.Fatalf("active attempt process error = %v, want nil skip", err)
		}
		if attempts.finalizes != 0 {
			t.Fatalf("active attempt finalized %d times", attempts.finalizes)
		}
	})

	t.Run("finalize persistence failure surfaces", func(t *testing.T) {
		ride, _, domain, attempts := cancellationFeeFixture(t)
		attempts.finalizeErr = errors.New("injected finalize failure")
		ps := NewPaymentService(&stubPaymentRideRepo{ride: ride})
		ps.SetPaymentDomainRepository(domain)
		ps.SetAttemptRepository(attempts)
		ps.SetPaymentProviderAdapter(&fakeProviderAdapter{result: PaymentProviderResult{ProviderReference: "ch_1"}})
		if err := ps.ProcessCancellationFeePayment(context.Background(), ride, time.Now()); err == nil {
			t.Fatal("finalize failure was swallowed")
		}
		if domain.payment.Status != model.PaymentDomainStatusPending {
			t.Fatalf("payment status = %q after failed finalize, want pending", domain.payment.Status)
		}
	})
}
