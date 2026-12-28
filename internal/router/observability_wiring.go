package router

import (
	"context"
	"time"

	"ride-hailing-api/internal/model"
	"ride-hailing-api/internal/observability"
	"ride-hailing-api/internal/service"
	"ride-hailing-api/internal/service/push"
	"ride-hailing-api/internal/state"
)

// This file wires the API's observability seams (payment observer, outbox
// observer, state/rate-limit observer, routing/dispatch outcome hooks, WS
// presence gauge, and tracing decorators around external payment/push
// providers) into the in-process Runtime's structured logger/metrics/tracer.
// It adds no external metrics/tracing service dependency.

func paymentObserverFor(rt *observability.Runtime) service.PaymentObserver {
	return service.PaymentObserverFunc(func(ctx context.Context, event service.PaymentMetricEvent) {
		metrics := rt.Metrics()
		metrics.Counter("payment_events_total", "Payment-domain operational events by kind/provider/outcome", "kind", "provider", "outcome").
			Inc(map[string]string{"kind": event.Kind, "provider": event.Provider, "outcome": event.Outcome})
		if event.Count > 0 {
			metrics.Counter("payment_event_count_total", "Payment-domain operational event units by kind/provider/outcome", "kind", "provider", "outcome").
				Add(map[string]string{"kind": event.Kind, "provider": event.Provider, "outcome": event.Outcome}, float64(event.Count))
		}
		fields := map[string]any{
			"event":      "payment_metric",
			"kind":       event.Kind,
			"provider":   event.Provider,
			"outcome":    event.Outcome,
			"event_id":   event.EventID,
			"payment_id": event.PaymentID,
			"ride_id":    event.RideID,
			"count":      event.Count,
		}
		if event.Error != "" {
			fields["error"] = event.Error
		}
		if tc, ok := observability.TraceContextFromContext(ctx); ok {
			fields["trace_id"] = tc.TraceID
		}
		rt.Logger().Log("INFO", "payment metric", fields)
	})
}

func outboxObserverFor(rt *observability.Runtime) service.OutboxObserver {
	lagBuckets := []float64{1, 5, 15, 60, 300, 1800, 3600}
	return service.OutboxObserverFunc(func(ctx context.Context, event model.OutboxEvent, outcome service.OutboxOutcome, err error) {
		metrics := rt.Metrics()
		labels := map[string]string{
			"event_type":     event.EventType,
			"aggregate_type": event.AggregateType,
			"outcome":        string(outcome),
		}
		metrics.Counter("outbox_events_total", "Outbox relay event outcomes by event/aggregate/outcome", "event_type", "aggregate_type", "outcome").Inc(labels)
		if outcome != service.OutboxOutcomeDelivered {
			metrics.Counter("outbox_failures_total", "Outbox relay failure outcomes by event_type/outcome", "event_type", "outcome").
				Inc(map[string]string{"event_type": event.EventType, "outcome": string(outcome)})
		}
		if !event.CreatedAt.IsZero() {
			lag := time.Since(event.CreatedAt).Seconds()
			if lag < 0 {
				lag = 0
			}
			metrics.Histogram("outbox_event_lag_seconds", "Age of an outbox event when its relay outcome is observed", lagBuckets, "outcome").
				Observe(map[string]string{"outcome": string(outcome)}, lag)
		}
		if outcome != service.OutboxOutcomeDelivered {
			fields := map[string]any{
				"event":          "outbox_metric",
				"outbox_id":      event.ID,
				"event_type":     event.EventType,
				"aggregate_type": event.AggregateType,
				"aggregate_id":   event.AggregateID,
				"outcome":        string(outcome),
				"attempts":       event.Attempts,
			}
			if tc, ok := observability.ParseTraceParent(event.TraceParent); ok {
				fields["trace_id"] = tc.TraceID
			}
			if err != nil {
				fields["error"] = err.Error()
			}
			rt.Logger().Error("outbox failure", fields)
		}
	})
}

