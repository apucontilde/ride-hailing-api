//go:build integration

package repository

import (
	"errors"
	"math"
	"strings"
	"testing"

	"github.com/jmoiron/sqlx"
)

// Live-Postgres regression for the geometry-accurate graph loader
// (api_plans/STATUS.md [routing], geometry-accurate road routing). TEMP tables on a single connection
// shadow the real network so the shared dev import is never touched.

func seedCurvedGeometryRegion(t *testing.T) *sqlx.DB {
	t.Helper()
	db := connectPG(t)
	db.SetMaxOpenConns(1)
	dropRegionTables(t, db, "road_edges", "road_network_edges_pgr", "road_network_vertices_pgr")

	createRegionTables(t, db)
	mustExec(t, db, `INSERT INTO road_network_vertices_pgr (region_id, id, the_geom, lat, lng) VALUES
		('cr-sj', 1, ST_SetSRID(ST_MakePoint(-84.08, 9.93), 4326), 9.93, -84.08),
		('cr-sj', 2, ST_SetSRID(ST_MakePoint(-84.07, 9.93), 4326), 9.93, -84.07),
		('cr-sj', 3, ST_SetSRID(ST_MakePoint(-84.06, 9.93), 4326), 9.93, -84.06)`)
	mustExec(t, db, `INSERT INTO road_network_edges_pgr (region_id, id, source, target, cost) VALUES
		('cr-sj', 10, 1, 2, 1000),
		('cr-sj', 20, 2, 3, 1000)`)
	// Edge 10 is stored in source->target orientation; edge 20 is stored in
	// reverse (target->source) orientation and must be normalized on load.
	mustExec(t, db, `INSERT INTO road_edges (region_id, id, source, target, geom, length_m, cost) VALUES
		('cr-sj', 10, 1, 2,
		 ST_GeomFromText('LINESTRING(-84.08 9.93, -84.075 9.932, -84.07 9.93)', 4326), 1000, 1000),
		('cr-sj', 20, 2, 3,
		 ST_GeomFromText('LINESTRING(-84.06 9.93, -84.065 9.928, -84.07 9.93)', 4326), 1000, 1000)`)
	return db
}

func TestLoadRegionEdgesJoinsStoredGeometryAndRoutesCurvedPolyline(t *testing.T) {
	db := seedCurvedGeometryRegion(t)

	edges, err := loadRegionEdges(db, "cr-sj", false)
	if err != nil {
		t.Fatalf("loadRegionEdges: %v", err)
	}
	if len(edges) != 2 {
		t.Fatalf("edges = %+v, want 2", edges)
	}
	want := map[int64][]routingPoint{
		10: {{9.93, -84.08}, {9.932, -84.075}, {9.93, -84.07}},
		20: {{9.93, -84.07}, {9.928, -84.065}, {9.93, -84.06}},
	}
	for _, e := range edges {
		w, ok := want[e.ID]
		if !ok {
			t.Fatalf("unexpected edge id %d", e.ID)
		}
		if len(e.Geometry) != len(w) {
			t.Fatalf("edge %d geometry = %+v, want %d stored points", e.ID, e.Geometry, len(w))
		}
		for i := range w {
			if math.Abs(e.Geometry[i].Lat-w[i].Lat) > 1e-12 || math.Abs(e.Geometry[i].Lng-w[i].Lng) > 1e-12 {
				t.Errorf("edge %d geometry[%d] = %+v, want %+v", e.ID, i, e.Geometry[i], w[i])
			}
		}
	}

	repo := NewNavigationRepo(db, 50000)
	fromSnap, ok, err := repo.SnapEdgeWithError(9.9305, -84.0795, "", "cr-sj")
	if err != nil || !ok || fromSnap.Edge.EdgeID != 10 {
		t.Fatalf("from snap = %+v ok=%v err=%v, want edge 10", fromSnap, ok, err)
	}
	toSnap, ok, err := repo.SnapEdgeWithError(9.9285, -84.0625, "", "cr-sj")
	if err != nil || !ok || toSnap.Edge.EdgeID != 20 {
		t.Fatalf("to snap = %+v ok=%v err=%v, want edge 20", toSnap, ok, err)
	}
	rows, err := repo.RouteInRegionEdges("cr-sj", "", fromSnap.Edge, toSnap.Edge)
	if err != nil {
		t.Fatalf("RouteInRegionEdges: %v", err)
	}
	foundA, foundB := false, false
	for _, row := range rows {
		if math.Abs(row.Lat-9.932) < 1e-9 && math.Abs(row.Lng-(-84.075)) < 1e-9 {
			foundA = true
		}
		if math.Abs(row.Lat-9.928) < 1e-9 && math.Abs(row.Lng-(-84.065)) < 1e-9 {
			foundB = true
		}
	}
	if !foundA || !foundB {
		t.Fatalf("routed polyline rows = %+v, want stored intermediate vertices from both curved edges", rows)
	}
}

