//go:build integration

package repository

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jmoiron/sqlx"

	"ride-hailing-api/internal/config"
	"ride-hailing-api/internal/model"
)

// setupOutboxSchema applies the real migration 030 in a dedicated per-test
// schema, so the migration itself is exercised as the schema oracle.
func setupOutboxSchema(t *testing.T) *sqlx.DB {
	t.Helper()
	admin := connectPG(t)
	schema := fmt.Sprintf("outbox_it_%d", time.Now().UnixNano())
	mustExec(t, admin, "CREATE SCHEMA "+schema)
	t.Cleanup(func() { _, _ = admin.Exec("DROP SCHEMA IF EXISTS " + schema + " CASCADE") })

	dsn := config.Load().DatabaseURL() + "&search_path=" + schema + ",public"
	db := connectDSN(t, dsn)
	db.SetMaxOpenConns(10)

	migration, err := os.ReadFile("../database/migrations/030_outbox_events.up.sql")
	if err != nil {
		t.Fatalf("read migration 030: %v", err)
	}
	if _, err := db.Exec(string(migration)); err != nil {
		t.Fatalf("apply migration 030: %v", err)
	}
	// Migration 045 adds traceparent propagation plus the audit append-only
	// trigger/indexes; apply it so the schema matches production after repo
	// changes.
	auditMigration, err := os.ReadFile("../database/migrations/045_observability_and_audit.up.sql")
	if err != nil {
		t.Fatalf("read migration 045: %v", err)
	}
	if _, err := db.Exec(string(auditMigration)); err != nil {
		t.Fatalf("apply migration 045: %v", err)
	}
	return db
}

func TestOutboxEventsMigrationSchemaConstraints(t *testing.T) {
	db := setupOutboxSchema(t)

	// Valid row with defaults: pending, empty object payload, no claims.
	if _, err := db.Exec(`
		INSERT INTO outbox_events (aggregate_type, aggregate_id, event_type)
		VALUES ('ride', 'ride-1', 'ride.updated')`); err != nil {
		t.Fatalf("insert minimal outbox row: %v", err)
	}
	var row struct {
		Status      string          `db:"status"`
		Payload     json.RawMessage `db:"payload"`
		Attempts    int             `db:"attempts"`
		MaxAttempts int             `db:"max_attempts"`
		DedupKey    *string         `db:"dedup_key"`
		ClaimedBy   *string         `db:"claimed_by"`
	}
	if err := db.Get(&row, `SELECT status, payload, attempts, max_attempts, dedup_key, claimed_by FROM outbox_events LIMIT 1`); err != nil {
		t.Fatalf("read outbox row: %v", err)
	}
	if row.Status != model.OutboxStatusPending || string(row.Payload) != "{}" ||
		row.Attempts != 0 || row.MaxAttempts != model.DefaultOutboxMaxAttempts ||
		row.DedupKey != nil || row.ClaimedBy != nil {
		t.Fatalf("defaults row = %+v payload=%s", row, row.Payload)
	}

	badInserts := []struct {
		name string
		sql  string
	}{
		{"blank aggregate_type", `INSERT INTO outbox_events (aggregate_type, aggregate_id, event_type) VALUES ('  ', 'r1', 'e')`},
		{"blank aggregate_id", `INSERT INTO outbox_events (aggregate_type, aggregate_id, event_type) VALUES ('ride', '', 'e')`},
		{"blank event_type", `INSERT INTO outbox_events (aggregate_type, aggregate_id, event_type) VALUES ('ride', 'r1', ' ')`},
		{"array payload", `INSERT INTO outbox_events (aggregate_type, aggregate_id, event_type, payload) VALUES ('ride', 'r1', 'e', '[]'::jsonb)`},
		{"scalar payload", `INSERT INTO outbox_events (aggregate_type, aggregate_id, event_type, payload) VALUES ('ride', 'r1', 'e', '"x"'::jsonb)`},
		{"invalid status", `INSERT INTO outbox_events (aggregate_type, aggregate_id, event_type, status) VALUES ('ride', 'r1', 'e', 'done')`},
		{"blank dedup_key", `INSERT INTO outbox_events (aggregate_type, aggregate_id, event_type, dedup_key) VALUES ('ride', 'r1', 'e', '   ')`},
		{"zero max_attempts", `INSERT INTO outbox_events (aggregate_type, aggregate_id, event_type, max_attempts) VALUES ('ride', 'r1', 'e', 0)`},
		{"processing without claim", `INSERT INTO outbox_events (aggregate_type, aggregate_id, event_type, status) VALUES ('ride', 'r1', 'e', 'processing')`},
		{"negative attempts", `INSERT INTO outbox_events (aggregate_type, aggregate_id, event_type, attempts) VALUES ('ride', 'r1', 'e', -1)`},
	}
	for _, tc := range badInserts {
		t.Run(tc.name, func(t *testing.T) {
			if _, err := db.Exec(tc.sql); err == nil {
				t.Fatal("expected constraint violation")
			}
		})
	}

	// dedup_key is unique only when supplied; NULL keys never collide.
	if _, err := db.Exec(`
		INSERT INTO outbox_events (aggregate_type, aggregate_id, event_type, dedup_key)
		VALUES ('ride', 'r1', 'e', 'dedup-1')`); err != nil {
		t.Fatalf("insert dedup row: %v", err)
	}
	if _, err := db.Exec(`
		INSERT INTO outbox_events (aggregate_type, aggregate_id, event_type, dedup_key)
		VALUES ('ride', 'r1', 'e', 'dedup-1')`); err == nil {
		t.Fatal("duplicate non-null dedup_key must violate unique index")
	}
	if _, err := db.Exec(`
		INSERT INTO outbox_events (aggregate_type, aggregate_id, event_type, dedup_key)
		VALUES ('ride', 'r1', 'e', NULL), ('ride', 'r2', 'e', NULL)`); err != nil {
		t.Fatalf("multiple NULL dedup keys must be allowed: %v", err)
	}
}