func stateObserverFor(rt *observability.Runtime) state.Observer {
	return state.ObserverFunc(func(ctx context.Context, event state.Event) {
		metrics := rt.Metrics()
		labels := map[string]string{
			"component": event.Component,
			"op":        event.Op,
			"outcome":   event.Outcome,
		}
		metrics.Counter("state_events_total", "Shared-state store/falls/rate-limit events by component/op/outcome", "component", "op", "outcome").Inc(labels)
		if event.Component == "rate_limit" {
			switch event.Outcome {
			case "store_error":
				metrics.Counter("rate_limit_store_failures_total", "Rate-limit store failures").Inc(nil)
			case "fail_open":
				metrics.Counter("rate_limit_fail_open_total", "Rate-limit requests allowed despite store outage").Inc(nil)
			case "fail_closed":
				metrics.Counter("rate_limit_fail_closed_total", "Rate-limit requests rejected with 503 due to store outage").Inc(nil)
			case "limited":
				metrics.Counter("rate_limit_limited_total", "Rate-limit requests rejected with 429").Inc(nil)
			}
		}
		if event.Outcome == "store_error" {
			fields := map[string]any{
				"event":       "state_metric",
				"component":   event.Component,
				"op":          event.Op,
				"outcome":     event.Outcome,
				"instance_id": event.InstanceID,
			}
			if event.Err != nil {
				fields["error"] = event.Err.Error()
			}
			rt.Logger().Error("state store failure", fields)
		}
	})
}

func dispatchOutcomeObserverFor(rt *observability.Runtime) func(rideID, outcome string, candidates int) {
	return func(rideID, outcome string, candidates int) {
		rt.Metrics().Counter("dispatch_offer_outcomes_total", "Dispatch attempt terminal outcomes", "outcome").
			Inc(map[string]string{"outcome": outcome})
		rt.Logger().Log("INFO", "dispatch outcome", map[string]any{
			"event":      "dispatch_outcome",
			"ride_id":    rideID,
			"outcome":    outcome,
			"candidates": candidates,
		})
	}
}

func routeOutcomeObserverFor(rt *observability.Runtime) func(outcome string) {
	return func(outcome string) {
		rt.Metrics().Counter("routing_route_outcomes_total", "Routing GetRoute outcomes (route/estimate/error/empty)", "outcome").
			Inc(map[string]string{"outcome": outcome})
	}
}

func presenceGaugeFor(rt *observability.Runtime) func(role string, delta int) {
	gauge := rt.Metrics().Gauge("ws_connections", "Active local WebSocket connections by role", "role")
	return func(role string, delta int) {
		gauge.Add(map[string]string{"role": role}, float64(delta))
	}
}

// observedPaymentProcessor decorates the PaymentProcessor seam with a span and
// attempt-outcome metric. It deliberately logs no card data or provider text.
type observedPaymentProcessor struct {
	rt    *observability.Runtime
	inner service.PaymentProcessor
}

func wrapPaymentProcessor(rt *observability.Runtime, p service.PaymentProcessor) service.PaymentProcessor {
	if p == nil {
		return nil
	}
	return &observedPaymentProcessor{rt: rt, inner: p}
}

func (p *observedPaymentProcessor) Charge(ctx context.Context, req service.ChargeRequest) (service.ChargeResult, error) {
	ctx, span := p.rt.Tracer().StartSpan(ctx, "payment.charge", observability.SpanKindClient,
		observability.Attr("payment.attempt_id", req.AttemptID),
		observability.Attr("payment.ride_id", req.RideID),
		observability.Attr("payment.amount_cents", req.AmountCents),
		observability.Attr("payment.currency", req.Currency),
	)
	res, err := p.inner.Charge(ctx, req)
	outcome := "succeeded"
	switch {
	case err != nil:
		outcome = "error"
	case res.FailureCode != "":
		outcome = "failed"
	}
	span.SetAttribute("payment.outcome", outcome)
	if err != nil {
		span.End(err)
	} else {
		span.End(nil)
	}
	p.rt.Metrics().Counter("payment_attempt_outcomes_total", "Payment processor charge attempt outcomes", "outcome").
		Inc(map[string]string{"outcome": outcome})
	return res, err
}

