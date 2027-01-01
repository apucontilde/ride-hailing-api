//go:build integration

package repository

import (
	"errors"
	"testing"

	"github.com/jmoiron/sqlx"
	_ "github.com/lib/pq"

	"ride-hailing-api/internal/config"
	"ride-hailing-api/internal/routing"
)

// These tests need a live PostGIS+pgRouting DB (`docker compose up -d`). They
// seed the SAME-NAMED tables as TEMP tables on a dedicated single-connection
// handle, so the session's unqualified table references (region-scoped snap and
// pgr_dijkstra edges_sql) resolve to the tiny fixture instead of the real
// import. A real SJ graph is never touched.
const (
	pgrRegion = "cr-sj"
	// pgrLoneLat places the edge-less vertex 30 beside routable vertex 4 in
	// component A, so a pin on vertex 30 must skip it and snap to vertex 4
	// (within the pgRouting test's snap radius), never to remote component B.
	pgrLoneLat = 0.0045
)

func connectPG(t *testing.T) *sqlx.DB {
	t.Helper()
	db, err := sqlx.Connect("postgres", config.Load().DatabaseURL())
	if err != nil {
		t.Skipf("no database available (need `docker compose up -d`): %v", err)
	}
	t.Cleanup(func() { _ = db.Close() })
	return db
}

func mustExec(tb testing.TB, db *sqlx.DB, q string, args ...any) {
	tb.Helper()
	if _, err := db.Exec(q, args...); err != nil {
		tb.Fatalf("exec error: %v (query: %s)", err, q)
	}
}

func pgHasExtension(t *testing.T, db *sqlx.DB) bool {
	t.Helper()
	var present bool
	if err := db.Get(&present, "SELECT EXISTS(SELECT 1 FROM pg_extension WHERE extname = 'pgrouting')"); err != nil {
		t.Fatalf("extension check failed: %v", err)
	}
	return present
}

// seedPGRTestGraph creates temp pgr tables containing:
//
//	component A (chain):   1-2-3-4, 100 m per hop
//	component B (remote):  20-21, 50 m
//	lone vertex:           30 (no edges), beside vertex 4 at pgrLoneLat
//
// Routable vertex id N sits at (lat = N*0.001, lng = 0), so pinning a query
// exactly on a vertex coordinate snaps with zero distance and no index-tie
// ambiguity.
func seedPGRTestGraph(t *testing.T) *sqlx.DB {
	t.Helper()
	db := connectPG(t)
	db.SetMaxOpenConns(1) // temp tables must stay visible to every repo query
	t.Cleanup(func() {
		_, _ = db.Exec("DROP TABLE IF EXISTS road_network_vertices_pgr")
		_, _ = db.Exec("DROP TABLE IF EXISTS road_network_edges_pgr")
	})

	createRegionTables(t, db)

	for _, id := range []int64{1, 2, 3, 4, 20, 21} {
		lat := float64(id) * 0.001
		mustExec(t, db, "INSERT INTO road_network_vertices_pgr (region_id, id, the_geom, lat, lng) "+
			"VALUES ($1, $2, ST_SetSRID(ST_MakePoint(0, $3), 4326), $3, 0)", pgrRegion, id, lat)
	}
	mustExec(t, db, "INSERT INTO road_network_vertices_pgr (region_id, id, the_geom, lat, lng) "+
		"VALUES ($1, $2, ST_SetSRID(ST_MakePoint(0, $3), 4326), $3, 0)", pgrRegion, 30, pgrLoneLat)
	edges := []struct {
		id, s, t int64
		cost     float64
	}{
		{1, 1, 2, 100}, {2, 2, 3, 100}, {3, 3, 4, 100},
		{4, 20, 21, 50},
	}
	for _, e := range edges {
		mustExec(t, db, "INSERT INTO road_network_edges_pgr (region_id, id, source, target, cost) "+
			"VALUES ($1, $2, $3, $4, $5)", pgrRegion, e.id, e.s, e.t, e.cost)
	}
	insertStraightGeometryForRegion(t, db, pgrRegion)
	return db
}

func TestPGRoutingRepoRouteInRegion(t *testing.T) {
	db := seedPGRTestGraph(t)
	repo := NewPGRoutingRepo(db, 50000)

	// v1 at lat 0.001, v4 at lat 0.004.
	pin := func(v int64) (lat, lng float64) { return float64(v) * 0.001, 0 }

	t.Run("same_vid", func(t *testing.T) {
		lat, lng := pin(2)
		got, err := repo.RouteInRegion(pgrRegion, "", lat, lng, lat, lng)
		if err != nil {
			t.Fatalf("same-vid must not error: %v", err)
		}
		if len(got) != 1 || got[0].NodeID != 2 || got[0].AggCost != 0 {
			t.Fatalf("got %+v, want single 0-cost v2 point", got)
		}
	})

	t.Run("one_hop", func(t *testing.T) {
		fLat, fLng := pin(1)
		tLat, tLng := pin(2)
		got, err := repo.RouteInRegion(pgrRegion, "", fLat, fLng, tLat, tLng)
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		assertChain(t, got, []int64{1, 2}, 100)
	})

	t.Run("multi_hop", func(t *testing.T) {
		fLat, fLng := pin(1)
		tLat, tLng := pin(4)
		got, err := repo.RouteInRegion(pgrRegion, "", fLat, fLng, tLat, tLng)
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		assertChain(t, got, []int64{1, 2, 3, 4}, 300)
	})

	t.Run("no_route_across_components", func(t *testing.T) {
		fLat, fLng := pin(1)
		tLat, tLng := pin(20)
		_, err := repo.RouteInRegion(pgrRegion, "", fLat, fLng, tLat, tLng)
		if err != routing.ErrNoRoute {
			t.Fatalf("want %v, got %v", routing.ErrNoRoute, err)
		}
	})

	t.Run("lone_vertex_snaps_to_nearest_routable_vertex", func(t *testing.T) {
		// The target pin sits on lone vertex 30 beside vertex 4; 30 has no
		// usable edge, so it must be skipped and the pin resolves to nearest
		// routable vertex 4 (component A), not remote component B.
		fLat, fLng := pin(1)
		tLat, tLng := pgrLoneLat, 0.0
		got, err := repo.RouteInRegion(pgrRegion, "", fLat, fLng, tLat, tLng)
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		assertChain(t, got, []int64{1, 2, 3, 4}, 300)
	})

	t.Run("route_from_vertices_skips_resnap", func(t *testing.T) {
		got, err := repo.RouteInRegionVertices(pgrRegion, "", 1, 4)
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		assertChain(t, got, []int64{1, 2, 3, 4}, 300)
	})
}

