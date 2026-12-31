//go:build integration

package database

import (
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/jmoiron/sqlx"

	"ride-hailing-api/internal/config"
)

// TestMigration051RefusesNonFreshRidesAndInstructsReset pins the resolved
// legacy-column decision: migration 051 must fail fast (with a reset message)
// rather than silently relabel existing rides rows as Cash.
func TestMigration051RefusesNonFreshRidesAndInstructsReset(t *testing.T) {
	cfg := config.Load()
	admin, err := sqlx.Connect("postgres", cfg.DatabaseURL())
	if err != nil {
		t.Skipf("no database available: %v", err)
	}
	t.Cleanup(func() { _ = admin.Close() })

	schema := fmt.Sprintf("cash_guard_it_%d", time.Now().UnixNano())
	mustExecDB(t, admin, "CREATE SCHEMA "+schema)
	t.Cleanup(func() { _, _ = admin.Exec("DROP SCHEMA IF EXISTS " + schema + " CASCADE") })

	db, err := sqlx.Connect("postgres", cfg.DatabaseURL()+"&search_path="+schema+",public")
	if err != nil {
		t.Fatalf("connect schema: %v", err)
	}
	t.Cleanup(func() { _ = db.Close() })
	mustExecDB(t, db, `CREATE TABLE rides (id UUID PRIMARY KEY, payment_method_id UUID)`)
	mustExecDB(t, db, `INSERT INTO rides (id) VALUES ('11111111-1111-1111-1111-111111111111')`)

	content, err := migrationsFS.ReadFile("migrations/051_cash_direct_payment_received.up.sql")
	if err != nil {
		t.Fatalf("read migration 051: %v", err)
	}
	if _, err := db.Exec(string(content)); err == nil {
		t.Fatal("migration 051 applied on a non-fresh rides table instead of failing the reset guard")
	} else if !strings.Contains(err.Error(), "reset") && !strings.Contains(err.Error(), "fresh") {
		t.Fatalf("migration 051 guard error = %v, want explicit reset instruction", err)
	}
}
