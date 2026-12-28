package repository

import (
	"context"
	"encoding/json"
	"testing"
	"time"

	"ride-hailing-api/internal/model"
)

func TestPrepareOutboxEventNormalizes(t *testing.T) {
	now := time.Date(2026, 12, 28, 12, 0, 0, 0, time.UTC)
	dedup := "  ride:1:accepted  "
	event := &model.OutboxEvent{
		AggregateType: " ride ",
		AggregateID:   " ride-1 ",
		EventType:     " ride.updated ",
		Payload:       json.RawMessage(` {"status":"accepted"} `),
		DedupKey:      &dedup,
		Status:        "",
		Attempts:      9,
		LastError:     "stale",
		MaxAttempts:   0,
	}
	if err := prepareOutboxEvent(event, now); err != nil {
		t.Fatalf("prepareOutboxEvent: %v", err)
	}
	if event.AggregateType != "ride" || event.AggregateID != "ride-1" ||
		event.EventType != "ride.updated" {
		t.Errorf("trimmed fields = %q/%q/%q", event.AggregateType, event.AggregateID, event.EventType)
	}
	if string(event.Payload) != `{"status":"accepted"}` {
		t.Errorf("payload = %s", event.Payload)
	}
	if event.DedupKey == nil || *event.DedupKey != "ride:1:accepted" {
		t.Errorf("dedup key = %v", event.DedupKey)
	}
	if event.Status != model.OutboxStatusPending ||
		event.MaxAttempts != model.DefaultOutboxMaxAttempts ||
		event.Attempts != 0 || event.LastError != "" {
		t.Errorf("normalized lifecycle = %+v", event)
	}
	if !event.AvailableAt.Equal(now) {
		t.Errorf("AvailableAt = %v, want %v", event.AvailableAt, now)
	}
	if event.ClaimedBy != nil || event.ClaimedAt != nil || event.LeaseUntil != nil || event.ProcessedAt != nil {
		t.Errorf("claim fields not cleared: %+v", event)
	}
}

func TestPrepareOutboxEventRejectsInvalid(t *testing.T) {
	now := time.Now().UTC()
	cases := []struct {
		name  string
		event *model.OutboxEvent
	}{
		{"nil", nil},
		{"missing aggregate type", &model.OutboxEvent{AggregateID: "1", EventType: "x"}},
		{"missing aggregate id", &model.OutboxEvent{AggregateType: "ride", EventType: "x"}},
		{"missing event type", &model.OutboxEvent{AggregateType: "ride", AggregateID: "1"}},
		{"payload array", &model.OutboxEvent{AggregateType: "ride", AggregateID: "1", EventType: "x", Payload: json.RawMessage(`[]`)}},
		{"non-pending status", &model.OutboxEvent{AggregateType: "ride", AggregateID: "1", EventType: "x", Status: model.OutboxStatusProcessed}},
		{"negative max attempts", &model.OutboxEvent{AggregateType: "ride", AggregateID: "1", EventType: "x", MaxAttempts: -1}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if err := prepareOutboxEvent(tc.event, now); err == nil {
				t.Fatal("expected error")
			}
		})
	}
}

func TestOutboxRepoNilHandling(t *testing.T) {
	ctx := context.Background()
	var repo *OutboxRepo
	if err := repo.Enqueue(ctx, &model.OutboxEvent{}); err == nil {
		t.Fatal("nil repo Enqueue = nil error")
	}
	if _, err := repo.Claim(ctx, OutboxClaimRequest{ClaimerID: "w1"}); err == nil {
		t.Fatal("nil repo Claim = nil error")
	}
	if err := repo.FinalizeSuccess(ctx, "id", "w1", time.Now()); err == nil {
		t.Fatal("nil repo FinalizeSuccess = nil error")
	}
	if _, err := repo.FinalizeFailure(ctx, OutboxFailureRequest{ID: "id", ClaimerID: "w1"}); err == nil {
		t.Fatal("nil repo FinalizeFailure = nil error")
	}
	if _, err := repo.GetByID(ctx, "id"); err == nil {
		t.Fatal("nil repo GetByID = nil error")
	}
	if _, err := repo.GetByDedupKey(ctx, "k"); err == nil {
		t.Fatal("nil repo GetByDedupKey = nil error")
	}

	repo = NewOutboxRepo(nil)
	if err := repo.Enqueue(ctx, nil); err == nil {
		t.Fatal("unconfigured repo Enqueue = nil error")
	}
	if err := repo.EnqueueTx(ctx, nil, &model.OutboxEvent{}); err == nil {
		t.Fatal("nil tx EnqueueTx = nil error")
	}
}