func TestOutboxRepoEnqueueAndDedup(t *testing.T) {
	db := setupOutboxSchema(t)
	repo := NewOutboxRepo(db)
	ctx := context.Background()

	first := &model.OutboxEvent{
		AggregateType: " ride ",
		AggregateID:   " ride-1 ",
		EventType:     " ride.updated ",
		Payload:       json.RawMessage(`{"status":"accepted"}`),
		DedupKey:      outboxStrPtr(" ride:1:accepted "),
	}
	if err := repo.Enqueue(ctx, first); err != nil {
		t.Fatalf("Enqueue first: %v", err)
	}
	if first.ID == "" || first.CreatedAt.IsZero() {
		t.Fatalf("Enqueue did not populate id/created_at: %+v", first)
	}
	if first.AggregateType != "ride" || first.AggregateID != "ride-1" ||
		first.EventType != "ride.updated" || first.Status != model.OutboxStatusPending ||
		first.Attempts != 0 || first.MaxAttempts != model.DefaultOutboxMaxAttempts ||
		first.DedupKey == nil || *first.DedupKey != "ride:1:accepted" {
		t.Fatalf("normalized first = %+v", first)
	}
	if string(first.Payload) != `{"status": "accepted"}` && string(first.Payload) != `{"status":"accepted"}` {
		t.Errorf("payload = %s", first.Payload)
	}

	// Duplicate dedup_key is an idempotent no-op returning the existing row.
	duplicate := &model.OutboxEvent{
		AggregateType: "ride",
		AggregateID:   "ride-2",
		EventType:     "ride.cancelled",
		Payload:       json.RawMessage(`{"different":true}`),
		DedupKey:      outboxStrPtr("ride:1:accepted"),
	}
	if err := repo.Enqueue(ctx, duplicate); err != nil {
		t.Fatalf("duplicate Enqueue: %v", err)
	}
	if duplicate.ID != first.ID || duplicate.EventType != first.EventType ||
		duplicate.AggregateID != first.AggregateID {
		t.Fatalf("duplicate returned %+v, want existing %+v", duplicate, first)
	}
	var count int
	if err := db.Get(&count, `SELECT COUNT(*) FROM outbox_events`); err != nil {
		t.Fatalf("count: %v", err)
	}
	if count != 1 {
		t.Fatalf("rows after duplicate = %d, want 1", count)
	}

	// NULL dedup keys are not deduplicated.
	for i := 0; i < 2; i++ {
		e := &model.OutboxEvent{
			AggregateType: "payment", AggregateID: fmt.Sprintf("pay-%d", i),
			EventType: "payment.updated",
		}
		if err := repo.Enqueue(ctx, e); err != nil {
			t.Fatalf("Enqueue nil-dedup[%d]: %v", i, err)
		}
	}
	if err := db.Get(&count, `SELECT COUNT(*) FROM outbox_events`); err != nil {
		t.Fatalf("count 2: %v", err)
	}
	if count != 3 {
		t.Fatalf("rows with null dedup keys = %d, want 3", count)
	}

	loaded, err := repo.GetByID(ctx, first.ID)
	if err != nil {
		t.Fatalf("GetByID: %v", err)
	}
	if loaded.ID != first.ID || loaded.EventType != first.EventType {
		t.Errorf("GetByID = %+v", loaded)
	}
	byDedup, err := repo.GetByDedupKey(ctx, "ride:1:accepted")
	if err != nil {
		t.Fatalf("GetByDedupKey: %v", err)
	}
	if byDedup.ID != first.ID {
		t.Errorf("GetByDedupKey id = %q, want %q", byDedup.ID, first.ID)
	}
	if _, err := repo.GetByID(ctx, "00000000-0000-0000-0000-000000000000"); !errors.Is(err, ErrNotFound) {
		t.Errorf("missing GetByID err = %v, want ErrNotFound", err)
	}
	if _, err := repo.GetByDedupKey(ctx, "missing"); !errors.Is(err, ErrNotFound) {
		t.Errorf("missing GetByDedupKey err = %v, want ErrNotFound", err)
	}
	if _, err := repo.GetByDedupKey(ctx, "  "); err == nil {
		t.Error("blank dedup key lookup must error")
	}

	// Validation failures never insert a row.
	before := count
	if err := repo.Enqueue(ctx, &model.OutboxEvent{
		AggregateType: "ride", AggregateID: "r1", EventType: "e",
		Payload: json.RawMessage(`[]`),
	}); err == nil {
		t.Error("array payload enqueue must error")
	}
	if err := repo.Enqueue(ctx, &model.OutboxEvent{
		AggregateType: "ride", AggregateID: "r1", EventType: "e",
		Status: model.OutboxStatusProcessed,
	}); err == nil {
		t.Error("processed status enqueue must error")
	}
	if err := db.Get(&count, `SELECT COUNT(*) FROM outbox_events`); err != nil {
		t.Fatalf("count 3: %v", err)
	}
	if count != before {
		t.Fatalf("invalid enqueue changed row count: %d -> %d", before, count)
	}
}

