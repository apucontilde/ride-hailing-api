package service

import (
	"context"
	"errors"
	"testing"
	"time"

	"ride-hailing-api/internal/model"
)

func TestChargeAttemptRejectsCashBeforeNilProvider(t *testing.T) {
	methodID := "pm-1"
	cashRide := &model.Ride{
		ID:                "ride-cash",
		RiderID:           "rider-1",
		PaymentMethodType: model.PaymentMethodTypeCash,
		PaymentMethodID:   &methodID,
	}
	cardRide := &model.Ride{
		ID:                "ride-card",
		RiderID:           "rider-1",
		PaymentMethodType: model.PaymentMethodTypeCard,
		PaymentMethodID:   &methodID,
	}

	t.Run("cash ride rejected with nil provider and saved method id", func(t *testing.T) {
		svc := NewPaymentService(nil)
		err := svc.chargeAttempt(context.Background(), cashRide, nil, time.Now())
		if !errors.Is(err, ErrCashPaymentAttemptNotAllowed) {
			t.Fatalf("err = %v, want ErrCashPaymentAttemptNotAllowed", err)
		}
	})

	t.Run("cash ride rejected with cash fare obligation", func(t *testing.T) {
		svc := NewPaymentService(nil)
		payment := &model.Payment{
			ID:          "pay-cash",
			RideID:      cashRide.ID,
			Kind:        model.PaymentKindRideFare,
			MethodType:  model.PaymentMethodTypeCash,
			AmountCents: 1250,
			Currency:    "USD",
		}
		err := svc.chargeAttempt(context.Background(), cashRide, payment, time.Now())
		if !errors.Is(err, ErrCashPaymentAttemptNotAllowed) {
			t.Fatalf("err = %v, want ErrCashPaymentAttemptNotAllowed", err)
		}
	})

	t.Run("cash cancellation fee obligation rejected", func(t *testing.T) {
		svc := NewPaymentService(nil)
		payment := &model.Payment{
			ID:          "pay-cancel",
			RideID:      cardRide.ID,
			Kind:        model.PaymentKindCancellationFee,
			MethodType:  model.PaymentMethodTypeCash,
			AmountCents: 350,
			Currency:    "USD",
		}
		err := svc.chargeAttempt(context.Background(), cardRide, payment, time.Now())
		if err == nil || errors.Is(err, ErrCashPaymentAttemptNotAllowed) {
			t.Fatalf("err = %v, want non-ride-fare cash obligation rejection", err)
		}
	})

	t.Run("nil provider card ride remains honest pending", func(t *testing.T) {
		svc := NewPaymentService(nil)
		if err := svc.chargeAttempt(context.Background(), cardRide, nil, time.Now()); err != nil {
			t.Fatalf("nil provider card charge err = %v, want nil", err)
		}
	})
}
