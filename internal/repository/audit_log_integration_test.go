//go:build integration

package repository

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/jmoiron/sqlx"

	"ride-hailing-api/internal/config"
	"ride-hailing-api/internal/model"
)

// setupAuditSchema builds a dedicated per-test schema and applies the real
// migration 029 file (not a hand-rolled subset), so the migration itself is
// exercised as the schema oracle.
func setupAuditSchema(t *testing.T) *sqlx.DB {
	t.Helper()
	admin := connectPG(t)
	schema := fmt.Sprintf("audit_it_%d", time.Now().UnixNano())
	mustExec(t, admin, "CREATE SCHEMA "+schema)
	t.Cleanup(func() { _, _ = admin.Exec("DROP SCHEMA IF EXISTS " + schema + " CASCADE") })

	dsn := config.Load().DatabaseURL() + "&search_path=" + schema + ",public"
	db := connectDSN(t, dsn)
	db.SetMaxOpenConns(10)

	migration, err := os.ReadFile("../database/migrations/029_audit_logs.up.sql")
	if err != nil {
		t.Fatalf("read migration 029: %v", err)
	}
	if _, err := db.Exec(string(migration)); err != nil {
		t.Fatalf("apply migration 029: %v", err)
	}
	// Migration 045 enforces the append-only trigger/indexes; its outbox ALTER
	// needs an outbox_events table, so create the minimal table first.
	if _, err := db.Exec(`CREATE TABLE IF NOT EXISTS outbox_events (id UUID PRIMARY KEY DEFAULT gen_random_uuid())`); err != nil {
		t.Fatalf("create placeholder outbox_events: %v", err)
	}
	appendOnly, err := os.ReadFile("../database/migrations/045_observability_and_audit.up.sql")
	if err != nil {
		t.Fatalf("read migration 045: %v", err)
	}
	if _, err := db.Exec(string(appendOnly)); err != nil {
		t.Fatalf("apply migration 045: %v", err)
	}
	return db
}

func TestAuditLogsMigrationSchemaConstraints(t *testing.T) {
	db := setupAuditSchema(t)

	// System action: actor_id may be NULL and metadata defaults to an object.
	if _, err := db.Exec(`
		INSERT INTO audit_logs (action, resource_type, resource_id, outcome)
		VALUES ('pricing.recompute', 'fare_rate', 'rate-1', 'system')`); err != nil {
		t.Fatalf("insert system audit row: %v", err)
	}
	var row struct {
		ActorID  *string         `db:"actor_id"`
		Metadata json.RawMessage `db:"metadata"`
		Outcome  string          `db:"outcome"`
	}
	if err := db.Get(&row, `SELECT actor_id, metadata, outcome FROM audit_logs LIMIT 1`); err != nil {
		t.Fatalf("read audit row: %v", err)
	}
	if row.ActorID != nil || row.Outcome != model.AuditOutcomeSystem || string(row.Metadata) != "{}" {
		t.Fatalf("system row = %+v metadata=%s", row, row.Metadata)
	}

	// CHECK outcome enum.
	if _, err := db.Exec(`
		INSERT INTO audit_logs (action, resource_type, resource_id, outcome)
		VALUES ('bad.outcome', 'ride', 'r1', 'bogus')`); err == nil {
		t.Fatal("invalid outcome must violate CHECK")
	}
	// CHECK non-empty action (whitespace is rejected by btrim).
	if _, err := db.Exec(`
		INSERT INTO audit_logs (action, resource_type, resource_id, outcome)
		VALUES ('   ', 'ride', 'r1', 'success')`); err == nil {
		t.Fatal("blank action must violate CHECK")
	}
	// CHECK non-empty resource_type / resource_id.
	if _, err := db.Exec(`
		INSERT INTO audit_logs (action, resource_type, resource_id, outcome)
		VALUES ('ride.read', '', 'r1', 'success')`); err == nil {
		t.Fatal("blank resource_type must violate CHECK")
	}
	if _, err := db.Exec(`
		INSERT INTO audit_logs (action, resource_type, resource_id, outcome)
		VALUES ('ride.read', 'ride', '', 'success')`); err == nil {
		t.Fatal("blank resource_id must violate CHECK")
	}
	// Metadata must be a JSON object, never an array/scalar.
	if _, err := db.Exec(`
		INSERT INTO audit_logs (action, resource_type, resource_id, outcome, metadata)
		VALUES ('ride.read', 'ride', 'r1', 'success', '[]'::jsonb)`); err == nil {
		t.Fatal("array metadata must violate CHECK")
	}
}