func TestOutboxRepoEnqueueTxRollsBackAndCommits(t *testing.T) {
	db := setupOutboxSchema(t)
	repo := NewOutboxRepo(db)
	ctx := context.Background()

	tx, err := db.BeginTxx(ctx, nil)
	if err != nil {
		t.Fatalf("begin: %v", err)
	}
	if err := repo.EnqueueTx(ctx, tx, &model.OutboxEvent{
		AggregateType: "ride", AggregateID: "ride-rollback", EventType: "ride.updated",
		DedupKey: outboxStrPtr("tx-rollback"),
	}); err != nil {
		t.Fatalf("EnqueueTx rollback: %v", err)
	}
	if err := tx.Rollback(); err != nil {
		t.Fatalf("rollback: %v", err)
	}
	if _, err := repo.GetByDedupKey(ctx, "tx-rollback"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("rolled-back outbox event persisted: err=%v", err)
	}
	var count int
	if err := db.Get(&count, `SELECT COUNT(*) FROM outbox_events`); err != nil {
		t.Fatalf("count: %v", err)
	}
	if count != 0 {
		t.Fatalf("rows after rollback = %d, want 0", count)
	}

	tx, err = db.BeginTxx(ctx, nil)
	if err != nil {
		t.Fatalf("begin 2: %v", err)
	}
	event := &model.OutboxEvent{
		AggregateType: "ride", AggregateID: "ride-commit", EventType: "ride.updated",
		DedupKey: outboxStrPtr("tx-commit"),
	}
	if err := repo.EnqueueTx(ctx, tx, event); err != nil {
		_ = tx.Rollback()
		t.Fatalf("EnqueueTx commit: %v", err)
	}
	// Duplicate within the same transaction returns the same staged row.
	dup := &model.OutboxEvent{
		AggregateType: "ride", AggregateID: "other", EventType: "other",
		DedupKey: outboxStrPtr("tx-commit"),
	}
	if err := repo.EnqueueTx(ctx, tx, dup); err != nil {
		_ = tx.Rollback()
		t.Fatalf("EnqueueTx duplicate in tx: %v", err)
	}
	if dup.ID != event.ID {
		_ = tx.Rollback()
		t.Fatalf("in-tx duplicate id = %q, want %q", dup.ID, event.ID)
	}
	if err := tx.Commit(); err != nil {
		t.Fatalf("commit: %v", err)
	}
	loaded, err := repo.GetByDedupKey(ctx, "tx-commit")
	if err != nil {
		t.Fatalf("GetByDedupKey after commit: %v", err)
	}
	if loaded.ID != event.ID || loaded.AggregateID != "ride-commit" {
		t.Fatalf("committed event = %+v", loaded)
	}
	if err := repo.EnqueueTx(ctx, nil, event); err == nil {
		t.Fatal("EnqueueTx nil tx must error")
	}
}

