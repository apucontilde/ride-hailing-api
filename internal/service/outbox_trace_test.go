package service

import (
	"context"
	"encoding/json"
	"sync"
	"testing"
	"time"

	"ride-hailing-api/internal/model"
	"ride-hailing-api/internal/observability"
)

type outboxSpanCapture struct {
	mu    sync.Mutex
	spans []observability.SpanData
}

func (c *outboxSpanCapture) ObserveSpan(data observability.SpanData) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.spans = append(c.spans, data)
}

func TestOutboxCapturesProducerTraceAndRelayContinuesIt(t *testing.T) {
	now := time.Date(2026, 12, 28, 12, 0, 0, 0, time.UTC)
	repo := &fakeOutboxRepo{}
	svc := NewOutboxService(repo, OutboxDispatcherFunc(func(context.Context, model.OutboxEvent) error { return nil }))
	svc.SetClaimerID("worker-test")
	svc.SetClock(func() time.Time { return now })

	observer := &outboxSpanCapture{}
	tracer := observability.NewTracer("test", 1.0)
	tracer.SetObserver(observer)
	rt := observability.NewRuntime(observability.Options{
		Tracer:  tracer,
		Metrics: observability.NewRegistry(),
		Logger:  observability.NewLogger(observability.LogFormatText),
	})
	traceparent := "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01"
	ctx := observability.WithRuntime(context.Background(), rt)
	ctx = observability.ContextWithTraceParent(ctx, traceparent)

	event := &model.OutboxEvent{
		AggregateType: "ride",
		AggregateID:   "ride-1",
		EventType:     "ride.updated",
		Payload:       json.RawMessage(`{"status":"pending"}`),
	}
	if err := svc.Enqueue(ctx, event); err != nil {
		t.Fatalf("Enqueue: %v", err)
	}
	if event.TraceParent != traceparent {
		t.Fatalf("TraceParent = %q, want %q", event.TraceParent, traceparent)
	}

	repo.claimEvents = []model.OutboxEvent{*event}
	var receivedTrace observability.TraceContext
	var receivedOK bool
	svc2 := NewOutboxService(repo, OutboxDispatcherFunc(func(dctx context.Context, _ model.OutboxEvent) error {
		receivedTrace, receivedOK = observability.TraceContextFromContext(dctx)
		return nil
	}))
	svc2.SetClaimerID("worker-test")
	svc2.SetClock(func() time.Time { return now })
	runCtx := observability.WithRuntime(context.Background(), rt)
	if _, err := svc2.RunOnce(runCtx); err != nil {
		t.Fatalf("RunOnce: %v", err)
	}
	if !receivedOK || receivedTrace.TraceID != "4bf92f3577b34da6a3ce929d0e0e4736" {
		t.Fatalf("relay did not continue producer trace: tc=%+v ok=%v", receivedTrace, receivedOK)
	}
	if len(observer.spans) != 1 {
		t.Fatalf("observed %d spans, want 1", len(observer.spans))
	}
	span := observer.spans[0]
	if span.Name != "outbox.dispatch" || span.TraceID != "4bf92f3577b34da6a3ce929d0e0e4736" || span.ParentSpanID != "00f067aa0ba902b7" {
		t.Errorf("outbox span = %+v", span)
	}
	if span.Attributes["outbox.event_type"] != "ride.updated" || span.Attributes["outbox.aggregate_id"] != "ride-1" {
		t.Errorf("outbox span attributes = %#v", span.Attributes)
	}
}
