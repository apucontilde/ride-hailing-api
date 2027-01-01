//go:build integration

package main

import (
	"fmt"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/jmoiron/sqlx"

	"ride-hailing-api/internal/config"
)

// TestOSMToolExtractsResolvesAndReplacesRestrictions exercises the importer
// fixture end-to-end against real SQL in a scratch schema: synthetic OSM XML
// with split ways resolves to the incident pgr edge ids, way-via/conditional/
// except/ambiguous/duplicate cases are skipped, and repeated extraction is
// idempotent per region.
func TestOSMToolExtractsResolvesAndReplacesRestrictions(t *testing.T) {
	admin, err := sqlx.Connect("postgres", config.Load().DatabaseURL())
	if err != nil {
		t.Skipf("no database available: %v", err)
	}
	t.Cleanup(func() { _ = admin.Close() })
	schema := fmt.Sprintf("osmtool_it_%d", time.Now().UnixNano())
	if _, err := admin.Exec("CREATE SCHEMA " + schema); err != nil {
		t.Fatalf("create scratch schema: %v", err)
	}
	t.Cleanup(func() { _, _ = admin.Exec("DROP SCHEMA IF EXISTS " + schema + " CASCADE") })

	db, err := sqlx.Connect("postgres", config.Load().DatabaseURL()+"&search_path="+schema+",public")
	if err != nil {
		t.Fatalf("connect scratch schema: %v", err)
	}
	t.Cleanup(func() { _ = db.Close() })

	exec := func(q string) {
		t.Helper()
		if _, err := db.Exec(q); err != nil {
			t.Fatalf("exec %q: %v", q, err)
		}
	}
	exec(`CREATE TABLE ways_vertices_pgr (id BIGINT PRIMARY KEY, osm_id BIGINT)`)
	exec(`CREATE TABLE ways (gid BIGINT PRIMARY KEY, osm_id BIGINT, source BIGINT, target BIGINT)`)
	exec(`CREATE TABLE road_network_vertices_pgr (
		region_id TEXT NOT NULL, id BIGINT NOT NULL, PRIMARY KEY (region_id, id))`)
	exec(`CREATE TABLE road_network_edges_pgr (
		region_id TEXT NOT NULL, id BIGINT NOT NULL, source BIGINT NOT NULL, target BIGINT NOT NULL,
		PRIMARY KEY (region_id, id))`)
	migration, err := os.ReadFile("../../internal/database/migrations/054_turn_restrictions.up.sql")
	if err != nil {
		t.Fatalf("read migration 054: %v", err)
	}
	exec(string(migration))

	exec(`INSERT INTO ways_vertices_pgr (id, osm_id) VALUES (2, 100)`)
	exec(`INSERT INTO ways (gid, osm_id, source, target) VALUES
		(501, 10, 1, 2),
		(502, 20, 2, 3),
		(600, 40, 7, 8),
		(601, 40, 2, 9),
		(701, 50, 2, 6),
		(801, 60, 1, 2),
		(802, 60, 2, 3)`)
	for _, id := range []int64{1, 2, 3, 6, 9} {
		exec(fmt.Sprintf(`INSERT INTO road_network_vertices_pgr (region_id, id) VALUES ('cr-sj', %d)`, id))
	}
	for _, id := range []int64{501, 502, 601, 701} {
		exec(fmt.Sprintf(`INSERT INTO road_network_edges_pgr (region_id, id, source, target) VALUES ('cr-sj', %d, 1, 2)`, id))
	}

	parsed, err := parseRestrictions(strings.NewReader(syntheticRestrictionsXML))
	if err != nil {
		t.Fatalf("parse fixture XML: %v", err)
	}
	data, err := loadResolverData(db, parsed.Restrictions)
	if err != nil {
		t.Fatalf("loadResolverData: %v", err)
	}
	resolved := resolveRestrictions(parsed.Restrictions, data)
	inserted, err := replaceRegionRestrictions(db, "cr-sj", resolved.Resolved)
	if err != nil {
		t.Fatalf("replaceRegionRestrictions: %v", err)
	}
	if inserted != 3 {
		t.Fatalf("inserted = %d, want 3 resolved rows (resolved=%+v skipped=%v)", inserted, resolved.Resolved, resolved.Skipped)
	}

	type row struct {
		FromEdgeID int64  `db:"from_edge_id"`
		ViaNodeID  int64  `db:"via_node_id"`
		ToEdgeID   int64  `db:"to_edge_id"`
		Kind       string `db:"kind"`
		Manoeuvre  string `db:"manoeuvre"`
	}
	var rows []row
	if err := db.Select(&rows, `SELECT from_edge_id, via_node_id, to_edge_id, kind, manoeuvre
		FROM road_turn_restrictions WHERE region_id = 'cr-sj' ORDER BY from_edge_id`); err != nil {
		t.Fatalf("select inserted restrictions: %v", err)
	}
	want := []row{
		{FromEdgeID: 501, ViaNodeID: 2, ToEdgeID: 502, Kind: "no", Manoeuvre: "no_left_turn"},
		{FromEdgeID: 502, ViaNodeID: 2, ToEdgeID: 501, Kind: "only", Manoeuvre: "only_straight_on"},
		{FromEdgeID: 601, ViaNodeID: 2, ToEdgeID: 701, Kind: "only", Manoeuvre: "only_right_turn"},
	}
	if len(rows) != len(want) {
		t.Fatalf("rows = %+v, want %+v", rows, want)
	}
	for i := range want {
		if rows[i] != want[i] {
			t.Errorf("row[%d] = %+v, want %+v", i, rows[i], want[i])
		}
	}

	// Second import replaces this region's rows instead of duplicating them.
	if inserted, err = replaceRegionRestrictions(db, "cr-sj", resolved.Resolved); err != nil {
		t.Fatalf("second replaceRegionRestrictions: %v", err)
	}
	var count int
	if err := db.Get(&count, `SELECT count(*) FROM road_turn_restrictions WHERE region_id = 'cr-sj'`); err != nil {
		t.Fatalf("count restrictions: %v", err)
	}
	if count != 3 || inserted != 3 {
		t.Fatalf("after repeat: count=%d inserted=%d, want 3/3 (idempotent per region)", count, inserted)
	}
}
