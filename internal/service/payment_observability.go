package service

import (
	"context"
	"log"
)

// PaymentMetricEvent is one structured payment-domain operational signal:
// failed webhooks, unmatched/mismatched settlements, unresolved processing
// attempts, failed payments and open disputes.
type PaymentMetricEvent struct {
	Kind      string
	Provider  string
	EventID   string
	PaymentID string
	RideID    string
	Outcome   string
	Count     int64
	Error     string
}

// PaymentObserver is the alerting/metrics seam. Implementations must be cheap
// and non-blocking; the default logs a structured line so failures are visible
// without an external metrics backend.
type PaymentObserver interface {
	ObservePayment(ctx context.Context, event PaymentMetricEvent)
}

// PaymentObserverFunc adapts a function to PaymentObserver.
type PaymentObserverFunc func(ctx context.Context, event PaymentMetricEvent)

func (f PaymentObserverFunc) ObservePayment(ctx context.Context, event PaymentMetricEvent) {
	if f != nil {
		f(ctx, event)
	}
}

// LogPaymentObserver is the safe default observer.
type LogPaymentObserver struct{}

func (LogPaymentObserver) ObservePayment(_ context.Context, event PaymentMetricEvent) {
	log.Printf("[payments] metric=%s provider=%s event=%s payment=%s ride=%s outcome=%s count=%d err=%s",
		event.Kind, event.Provider, event.EventID, event.PaymentID, event.RideID,
		event.Outcome, event.Count, event.Error)
}
