//go:build integration

package repository

import (
	"context"
	"encoding/json"
	"testing"
	"time"

	"ride-hailing-api/internal/model"
)

func TestOutboxTraceParentRoundTripsThroughMigration045(t *testing.T) {
	db := setupOutboxSchema(t)
	repo := NewOutboxRepo(db)
	ctx := context.Background()
	now := time.Date(2026, 12, 28, 12, 0, 0, 0, time.UTC)
	repo.now = func() time.Time { return now }

	traceparent := "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01"
	event := &model.OutboxEvent{
		AggregateType: "ride",
		AggregateID:   "ride-trace-1",
		EventType:     "ride.updated",
		Payload:       json.RawMessage(`{"status":"pending"}`),
		TraceParent:   traceparent,
	}
	if err := repo.Enqueue(ctx, event); err != nil {
		t.Fatalf("Enqueue: %v", err)
	}
	loaded, err := repo.GetByID(ctx, event.ID)
	if err != nil {
		t.Fatalf("GetByID: %v", err)
	}
	if loaded.TraceParent != traceparent {
		t.Fatalf("TraceParent = %q, want %q", loaded.TraceParent, traceparent)
	}
	claimed, err := repo.Claim(ctx, OutboxClaimRequest{ClaimerID: "worker-trace", Limit: 1, Now: now})
	if err != nil {
		t.Fatalf("Claim: %v", err)
	}
	if len(claimed) != 1 || claimed[0].TraceParent != traceparent {
		t.Fatalf("claimed = %+v, want traceparent %q", claimed, traceparent)
	}
}
