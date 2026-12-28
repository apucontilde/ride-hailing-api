//go:build integration

package repository

import (
	"context"
	"strings"
	"testing"

	"ride-hailing-api/internal/model"
)

func TestAuditLogsAreAppendOnlyInDatabase(t *testing.T) {
	db := setupAuditSchema(t)
	repo := NewAuditRepo(db)
	ctx := context.Background()

	entry := &model.AuditLog{
		Action:       "admin.read",
		ResourceType: "audit_log",
		ResourceID:   "query",
		Outcome:      model.AuditOutcomeSuccess,
	}
	if err := repo.Record(ctx, entry); err != nil {
		t.Fatalf("Record: %v", err)
	}
	if _, err := db.Exec(`UPDATE audit_logs SET outcome = 'failure' WHERE id = $1`, entry.ID); err == nil {
		t.Fatal("UPDATE on audit_logs must be rejected")
	} else if !strings.Contains(strings.ToLower(err.Error()), "append-only") {
		t.Fatalf("UPDATE error = %v, want append-only rejection", err)
	}
	if _, err := db.Exec(`DELETE FROM audit_logs WHERE id = $1`, entry.ID); err == nil {
		t.Fatal("DELETE on audit_logs must be rejected")
	}
}