func TestOutboxRepoClaimLeaseReclaimAndFinalize(t *testing.T) {
	db := setupOutboxSchema(t)
	repo := NewOutboxRepo(db)
	ctx := context.Background()
	base := time.Date(2026, 12, 28, 9, 0, 0, 0, time.UTC)

	e1 := enqueueOutboxAt(t, repo, "ride-1", base.Add(-2*time.Second))
	e2 := enqueueOutboxAt(t, repo, "ride-2", base.Add(-time.Second))
	e3 := enqueueOutboxAt(t, repo, "ride-3", base.Add(time.Minute))

	claimed, err := repo.Claim(ctx, OutboxClaimRequest{
		ClaimerID: "worker-1", Limit: 1, Lease: 30 * time.Second, Now: base,
	})
	if err != nil {
		t.Fatalf("Claim 1: %v", err)
	}
	if len(claimed) != 1 || claimed[0].ID != e1.ID {
		t.Fatalf("Claim 1 = %+v, want %s", claimed, e1.ID)
	}
	got := claimed[0]
	if got.Status != model.OutboxStatusProcessing || got.Attempts != 1 ||
		got.ClaimedBy == nil || *got.ClaimedBy != "worker-1" ||
		got.ClaimedAt == nil || !got.ClaimedAt.Equal(base) ||
		got.LeaseUntil == nil || !got.LeaseUntil.Equal(base.Add(30*time.Second)) {
		t.Fatalf("claimed event = %+v", got)
	}

	// Active lease prevents a second worker from claiming e1; e2 is next.
	claimed, err = repo.Claim(ctx, OutboxClaimRequest{
		ClaimerID: "worker-1", Limit: 10, Lease: 30 * time.Second, Now: base,
	})
	if err != nil {
		t.Fatalf("Claim 2: %v", err)
	}
	if len(claimed) != 1 || claimed[0].ID != e2.ID {
		t.Fatalf("Claim 2 = %+v, want only %s", claimed, e2.ID)
	}
	claimed, err = repo.Claim(ctx, OutboxClaimRequest{
		ClaimerID: "worker-2", Limit: 10, Lease: 30 * time.Second, Now: base,
	})
	if err != nil {
		t.Fatalf("Claim 3: %v", err)
	}
	if len(claimed) != 0 {
		t.Fatalf("Claim 3 = %+v, want none (e3 future, e1/e2 leased)", claimed)
	}

	// Stale claimer cannot finalize someone else's lease.
	if err := repo.FinalizeSuccess(ctx, e1.ID, "worker-2", base.Add(time.Second)); !errors.Is(err, ErrOutboxLeaseLost) {
		t.Fatalf("wrong-claimer FinalizeSuccess err = %v, want ErrOutboxLeaseLost", err)
	}
	if err := repo.FinalizeSuccess(ctx, e1.ID, "worker-1", base.Add(time.Second)); err != nil {
		t.Fatalf("FinalizeSuccess: %v", err)
	}
	done, err := repo.GetByID(ctx, e1.ID)
	if err != nil {
		t.Fatalf("GetByID processed: %v", err)
	}
	if done.Status != model.OutboxStatusProcessed || done.ProcessedAt == nil ||
		!done.ProcessedAt.Equal(base.Add(time.Second)) ||
		done.ClaimedBy != nil || done.ClaimedAt != nil || done.LeaseUntil != nil {
		t.Fatalf("processed event = %+v", done)
	}

	// Advance past e2's lease: reclaim with worker-2 and bump attempts.
	afterLease := base.Add(31 * time.Second)
	reclaimed, err := repo.Claim(ctx, OutboxClaimRequest{
		ClaimerID: "worker-2", Limit: 10, Lease: 30 * time.Second, Now: afterLease,
	})
	if err != nil {
		t.Fatalf("reclaim: %v", err)
	}
	if len(reclaimed) != 1 || reclaimed[0].ID != e2.ID || reclaimed[0].Attempts != 2 ||
		reclaimed[0].ClaimedBy == nil || *reclaimed[0].ClaimedBy != "worker-2" ||
		reclaimed[0].LeaseUntil == nil || !reclaimed[0].LeaseUntil.Equal(afterLease.Add(30*time.Second)) {
		t.Fatalf("reclaimed = %+v", reclaimed)
	}
	if err := repo.FinalizeSuccess(ctx, e2.ID, "worker-1", afterLease); !errors.Is(err, ErrOutboxLeaseLost) {
		t.Fatalf("old claimer FinalizeSuccess err = %v, want ErrOutboxLeaseLost", err)
	}
	if err := repo.FinalizeSuccess(ctx, e2.ID, "worker-2", afterLease); err != nil {
		t.Fatalf("FinalizeSuccess reclaimed: %v", err)
	}

	// Future event becomes claimable only once available_at <= now; processed
	// events are never claimed again.
	claimed, err = repo.Claim(ctx, OutboxClaimRequest{
		ClaimerID: "worker-3", Limit: 10, Lease: 30 * time.Second, Now: base.Add(2 * time.Minute),
	})
	if err != nil {
		t.Fatalf("claim future: %v", err)
	}
	if len(claimed) != 1 || claimed[0].ID != e3.ID || claimed[0].Attempts != 1 {
		t.Fatalf("future claim = %+v, want %s", claimed, e3.ID)
	}
	if err := repo.FinalizeSuccess(ctx, e3.ID, "worker-3", base.Add(2*time.Minute)); err != nil {
		t.Fatalf("FinalizeSuccess e3: %v", err)
	}
	claimed, err = repo.Claim(ctx, OutboxClaimRequest{
		ClaimerID: "worker-3", Limit: 10, Lease: 30 * time.Second, Now: base.Add(time.Hour),
	})
	if err != nil {
		t.Fatalf("claim after processing: %v", err)
	}
	if len(claimed) != 0 {
		t.Fatalf("processed events claimed again: %+v", claimed)
	}

	if _, err := repo.Claim(ctx, OutboxClaimRequest{ClaimerID: " "}); err == nil {
		t.Error("blank claimer id must error")
	}
}