// observedPaymentProviderAdapter decorates the full provider adapter seam with
// sanitized spans and per-operation outcome metrics.
type observedPaymentProviderAdapter struct {
	rt    *observability.Runtime
	inner service.PaymentProviderAdapter
}

func wrapPaymentProviderAdapter(rt *observability.Runtime, a service.PaymentProviderAdapter) service.PaymentProviderAdapter {
	if a == nil {
		return nil
	}
	return &observedPaymentProviderAdapter{rt: rt, inner: a}
}

func (a *observedPaymentProviderAdapter) observe(ctx context.Context, op string, req service.PaymentProviderRequest, fn func(context.Context, service.PaymentProviderRequest) (service.PaymentProviderResult, error)) (service.PaymentProviderResult, error) {
	ctx, span := a.rt.Tracer().StartSpan(ctx, "payment.provider."+op, observability.SpanKindClient,
		observability.Attr("payment.operation", op),
		observability.Attr("payment.payment_id", req.PaymentID),
		observability.Attr("payment.attempt_id", req.AttemptID),
		observability.Attr("payment.amount_cents", req.AmountCents),
		observability.Attr("payment.currency", req.Currency),
	)
	res, err := fn(ctx, req)
	outcome := "succeeded"
	if err != nil || res.FailureCode != "" {
		outcome = "failed"
	}
	if err != nil {
		span.End(err)
	} else {
		span.End(nil)
	}
	span.SetAttribute("payment.operation_outcome", outcome)
	a.rt.Metrics().Counter("payment_provider_operations_total", "External payment provider operations by operation/outcome", "operation", "outcome").
		Inc(map[string]string{"operation": op, "outcome": outcome})
	return res, err
}

func (a *observedPaymentProviderAdapter) Authorize(ctx context.Context, req service.PaymentProviderRequest) (service.PaymentProviderResult, error) {
	return a.observe(ctx, "authorize", req, a.inner.Authorize)
}

func (a *observedPaymentProviderAdapter) Capture(ctx context.Context, req service.PaymentProviderRequest) (service.PaymentProviderResult, error) {
	return a.observe(ctx, "capture", req, a.inner.Capture)
}

func (a *observedPaymentProviderAdapter) Refund(ctx context.Context, req service.PaymentProviderRequest) (service.PaymentProviderResult, error) {
	return a.observe(ctx, "refund", req, a.inner.Refund)
}

func (a *observedPaymentProviderAdapter) Void(ctx context.Context, req service.PaymentProviderRequest) (service.PaymentProviderResult, error) {
	return a.observe(ctx, "void", req, a.inner.Void)
}

func (a *observedPaymentProviderAdapter) LookupStatus(ctx context.Context, req service.PaymentProviderRequest) (service.PaymentProviderResult, error) {
	return a.observe(ctx, "lookup_status", req, a.inner.LookupStatus)
}

// observedPushProvider decorates the push provider with a sanitized span and
// delivery outcome metric. It never attaches the device token or message body
// to spans/logs/metrics.
type observedPushProvider struct {
	rt    *observability.Runtime
	inner push.Provider
}

func wrapPushProvider(rt *observability.Runtime, p push.Provider) push.Provider {
	if p == nil {
		p = push.NewLogProvider()
	}
	return &observedPushProvider{rt: rt, inner: p}
}

func (p *observedPushProvider) Send(ctx context.Context, token, platform string, msg push.Message) error {
	ctx, span := p.rt.Tracer().StartSpan(ctx, "push.send", observability.SpanKindClient,
		observability.Attr("push.platform", platform),
	)
	err := p.inner.Send(ctx, token, platform, msg)
	outcome := "succeeded"
	if err != nil {
		outcome = "failed"
		span.End(err)
	} else {
		span.End(nil)
	}
	p.rt.Metrics().Counter("push_deliveries_total", "Push provider deliveries by platform/outcome", "platform", "outcome").
		Inc(map[string]string{"platform": platform, "outcome": outcome})
	return err
}
