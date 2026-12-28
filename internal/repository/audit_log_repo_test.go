package repository

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
	"time"

	"ride-hailing-api/internal/model"
)

func TestAuditCursorRoundTrip(t *testing.T) {
	createdAt := time.Date(2026, 12, 28, 10, 11, 12, 123456789, time.UTC)
	id := "11111111-1111-1111-1111-111111111111"
	cursor := encodeAuditCursor(createdAt, id)
	gotTime, gotID, err := decodeAuditCursor(cursor)
	if err != nil {
		t.Fatalf("decodeAuditCursor: %v", err)
	}
	if !gotTime.Equal(createdAt) || gotID != id {
		t.Fatalf("round trip = (%v, %q), want (%v, %q)", gotTime, gotID, createdAt, id)
	}

	for _, bad := range []string{"", "not-base64!", "Zm9v", "MTIzfA"} {
		if _, _, err := decodeAuditCursor(bad); err == nil {
			t.Errorf("decodeAuditCursor(%q) = nil error, want invalid cursor", bad)
		}
	}
}

func TestPrepareAuditLogSanitizesAndNormalizes(t *testing.T) {
	emptyActor := "   "
	entry := &model.AuditLog{
		ActorID:      &emptyActor,
		ActorRole:    " support ",
		Action:       " payment_method.read ",
		ResourceType: " payment_method ",
		ResourceID:   " pm-1 ",
		RequestID:    " req-1 ",
		Outcome:      " SUCCESS ",
		Metadata:     json.RawMessage(`{"card_number":"4242424242424242","last4":"4242"}`),
	}
	if err := prepareAuditLog(entry); err != nil {
		t.Fatalf("prepareAuditLog: %v", err)
	}
	if entry.ActorID != nil {
		t.Errorf("empty actor id = %q, want nil", *entry.ActorID)
	}
	if entry.Action != "payment_method.read" || entry.ResourceType != "payment_method" ||
		entry.ResourceID != "pm-1" || entry.RequestID != "req-1" ||
		entry.Outcome != model.AuditOutcomeSuccess || entry.ActorRole != "support" {
		t.Errorf("normalized entry = %+v", entry)
	}
	meta := string(entry.Metadata)
	if strings.Contains(meta, "4242424242424242") {
		t.Fatalf("metadata leaked PAN: %s", meta)
	}
	if !strings.Contains(meta, `"last4":"4242"`) || !strings.Contains(meta, model.AuditRedactedValue) {
		t.Fatalf("unexpected sanitized metadata: %s", meta)
	}
}

func TestPrepareAuditLogRejectsInvalidEntries(t *testing.T) {
	cases := []struct {
		name  string
		entry *model.AuditLog
	}{
		{"invalid outcome", &model.AuditLog{Action: "a", ResourceType: "r", ResourceID: "1", Outcome: "bogus"}},
		{"missing action", &model.AuditLog{ResourceType: "r", ResourceID: "1", Outcome: model.AuditOutcomeSuccess}},
		{"metadata array", &model.AuditLog{Action: "a", ResourceType: "r", ResourceID: "1", Outcome: model.AuditOutcomeSuccess, Metadata: json.RawMessage(`[]`)}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if err := prepareAuditLog(tc.entry); err == nil {
				t.Fatal("expected error")
			}
		})
	}
}

func TestAuditRepoNilHandling(t *testing.T) {
	var repo *AuditRepo
	if err := repo.Record(context.Background(), &model.AuditLog{}); err == nil {
		t.Fatal("nil repo Record = nil error, want error")
	}
	if _, err := repo.List(context.Background(), AuditLogFilter{}); err == nil {
		t.Fatal("nil repo List = nil error, want error")
	}
	repo = NewAuditRepo(nil)
	if err := repo.Record(context.Background(), &model.AuditLog{}); err == nil {
		t.Fatal("nil db Record = nil error, want error")
	}
	if err := repo.RecordTx(context.Background(), nil, &model.AuditLog{}); err == nil {
		t.Fatal("nil tx RecordTx = nil error, want error")
	}
	if err := repo.Insert(context.Background(), nil); err == nil {
		t.Fatal("nil entry Insert = nil error, want error")
	}
}