func TestOutboxRepoFinalizeFailureBackoffAndDeadLetter(t *testing.T) {
	db := setupOutboxSchema(t)
	repo := NewOutboxRepo(db)
	ctx := context.Background()
	base := time.Date(2026, 12, 28, 10, 0, 0, 0, time.UTC)

	e := &model.OutboxEvent{
		AggregateType: "ride", AggregateID: "ride-retry", EventType: "ride.updated",
		MaxAttempts: 3, AvailableAt: base,
	}
	if err := repo.Enqueue(ctx, e); err != nil {
		t.Fatalf("Enqueue: %v", err)
	}
	claimAt := func(now time.Time) []model.OutboxEvent {
		t.Helper()
		events, err := repo.Claim(ctx, OutboxClaimRequest{
			ClaimerID: "worker-1", Limit: 10, Lease: time.Minute, Now: now,
		})
		if err != nil {
			t.Fatalf("Claim(%v): %v", now, err)
		}
		return events
	}

	claimed := claimAt(base)
	if len(claimed) != 1 || claimed[0].Attempts != 1 {
		t.Fatalf("claim 1 = %+v", claimed)
	}
	// Wrong claimer cannot record failure.
	if _, err := repo.FinalizeFailure(ctx, OutboxFailureRequest{
		ID: e.ID, ClaimerID: "worker-x", LastError: "nope", Now: base,
	}); !errors.Is(err, ErrOutboxLeaseLost) {
		t.Fatalf("wrong claimer FinalizeFailure err = %v, want ErrOutboxLeaseLost", err)
	}
	failed1, err := repo.FinalizeFailure(ctx, OutboxFailureRequest{
		ID: e.ID, ClaimerID: "worker-1", LastError: "first failure", Now: base,
		BackoffBase: time.Second, BackoffMax: 10 * time.Second,
	})
	if err != nil {
		t.Fatalf("FinalizeFailure 1: %v", err)
	}
	if failed1.Status != model.OutboxStatusPending || failed1.Attempts != 1 ||
		failed1.LastError != "first failure" || failed1.ProcessedAt != nil ||
		failed1.ClaimedBy != nil || failed1.LeaseUntil != nil ||
		!failed1.AvailableAt.Equal(base.Add(time.Second)) {
		t.Fatalf("failed1 = %+v", failed1)
	}
	if got := claimAt(base.Add(500 * time.Millisecond)); len(got) != 0 {
		t.Fatalf("claimed before backoff elapsed: %+v", got)
	}

	secondAt := base.Add(time.Second)
	claimed = claimAt(secondAt)
	if len(claimed) != 1 || claimed[0].Attempts != 2 {
		t.Fatalf("claim 2 = %+v", claimed)
	}
	failed2, err := repo.FinalizeFailure(ctx, OutboxFailureRequest{
		ID: e.ID, ClaimerID: "worker-1", LastError: strings.Repeat("x", model.MaxOutboxLastErrorLen+50),
		Now: secondAt, BackoffBase: time.Second, BackoffMax: 10 * time.Second,
	})
	if err != nil {
		t.Fatalf("FinalizeFailure 2: %v", err)
	}
	if failed2.Status != model.OutboxStatusPending || failed2.Attempts != 2 ||
		len(failed2.LastError) > model.MaxOutboxLastErrorLen ||
		!failed2.AvailableAt.Equal(secondAt.Add(2*time.Second)) {
		t.Fatalf("failed2 = %+v errLen=%d", failed2, len(failed2.LastError))
	}
	if got := claimAt(secondAt.Add(time.Second)); len(got) != 0 {
		t.Fatalf("claimed before second backoff elapsed: %+v", got)
	}

	thirdAt := secondAt.Add(2 * time.Second)
	claimed = claimAt(thirdAt)
	if len(claimed) != 1 || claimed[0].Attempts != 3 {
		t.Fatalf("claim 3 = %+v", claimed)
	}
	dead, err := repo.FinalizeFailure(ctx, OutboxFailureRequest{
		ID: e.ID, ClaimerID: "worker-1", LastError: "final failure", Now: thirdAt,
		BackoffBase: time.Second, BackoffMax: 10 * time.Second,
	})
	if err != nil {
		t.Fatalf("FinalizeFailure 3: %v", err)
	}
	if dead.Status != model.OutboxStatusDead || dead.Attempts != 3 ||
		dead.LastError != "final failure" || dead.ProcessedAt == nil ||
		!dead.ProcessedAt.Equal(thirdAt) || dead.ClaimedBy != nil || dead.LeaseUntil != nil {
		t.Fatalf("dead = %+v", dead)
	}
	if got := claimAt(thirdAt.Add(time.Hour)); len(got) != 0 {
		t.Fatalf("dead-letter event claimed again: %+v", got)
	}
	if _, err := repo.FinalizeFailure(ctx, OutboxFailureRequest{
		ID: e.ID, ClaimerID: "worker-1", LastError: "late", Now: thirdAt,
	}); !errors.Is(err, ErrOutboxLeaseLost) {
		t.Fatalf("finalize failure on dead event err = %v, want ErrOutboxLeaseLost", err)
	}
}