type routingPoint struct {
	Lat, Lng float64
}

func seedBrokenGeometryRegion(t *testing.T, insertRoadEdge bool, geomSQL string) *sqlx.DB {
	t.Helper()
	db := connectPG(t)
	db.SetMaxOpenConns(1)
	dropRegionTables(t, db, "road_edges", "road_network_edges_pgr", "road_network_vertices_pgr")

	createRegionTables(t, db)
	mustExec(t, db, `INSERT INTO road_network_vertices_pgr (region_id, id, the_geom, lat, lng) VALUES
		('cr-sj', 1, ST_SetSRID(ST_MakePoint(-84.08, 9.93), 4326), 9.93, -84.08),
		('cr-sj', 2, ST_SetSRID(ST_MakePoint(-84.07, 9.93), 4326), 9.93, -84.07)`)
	mustExec(t, db, `INSERT INTO road_network_edges_pgr (region_id, id, source, target, cost) VALUES
		('cr-sj', 77, 1, 2, 1000)`)
	if insertRoadEdge {
		if geomSQL == "NULL" {
			mustExec(t, db, `INSERT INTO road_edges (region_id, id, source, target, geom, length_m, cost) VALUES
				('cr-sj', 77, 1, 2, NULL, 1000, 1000)`)
		} else {
			mustExec(t, db, `INSERT INTO road_edges (region_id, id, source, target, geom, length_m, cost) VALUES
				('cr-sj', 77, 1, 2, ST_GeomFromText($1, 4326), 1000, 1000)`, geomSQL)
		}
	}
	return db
}

func TestGraphLoadFailsClosedOnMissingOrInvalidStoredGeometry(t *testing.T) {
	cases := []struct {
		name           string
		insertRoadEdge bool
		geomSQL        string
		want           string
	}{
		{
			name:           "missing_road_edges_row",
			insertRoadEdge: false,
			want:           "no matching road_edges row",
		},
		{
			name:           "null_geometry",
			insertRoadEdge: true,
			geomSQL:        "NULL",
			want:           "NULL or empty",
		},
		{
			name:           "zero_length_geometry",
			insertRoadEdge: true,
			geomSQL:        "LINESTRING(-84.08 9.93, -84.08 9.93)",
			want:           "zero-length geometry",
		},
		{
			name:           "endpoint_mismatch",
			insertRoadEdge: true,
			geomSQL:        "LINESTRING(-84.08 9.93, -84.06 9.93)",
			want:           "do not match source",
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			db := seedBrokenGeometryRegion(t, tc.insertRoadEdge, tc.geomSQL)
			repo := NewNavigationRepo(db, 50000)

			graph, _, err := repo.regionGraph("cr-sj", "")
			if err == nil {
				t.Fatalf("regionGraph built a graph (%v) from %s", graph, tc.name)
			}
			if graph != nil {
				t.Errorf("regionGraph returned a graph alongside error")
			}
			if !errors.Is(err, errRoadGeometryInvalid) {
				t.Errorf("err = %v, want errRoadGeometryInvalid", err)
			}
			if !strings.Contains(err.Error(), tc.want) {
				t.Errorf("err = %q, want it to mention %q", err.Error(), tc.want)
			}
			if !strings.Contains(err.Error(), "road edge id 77") {
				t.Errorf("err = %q, want offending edge id 77", err.Error())
			}
			if !strings.Contains(err.Error(), "scripts/import-road-network.sh --region cr-sj --force") {
				t.Errorf("err = %q, want actionable re-import hint", err.Error())
			}
			if errors.Is(err, ErrDatasourceUnavailable) || errors.Is(err, ErrPinUncovered) {
				t.Errorf("geometry integrity fault must not be an estimate data gap: %v", err)
			}
			if ids := repo.CachedRegionIDs(); len(ids) != 0 {
				t.Errorf("failed geometry load was cached: %v", ids)
			}
			if _, ok, serr := repo.SnapEdgeWithError(9.93, -84.075, "", "cr-sj"); serr == nil || ok {
				t.Errorf("SnapEdgeWithError = ok %v err %v, want internal error", ok, serr)
			}
		})
	}
}
