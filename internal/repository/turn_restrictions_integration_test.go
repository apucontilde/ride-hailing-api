//go:build integration

package repository

import (
	"errors"
	"fmt"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/jmoiron/sqlx"

	"ride-hailing-api/internal/config"
	"ride-hailing-api/internal/routing"
)

// TestTurnRestrictionsMigrationAndLoaderIntegration applies the real migration
// 054 in a dedicated scratch schema (never the shared dev schema), exercises
// its composite FKs/CHECK, and verifies the fail-closed loader against real SQL.
func TestTurnRestrictionsMigrationAndLoaderIntegration(t *testing.T) {
	admin, err := connectPGOrSkip(t)
	if err != nil {
		t.Skipf("no database available: %v", err)
	}
	schema := fmt.Sprintf("turn_restrictions_it_%d", time.Now().UnixNano())
	mustExec(t, admin, "CREATE SCHEMA "+schema)
	t.Cleanup(func() { _, _ = admin.Exec("DROP SCHEMA IF EXISTS " + schema + " CASCADE") })

	db := connectDSN(t, config.Load().DatabaseURL()+"&search_path="+schema+",public")
	mustExec(t, db, `CREATE TABLE road_network_vertices_pgr (
		region_id TEXT NOT NULL,
		id BIGINT NOT NULL,
		PRIMARY KEY (region_id, id)
	)`)
	mustExec(t, db, `CREATE TABLE road_network_edges_pgr (
		region_id TEXT NOT NULL,
		id BIGINT NOT NULL,
		source BIGINT NOT NULL,
		target BIGINT NOT NULL,
		PRIMARY KEY (region_id, id)
	)`)
	raw, err := os.ReadFile("../database/migrations/054_turn_restrictions.up.sql")
	if err != nil {
		t.Fatalf("read migration 054: %v", err)
	}
	if _, err := db.Exec(string(raw)); err != nil {
		t.Fatalf("apply migration 054: %v", err)
	}
	// Migration DDL is idempotent.
	if _, err := db.Exec(string(raw)); err != nil {
		t.Fatalf("re-apply migration 054: %v", err)
	}

	for _, id := range []int64{1, 2, 3} {
		mustExec(t, db, `INSERT INTO road_network_vertices_pgr (region_id, id) VALUES ('cr-sj', $1)`, id)
	}
	mustExec(t, db, `INSERT INTO road_network_edges_pgr (region_id, id, source, target) VALUES
		('cr-sj', 10, 1, 2), ('cr-sj', 12, 2, 3)`)
	mustExec(t, db, `INSERT INTO road_turn_restrictions
		(region_id, from_edge_id, via_node_id, to_edge_id, kind, manoeuvre)
		VALUES ('cr-sj', 10, 2, 12, 'no', 'no_left_turn'),
		       ('cr-sj', 12, 2, 10, 'only', 'only_right_turn')`)

	// CHECK kind rejects unknown values.
	if _, err := db.Exec(`INSERT INTO road_turn_restrictions
		(region_id, from_edge_id, via_node_id, to_edge_id, kind)
		VALUES ('cr-sj', 10, 2, 12, 'maybe')`); err == nil {
		t.Fatal("migration 054 CHECK(kind IN ('no','only')) did not reject unknown kind")
	}
	// Composite FK rejects a row pointing at another region's graph id.
	if _, err := db.Exec(`INSERT INTO road_turn_restrictions
		(region_id, from_edge_id, via_node_id, to_edge_id, kind)
		VALUES ('cr-other', 10, 2, 12, 'no')`); err == nil {
		t.Fatal("migration 054 composite FK did not reject a foreign-region edge reference")
	}

	nodes := []routing.Node{
		{ID: 1, Lat: 10.0, Lng: 9.999},
		{ID: 2, Lat: 10.0, Lng: 10.0},
		{ID: 3, Lat: 10.0, Lng: 10.001},
	}
	edges := []routing.Edge{
		{ID: 10, Source: 1, Target: 2, Cost: 200},
		{ID: 12, Source: 2, Target: 3, Cost: 200},
	}
	got, err := loadRegionTurnRestrictions(db, "cr-sj", nodes, edges)
	if err != nil {
		t.Fatalf("loadRegionTurnRestrictions valid fixture: %v", err)
	}
	if len(got) != 2 || got[0].FromEdgeID != 10 || got[0].ViaNodeID != 2 || got[0].ToEdgeID != 12 ||
		got[0].Kind != routing.TurnRestrictionNo || got[1].Kind != routing.TurnRestrictionOnly {
		t.Fatalf("loaded restrictions = %+v", got)
	}

	// A row whose via node is not incident to its from edge must fail validation
	// fail-closed with its row id / region / re-import hint.
	var badID int64
	if err := db.Get(&badID, `INSERT INTO road_turn_restrictions
		(region_id, from_edge_id, via_node_id, to_edge_id, kind, manoeuvre)
		VALUES ('cr-sj', 10, 3, 12, 'no', 'no_left_turn')
		RETURNING id`); err != nil {
		t.Fatalf("insert invalid-incidence row: %v", err)
	}
	_, err = loadRegionTurnRestrictions(db, "cr-sj", nodes, edges)
	if err == nil {
		t.Fatal("invalid-incidence restriction row accepted by loader")
	}
	for _, sub := range []string{fmt.Sprintf("row %d", badID), `region "cr-sj"`, "scripts/import-road-network.sh --region cr-sj --force"} {
		if !strings.Contains(err.Error(), sub) {
			t.Errorf("error = %q, want substring %q", err.Error(), sub)
		}
	}
	if errors.Is(err, routing.ErrNoRoute) {
		t.Fatalf("loader error must not be ErrNoRoute: %v", err)
	}
}

// connectPGOrSkip returns the admin connection or an error so the test can
// skip cleanly on a DB-less machine.
func connectPGOrSkip(t *testing.T) (*sqlx.DB, error) {
	t.Helper()
	db, err := sqlx.Connect("postgres", config.Load().DatabaseURL())
	if err != nil {
		return nil, err
	}
	t.Cleanup(func() { _ = db.Close() })
	return db, nil
}