func TestOutboxRepoConcurrentClaimSKIPLOCKED(t *testing.T) {
	db := setupOutboxSchema(t)
	repo := NewOutboxRepo(db)
	ctx := context.Background()
	base := time.Date(2026, 12, 28, 11, 0, 0, 0, time.UTC)

	const total = 10
	for i := 0; i < total; i++ {
		if err := repo.Enqueue(ctx, &model.OutboxEvent{
			AggregateType: "ride",
			AggregateID:   fmt.Sprintf("ride-%d", i),
			EventType:     "ride.updated",
			AvailableAt:   base,
		}); err != nil {
			t.Fatalf("Enqueue[%d]: %v", i, err)
		}
	}

	var wg sync.WaitGroup
	results := make([][]model.OutboxEvent, 2)
	errs := make([]error, 2)
	for i := 0; i < 2; i++ {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			results[idx], errs[idx] = repo.Claim(ctx, OutboxClaimRequest{
				ClaimerID: fmt.Sprintf("worker-%d", idx),
				Limit:     5,
				Lease:     time.Minute,
				Now:       base,
			})
		}(i)
	}
	wg.Wait()
	for i, err := range errs {
		if err != nil {
			t.Fatalf("Claim[%d]: %v", i, err)
		}
	}

	seen := map[string]bool{}
	for _, batch := range results {
		for _, e := range batch {
			if seen[e.ID] {
				t.Fatalf("event %s claimed twice", e.ID)
			}
			seen[e.ID] = true
			if e.Attempts != 1 {
				t.Errorf("event %s attempts = %d, want 1", e.ID, e.Attempts)
			}
		}
	}
	if len(seen) != total {
		t.Fatalf("concurrently claimed %d unique events, want %d", len(seen), total)
	}
}

func enqueueOutboxAt(t *testing.T, repo *OutboxRepo, aggregateID string, availableAt time.Time) *model.OutboxEvent {
	t.Helper()
	event := &model.OutboxEvent{
		AggregateType: "ride",
		AggregateID:   aggregateID,
		EventType:     "ride.updated",
		AvailableAt:   availableAt,
	}
	if err := repo.Enqueue(context.Background(), event); err != nil {
		t.Fatalf("enqueue %s: %v", aggregateID, err)
	}
	return event
}

func outboxStrPtr(s string) *string { return &s }