// assertChain asserts an exact node sequence whose total cost is wantAgg
// (hop-cost 100 in the fixture).
func assertChain(t *testing.T, got []RouteResult, wantNodes []int64, wantAgg float64) {
	t.Helper()
	if len(got) != len(wantNodes) {
		t.Fatalf("length %d != %d: %+v", len(got), len(wantNodes), got)
	}
	for i, id := range wantNodes {
		if got[i].NodeID != int(id) {
			t.Errorf("node[%d] = %d, want %d", i, got[i].NodeID, id)
		}
		if got[i].NodeSeq != i {
			t.Errorf("nodeseq[%d] = %d, want %d", i, got[i].NodeSeq, i)
		}
		if got[i].AggCost > 0 && i == 0 {
			t.Errorf("first node of a non-trivial route should have agg_cost 0, got %v", got[i].AggCost)
		}
	}
	if got[len(got)-1].AggCost != wantAgg {
		t.Errorf("total agg_cost = %v, want %v", got[len(got)-1].AggCost, wantAgg)
	}
}

// TestPGRoutingRepoSnapRadius is the pgRouting-engine parity of the native
// snap-radius suite (snap_radius_test.go): the opt-in pgr_dijkstra path must
// apply the same ROUTING_SNAP_RADIUS_M coverage rule as the native engine, so
// the two engines never disagree about a pin. It is integration-only because it
// needs live pgRouting, which is why it is not merged with the native tests.
func TestPGRoutingRepoSnapRadius(t *testing.T) {
	db := seedPGRTestGraph(t)

	// A pin ~1 degree from every vertex is "not covered" under a positive
	// radius; the engine reports ErrPinUncovered for the service to degrade to
	// an estimate.
	uncovered := NewPGRoutingRepo(db, 1000)
	if _, err := uncovered.RouteInRegion(pgrRegion, "", 1.0, 1.0, 2.0, 2.0); !errors.Is(err, ErrPinUncovered) {
		t.Fatalf("far pin with radius 1000: want %v, got %v", ErrPinUncovered, err)
	}

	// A non-positive radius fails closed too (no always-snap opt-in).
	zeroRadius := NewPGRoutingRepo(db, 0)
	if _, err := zeroRadius.RouteInRegion(pgrRegion, "", 0.001, 0, 0.002, 0); !errors.Is(err, ErrPinUncovered) {
		t.Fatalf("radius 0: want %v (fail closed), got %v", ErrPinUncovered, err)
	}

	// Covered pins under a positive radius still route normally.
	covered := NewPGRoutingRepo(db, 50000)
	got, err := covered.RouteInRegion(pgrRegion, "", 0.001, 0, 0.002, 0)
	if err != nil {
		t.Fatalf("covered pins under radius 50000 should route, got error: %v", err)
	}
	assertChain(t, got, []int64{1, 2}, 100)
}

func TestNewRoutingRepository(t *testing.T) {
	db := connectPG(t)
	hasPGR := pgHasExtension(t, db)

	// The factory always returns the region-aware composite wrapper; native A*
	// stays the default and fallback for every region whose flag is off.
	repo := NewRoutingRepository(db, &config.Config{RoutingSnapRadiusM: config.DefaultRoutingSnapRadiusM})
	composite, ok := repo.(*CompositeNavigationRepo)
	if !ok {
		t.Fatalf("factory returned %T, want *CompositeNavigationRepo", repo)
	}
	if composite.usePGRouting("cr-sj", "") {
		t.Error("pgRouting selected for a region with no feature override and default off")
	}

	// Enabled feature flag only selects pgRouting when the extension exists on
	// the region's datasource pool.
	enabledComposite, ok := NewRoutingRepository(db, &config.Config{
		RoutingSnapRadiusM: config.DefaultRoutingSnapRadiusM,
		Features:           config.FeatureFlags{PGRoutingEnabled: true},
	}).(*CompositeNavigationRepo)
	if !ok {
		t.Fatal("factory did not return composite for enabled pgRouting")
	}
	got := enabledComposite.usePGRouting("cr-sj", "")
	if got != hasPGR {
		t.Errorf("usePGRouting with flag=true and extension present=%v = %v, want %v", hasPGR, got, hasPGR)
	}
}
