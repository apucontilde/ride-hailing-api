package database

import (
	"strings"
	"testing"
)

func TestMigration012KeepsPGRoutingOptional(t *testing.T) {
	content, err := migrationsFS.ReadFile("migrations/012_enable_pgrouting.up.sql")
	if err != nil {
		t.Fatalf("read migration 012: %v", err)
	}

	var sqlLines []string
	for _, line := range strings.Split(string(content), "\n") {
		line = strings.TrimSpace(line)
		if line == "" || strings.HasPrefix(line, "--") {
			continue
		}
		sqlLines = append(sqlLines, line)
	}
	sql := strings.ToUpper(strings.Join(sqlLines, " "))

	if strings.Contains(sql, "CREATE EXTENSION PGROUTING") ||
		strings.Contains(sql, "DROP EXTENSION IF EXISTS PGROUTING") {
		t.Fatal("migration 012 must not create or drop the optional pgRouting extension")
	}
	if !strings.Contains(sql, "IF NOT EXISTS (SELECT 1 FROM PG_EXTENSION WHERE EXTNAME = 'PGROUTING')") ||
		!strings.Contains(sql, "DROP FUNCTION IF EXISTS PUBLIC.PGR_DIJKSTRA") {
		t.Fatal("migration 012 must drop the demo pgr_dijkstra stub only when pgRouting is absent")
	}
}
