package repository

import (
	"testing"
	"time"

	"ride-hailing-api/internal/model"
)

func TestPrepareOutboxEventTraceParentValidation(t *testing.T) {
	now := time.Now().UTC()
	event := &model.OutboxEvent{
		AggregateType: "ride", AggregateID: "r1", EventType: "ride.updated",
		TraceParent: "not-a-traceparent",
	}
	if err := prepareOutboxEvent(event, now); err != nil {
		t.Fatalf("prepareOutboxEvent: %v", err)
	}
	if event.TraceParent != "" {
		t.Fatalf("invalid traceparent persisted: %q", event.TraceParent)
	}
	valid := "00-4BF92F3577B34DA6A3CE929D0E0E4736-00F067AA0BA902B7-01"
	event = &model.OutboxEvent{
		AggregateType: "ride", AggregateID: "r1", EventType: "ride.updated",
		TraceParent: valid,
	}
	if err := prepareOutboxEvent(event, now); err != nil {
		t.Fatalf("prepareOutboxEvent: %v", err)
	}
	if event.TraceParent != "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01" {
		t.Fatalf("traceparent not canonicalized: %q", event.TraceParent)
	}
}
