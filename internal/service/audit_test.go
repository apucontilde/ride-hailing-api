package service

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"

	"ride-hailing-api/internal/model"
)

type fakeAuditRecorder struct {
	entries []*model.AuditLog
	err     error
}

func (f *fakeAuditRecorder) Record(_ context.Context, entry *model.AuditLog) error {
	if f.err != nil {
		return f.err
	}
	f.entries = append(f.entries, entry)
	return nil
}

func TestAuditServiceRecordsSanitizedEntry(t *testing.T) {
	rec := &fakeAuditRecorder{}
	svc := NewAuditService(rec)
	ctx := WithRequestID(context.Background(), "req-from-ctx")

	err := svc.Record(ctx, AuditEntry{
		ActorID:      "  user-1 ",
		ActorRole:    " support ",
		ActorScope:   " payments:read ",
		Action:       " payment_method.read ",
		ResourceType: " payment_method ",
		ResourceID:   " pm-1 ",
		Outcome:      " SUCCESS ",
		Metadata: map[string]any{
			"brand":       "visa",
			"last4":       "4242",
			"card_number": "4242 4242 4242 4242",
			"password":    "hunter2",
		},
	})
	if err != nil {
		t.Fatalf("Record: %v", err)
	}
	if len(rec.entries) != 1 {
		t.Fatalf("recorded %d entries, want 1", len(rec.entries))
	}
	got := rec.entries[0]
	if got.ActorID == nil || *got.ActorID != "user-1" {
		t.Errorf("ActorID = %v, want user-1", got.ActorID)
	}
	if got.ActorRole != "support" || got.ActorScope != "payments:read" {
		t.Errorf("role/scope = %q/%q", got.ActorRole, got.ActorScope)
	}
	if got.Action != "payment_method.read" || got.ResourceType != "payment_method" ||
		got.ResourceID != "pm-1" || got.Outcome != model.AuditOutcomeSuccess {
		t.Errorf("normalized entry = %+v", got)
	}
	if got.RequestID != "req-from-ctx" {
		t.Errorf("RequestID = %q, want req-from-ctx", got.RequestID)
	}
	meta := string(got.Metadata)
	if strings.Contains(meta, "4242 4242 4242 4242") || strings.Contains(meta, "hunter2") {
		t.Fatalf("metadata not sanitized: %s", meta)
	}
	var parsed map[string]any
	if err := json.Unmarshal(got.Metadata, &parsed); err != nil {
		t.Fatalf("metadata JSON: %v", err)
	}
	if parsed["brand"] != "visa" || parsed["last4"] != "4242" {
		t.Errorf("safe metadata changed: %#v", parsed)
	}
	if parsed["card_number"] != model.AuditRedactedValue ||
		parsed["password"] != model.AuditRedactedValue {
		t.Errorf("sensitive metadata not redacted: %#v", parsed)
	}
}

func TestAuditServiceSystemEntryAndExplicitRequestID(t *testing.T) {
	rec := &fakeAuditRecorder{}
	svc := NewAuditService(rec)
	ctx := WithRequestID(context.Background(), "ctx-req")
	if err := svc.Record(ctx, AuditEntry{
		Action:       "outbox.relay",
		ResourceType: "outbox_event",
		ResourceID:   "evt-1",
		RequestID:    "explicit-req",
		Outcome:      model.AuditOutcomeSystem,
	}); err != nil {
		t.Fatalf("Record: %v", err)
	}
	got := rec.entries[0]
	if got.ActorID != nil {
		t.Errorf("ActorID = %v, want nil for system entry", *got.ActorID)
	}
	if got.RequestID != "explicit-req" {
		t.Errorf("RequestID = %q, want explicit-req", got.RequestID)
	}
}