func TestAuditRepoRecordSanitizesAndLists(t *testing.T) {
	db := setupAuditSchema(t)
	repo := NewAuditRepo(db)
	ctx := context.Background()

	actorID := "admin-1"
	entries := []*model.AuditLog{
		{
			ActorID:      &actorID,
			ActorRole:    "admin",
			ActorScope:   "payments:write",
			Action:       "payment_method.link",
			ResourceType: "payment_method",
			ResourceID:   "pm-1",
			RequestID:    "req-1",
			Outcome:      model.AuditOutcomeSuccess,
			Metadata: json.RawMessage(`{"brand":"visa","last4":"4242",
				"card_number":"4242 4242 4242 4242","password":"hunter2"}`),
		},
		{
			ActorID:      &actorID,
			ActorRole:    "admin",
			Action:       "payment_method.delete",
			ResourceType: "payment_method",
			ResourceID:   "pm-2",
			RequestID:    "req-2",
			Outcome:      model.AuditOutcomeDenied,
		},
		{
			Action:       "outbox.relay",
			ResourceType: "outbox_event",
			ResourceID:   "evt-1",
			Outcome:      model.AuditOutcomeSystem,
		},
	}
	for i, entry := range entries {
		if err := repo.Record(ctx, entry); err != nil {
			t.Fatalf("Record[%d]: %v", i, err)
		}
		if entry.ID == "" || entry.CreatedAt.IsZero() {
			t.Fatalf("Record[%d] did not populate id/created_at: %+v", i, entry)
		}
	}

	// Metadata was sanitized at the persistence boundary.
	if strings.Contains(string(entries[0].Metadata), "4242 4242 4242 4242") ||
		strings.Contains(string(entries[0].Metadata), "hunter2") {
		t.Fatalf("persisted metadata leaked secrets: %s", entries[0].Metadata)
	}
	var storedMeta map[string]any
	if err := json.Unmarshal(entries[0].Metadata, &storedMeta); err != nil {
		t.Fatalf("unmarshal persisted metadata: %v", err)
	}
	if storedMeta["last4"] != "4242" || storedMeta["brand"] != "visa" ||
		storedMeta["password"] != model.AuditRedactedValue ||
		storedMeta["card_number"] != model.AuditRedactedValue {
		t.Fatalf("persisted metadata not sanitized as expected: %s", entries[0].Metadata)
	}

	// Filters are AND-combined and newest-first.
	byActor, err := repo.List(ctx, AuditLogFilter{ActorID: actorID})
	if err != nil {
		t.Fatalf("List by actor: %v", err)
	}
	if len(byActor) != 2 {
		t.Fatalf("List by actor = %d entries, want 2", len(byActor))
	}
	byResource, err := repo.List(ctx, AuditLogFilter{ResourceType: "payment_method", ResourceID: "pm-1"})
	if err != nil {
		t.Fatalf("List by resource: %v", err)
	}
	if len(byResource) != 1 || byResource[0].ID != entries[0].ID {
		t.Fatalf("List by resource = %+v, want entry 0", byResource)
	}
	byRequest, err := repo.List(ctx, AuditLogFilter{RequestID: "req-2"})
	if err != nil {
		t.Fatalf("List by request id: %v", err)
	}
	if len(byRequest) != 1 || byRequest[0].Action != "payment_method.delete" {
		t.Fatalf("List by request id = %+v", byRequest)
	}
	byOutcome, err := repo.List(ctx, AuditLogFilter{Outcome: model.AuditOutcomeDenied})
	if err != nil {
		t.Fatalf("List by outcome: %v", err)
	}
	if len(byOutcome) != 1 || byOutcome[0].ID != entries[1].ID {
		t.Fatalf("List by outcome = %+v", byOutcome)
	}
	byTime, err := repo.List(ctx, AuditLogFilter{From: time.Now().Add(-time.Minute), To: time.Now().Add(time.Minute)})
	if err != nil {
		t.Fatalf("List by time: %v", err)
	}
	if len(byTime) != 3 {
		t.Fatalf("List by time = %d entries, want 3", len(byTime))
	}

	// Cursor pagination: limit 2 returns 2 + next cursor; second page returns
	// the remaining row with no overlap and no next cursor.
	page1, err := repo.ListPage(ctx, AuditLogFilter{Limit: 2})
	if err != nil {
		t.Fatalf("ListPage 1: %v", err)
	}
	if len(page1.Entries) != 2 || page1.NextCursor == "" {
		t.Fatalf("page1 = %d entries cursor=%q, want 2 + cursor", len(page1.Entries), page1.NextCursor)
	}
	page2, err := repo.ListPage(ctx, AuditLogFilter{Limit: 2, Cursor: page1.NextCursor})
	if err != nil {
		t.Fatalf("ListPage 2: %v", err)
	}
	if len(page2.Entries) != 1 || page2.NextCursor != "" {
		t.Fatalf("page2 = %d entries cursor=%q, want 1 + empty cursor", len(page2.Entries), page2.NextCursor)
	}
	seen := map[string]bool{}
	for _, entry := range append(page1.Entries, page2.Entries...) {
		if seen[entry.ID] {
			t.Fatalf("duplicate entry %s across cursor pages", entry.ID)
		}
		seen[entry.ID] = true
	}
	if len(seen) != 3 {
		t.Fatalf("paged entries = %d, want all 3", len(seen))
	}

	if _, err := repo.ListPage(ctx, AuditLogFilter{Cursor: "not-a-cursor"}); err == nil {
		t.Fatal("invalid cursor must error")
	}
}

