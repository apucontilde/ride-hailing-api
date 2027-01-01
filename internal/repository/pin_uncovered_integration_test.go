//go:build integration

package repository

// Single-source snapping against a real database.
//
// Native Snap now uses the same in-memory graph as routing (the offline
// PostGIS ST_Distance snap path is only retained for direct pgRouting repo
// compatibility), so coverage and routing agree on the vertex AND the radius
// formula. This test runs the real DB-backed graph loader + Snap near the
// 50000 m boundary and asserts the covered pin routes. It needs a live PostGIS
// DB (`docker compose up -d`) and shadows the real tables with TEMP tables on a
// single-connection handle, so the real SJ import is never touched.

import (
	"math"
	"testing"

	"github.com/jmoiron/sqlx"
	_ "github.com/lib/pq"

	"ride-hailing-api/internal/routing"
)

const (
	bandRegion   = "cr-sj"
	bandRadiusM  = 50000.0
	bandVertexAt = 9.93 // ~San Jose: the latitude a real deployment snaps at
	bandVertexNg = -84.08
)

// seedBandRegion creates a TEMP registry + a two-vertex region network at the
// San Jose latitude, joined by one edge. The vertices are NOT at
// (id*0.001, 0) like the shared fixture: the divergence this test measures is
// latitude-dependent, so the fixture has to sit where a real import does.
func seedBandRegion(t *testing.T) *sqlx.DB {
	t.Helper()
	db := connectPG(t)
	db.SetMaxOpenConns(1)
	dropRegionTables(t, db, "road_network_edges_pgr", "road_network_vertices_pgr", "routing_regions", "road_edges")

	createRoutingRegionsTable(t, db)
	mustExec(t, db, "INSERT INTO routing_regions (region_id, level, name, parent_region, "+
		"bbox_lon_min, bbox_lat_min, bbox_lon_max, bbox_lat_max, default_region, datasource) VALUES "+
		"('cr-sj', 'state', 'San Jose', NULL, -84.50, 9.00, -83.50, 10.20, TRUE, NULL)")

	createRegionTables(t, db)
	for id, lat := range map[int64]float64{1: bandVertexAt, 2: bandVertexAt + 0.01} {
		mustExec(t, db, "INSERT INTO road_network_vertices_pgr (region_id, id, the_geom, lat, lng) "+
			"VALUES ($1, $2, ST_SetSRID(ST_MakePoint($3, $4), 4326), $4, $3)",
			bandRegion, id, bandVertexNg, lat)
	}
	mustExec(t, db, "INSERT INTO road_network_edges_pgr (region_id, id, source, target, cost) "+
		"VALUES ($1, 1, 1, 2, 1112)", bandRegion)
	insertStraightGeometryForRegion(t, db, bandRegion)
	return db
}

// pinSouthOf walks a pin south of the band's first vertex until the ENGINE's own
// snap measures targetM to it, then returns it. The distance the test then
// compares is the one the Go gate would have measured.
func pinSouthOfVertex(t *testing.T, targetM float64) (lat, lng float64) {
	t.Helper()
	lo, hi := 0.0, 5.0
	for i := 0; i < 200; i++ {
		mid := (lo + hi) / 2
		if routing.HaversineMeters(bandVertexAt, bandVertexNg, bandVertexAt-mid, bandVertexNg) < targetM {
			lo = mid
		} else {
			hi = mid
		}
	}
	return bandVertexAt - (lo+hi)/2, bandVertexNg
}

// Covered vs uncovered uses one predicate: a pin the graph Snap accepts routes,
// and one past the radius does not claim coverage. There is no second formula
// that can disagree afterwards.
func TestRealSnapAndEngineGateAgreeOnSingleSnapSource(t *testing.T) {
	db := seedBandRegion(t)
	repo := NewNavigationRepo(db, bandRadiusM)

	coveredLat, coveredLng := pinSouthOfVertex(t, 49500)
	snap, covered := repo.Snap(coveredLat, coveredLng, "", bandRegion)
	if !covered {
		t.Fatalf("a pin ~49500 m from the vertex must be covered under %.0f m", bandRadiusM)
	}
	// The snap distance is the edge-projection (point-to-segment) distance;
	// for a pin due south of the first vertex it clamps to that vertex and
	// agrees with the great-circle distance within floating-point tolerance.
	wantDist := routing.HaversineMeters(coveredLat, coveredLng, bandVertexAt, bandVertexNg)
	if snap.DistanceM >= bandRadiusM || math.Abs(snap.DistanceM-wantDist) > 0.5 {
		t.Fatalf("snap distance = %.1f m, want the graph distance ~%.1f m under %.0f m", snap.DistanceM, wantDist, bandRadiusM)
	}
	nodes, err := repo.RouteInRegionVertices(bandRegion, "", snap.VertexID, 2)
	if err != nil || len(nodes) == 0 || nodes[len(nodes)-1].AggCost != 1112 {
		t.Fatalf("vertex route after Snap = %+v / %v, want the 1112 m hop", nodes, err)
	}

	uncoveredLat, uncoveredLng := pinSouthOfVertex(t, 50113)
	if _, covered := repo.Snap(uncoveredLat, uncoveredLng, "", bandRegion); covered {
		t.Fatal("a pin beyond the radius must not be covered by the same graph snap")
	}
}

// A pin PostGIS also calls uncovered is not covered: the resolver walks past
// the region and the service answers an estimate. This is the case the shipped
// 50000 m default exists for, and it must not have become a 500 anywhere along
// the way.
func TestRealUncoveredPinIsUncovered(t *testing.T) {
	db := seedBandRegion(t)
	repo := NewNavigationRepo(db, bandRadiusM)

	lat, lng := pinSouthOfVertex(t, 60000)
	if _, covered := repo.Snap(lat, lng, "", bandRegion); covered {
		t.Fatal("a 60 km pin must be uncovered under the 50000 m radius")
	}

	nodes, err := repo.RouteInRegion(bandRegion, "", lat, lng, bandVertexAt+0.01, bandVertexNg)
	if err != nil {
		t.Fatalf("a pin no region covers must not reach the region router as an error the service cannot degrade: %v", err)
	}
	if len(nodes) == 0 {
		t.Fatal("expected the road route for a covered destination, got no nodes")
	}
}