func TestAuditServiceValidation(t *testing.T) {
	cases := []struct {
		name  string
		entry AuditEntry
	}{
		{
			name:  "empty action",
			entry: AuditEntry{ResourceType: "ride", ResourceID: "r1", Outcome: model.AuditOutcomeSuccess},
		},
		{
			name:  "action with whitespace",
			entry: AuditEntry{Action: "ride update", ResourceType: "ride", ResourceID: "r1", Outcome: model.AuditOutcomeSuccess},
		},
		{
			name:  "action too long",
			entry: AuditEntry{Action: strings.Repeat("a", 129), ResourceType: "ride", ResourceID: "r1", Outcome: model.AuditOutcomeSuccess},
		},
		{
			name:  "control char in action",
			entry: AuditEntry{Action: "ride\nupdate", ResourceType: "ride", ResourceID: "r1", Outcome: model.AuditOutcomeSuccess},
		},
		{
			name:  "missing outcome",
			entry: AuditEntry{Action: "ride.update", ResourceType: "ride", ResourceID: "r1"},
		},
		{
			name:  "bad outcome",
			entry: AuditEntry{Action: "ride.update", ResourceType: "ride", ResourceID: "r1", Outcome: "ok"},
		},
		{
			name:  "missing resource type",
			entry: AuditEntry{Action: "ride.update", ResourceID: "r1", Outcome: model.AuditOutcomeSuccess},
		},
		{
			name:  "missing resource id",
			entry: AuditEntry{Action: "ride.update", ResourceType: "ride", Outcome: model.AuditOutcomeSuccess},
		},
		{
			name:  "control char in resource id",
			entry: AuditEntry{Action: "ride.update", ResourceType: "ride", ResourceID: "r\x001", Outcome: model.AuditOutcomeSuccess},
		},
		{
			name:  "oversized metadata",
			entry: AuditEntry{Action: "ride.update", ResourceType: "ride", ResourceID: "r1", Outcome: model.AuditOutcomeSuccess, Metadata: map[string]any{"blob": strings.Repeat("x", model.MaxAuditMetadataBytes+1)}},
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			rec := &fakeAuditRecorder{}
			svc := NewAuditService(rec)
			err := svc.Record(context.Background(), tc.entry)
			if err == nil {
				t.Fatal("expected validation error")
			}
			if !errors.Is(err, ErrInvalidAuditEntry) {
				t.Errorf("error = %v, want ErrInvalidAuditEntry", err)
			}
			var verr *ValidationError
			if !errors.As(err, &verr) {
				t.Errorf("error type = %T, want *ValidationError", err)
			}
			if len(rec.entries) != 0 {
				t.Fatal("invalid entry must not reach repository")
			}
		})
	}
}

func TestAuditServiceNilSafeAndNoop(t *testing.T) {
	entry := AuditEntry{
		Action: "ride.update", ResourceType: "ride", ResourceID: "r1", Outcome: model.AuditOutcomeSuccess,
	}
	var nilSvc *AuditService
	if err := nilSvc.Record(context.Background(), entry); err != nil {
		t.Fatalf("nil *AuditService.Record = %v, want nil", err)
	}
	if err := nilSvc.RecordTx(context.Background(), nil, entry); err != nil {
		t.Fatalf("nil *AuditService.RecordTx = %v, want nil", err)
	}
	unwired := NewAuditService(nil)
	if err := unwired.Record(context.Background(), entry); err != nil {
		t.Fatalf("unconfigured Record = %v, want nil", err)
	}
	if err := (NoopAuditor{}).Record(context.Background(), entry); err != nil {
		t.Fatalf("NoopAuditor.Record = %v, want nil", err)
	}
}

func TestAuditServicePropagatesRepositoryError(t *testing.T) {
	want := errors.New("audit store down")
	svc := NewAuditService(&fakeAuditRecorder{err: want})
	err := svc.Record(context.Background(), AuditEntry{
		Action: "ride.update", ResourceType: "ride", ResourceID: "r1", Outcome: model.AuditOutcomeFailure,
	})
	if !errors.Is(err, want) {
		t.Fatalf("Record error = %v, want %v", err, want)
	}
}

func TestAuditServiceRecordTxRequiresTransaction(t *testing.T) {
	svc := NewAuditService(&fakeAuditRecorder{})
	err := svc.RecordTx(context.Background(), nil, AuditEntry{
		Action: "ride.update", ResourceType: "ride", ResourceID: "r1", Outcome: model.AuditOutcomeSuccess,
	})
	if err == nil {
		t.Fatal("RecordTx(nil tx) = nil error, want error")
	}
}

func TestRequestIDContextHelpers(t *testing.T) {
	if got := RequestIDFromContext(context.Background()); got != "" {
		t.Fatalf("empty context request id = %q, want empty", got)
	}
	if got := RequestIDFromContext(WithRequestID(context.Background(), "  req-1  ")); got != "req-1" {
		t.Fatalf("request id = %q, want req-1", got)
	}
	var nilCtx context.Context
	if got := RequestIDFromContext(nilCtx); got != "" {
		t.Fatalf("nil context request id = %q, want empty", got)
	}
}