func TestAuditRepoRecordTxRollsBackWithAction(t *testing.T) {
	db := setupAuditSchema(t)
	repo := NewAuditRepo(db)
	ctx := context.Background()

	tx, err := db.BeginTxx(ctx, nil)
	if err != nil {
		t.Fatalf("begin: %v", err)
	}
	if err := repo.RecordTx(ctx, tx, &model.AuditLog{
		Action: "payment.refund", ResourceType: "payment", ResourceID: "pay-1",
		Outcome: model.AuditOutcomeFailure,
	}); err != nil {
		t.Fatalf("RecordTx: %v", err)
	}
	if err := tx.Rollback(); err != nil {
		t.Fatalf("rollback: %v", err)
	}

	entries, err := repo.List(ctx, AuditLogFilter{ResourceID: "pay-1"})
	if err != nil {
		t.Fatalf("List after rollback: %v", err)
	}
	if len(entries) != 0 {
		t.Fatalf("rolled-back audit write persisted: %+v", entries)
	}

	tx, err = db.BeginTxx(ctx, nil)
	if err != nil {
		t.Fatalf("begin 2: %v", err)
	}
	if err := repo.Insert(ctx, &model.AuditLog{
		Action: "payment.refund", ResourceType: "payment", ResourceID: "pay-2",
		Outcome: model.AuditOutcomeSuccess,
	}); err != nil {
		_ = tx.Rollback()
		t.Fatalf("Insert: %v", err)
	}
	if err := tx.Commit(); err != nil {
		t.Fatalf("commit empty tx: %v", err)
	}
	entries, err = repo.List(ctx, AuditLogFilter{ResourceID: "pay-2"})
	if err != nil {
		t.Fatalf("List after Insert: %v", err)
	}
	if len(entries) != 1 {
		t.Fatalf("Insert persisted %d entries, want 1", len(entries))
	}

	if err := repo.Record(ctx, &model.AuditLog{
		Action: "payment.refund", ResourceType: "payment", ResourceID: "pay-3", Outcome: "bogus",
	}); err == nil {
		t.Fatal("invalid outcome must be rejected before insert")
	}
	if err := repo.Record(ctx, nil); err == nil {
		t.Fatal("nil entry must error")
	}
	if err := repo.RecordTx(ctx, nil, &model.AuditLog{}); err == nil {
		t.Fatal("nil tx must error")
	}
}
