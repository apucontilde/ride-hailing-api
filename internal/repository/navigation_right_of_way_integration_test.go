//go:build integration

package repository

import (
	"errors"
	"strings"
	"testing"

	"ride-hailing-api/internal/routing"
)

// The tests below live with the existing TEMP-table integration harness:
// seedRegionTables creates a pre-migration 4-column road_network_edges_pgr
// (the old schema); each migration-053 test ALTERs its TEMP table to the new
// shape so both pre-migration compatibility and the new schema are exercised.
func TestRightOfWayFlagOffOldSchemaRoutesUndirected(t *testing.T) {
	db := seedRegionTables(t)
	repo := NewNavigationRepo(db, 50000) // flag off (default)

	fromLat, fromLng := sjPin(1)
	toLat, toLng := sjPin(4)
	got, err := repo.RouteInRegion("cr-sj", "", fromLat, fromLng, toLat, toLng)
	if err != nil {
		t.Fatalf("forward route on pre-migration schema: %v", err)
	}
	if last := got[len(got)-1]; last.AggCost != 300 {
		t.Errorf("forward AggCost = %v, want 300", last.AggCost)
	}
	rev, err := repo.RouteInRegion("cr-sj", "", toLat, toLng, fromLat, fromLng)
	if err != nil {
		t.Fatalf("reverse route on pre-migration schema (flag off must stay undirected): %v", err)
	}
	if last := rev[len(rev)-1]; last.AggCost != 300 {
		t.Errorf("reverse AggCost = %v, want 300", last.AggCost)
	}
}

func TestRightOfWayFlagOffNewSchemaIgnoresDirectionAndClass(t *testing.T) {
	db := seedRegionTables(t)
	mustExec(t, db, `ALTER TABLE road_network_edges_pgr
		ADD COLUMN oneway SMALLINT NOT NULL DEFAULT 0 CHECK (oneway IN (-1, 0, 1)),
		ADD COLUMN highway_type TEXT,
		ADD COLUMN road_class SMALLINT NOT NULL DEFAULT 0 CHECK (road_class >= 0 AND road_class <= 7),
		ADD COLUMN osm_way_id BIGINT,
		ADD COLUMN max_speed_kmh INTEGER`)
	mustExec(t, db, `UPDATE road_network_edges_pgr
		SET oneway = 1, highway_type = 'residential', road_class = 5,
		    osm_way_id = 9000 + id, max_speed_kmh = 30
		WHERE region_id = 'cr-sj'`)

	repo := NewNavigationRepo(db, 50000) // flag off
	fromLat, fromLng := sjPin(4)
	toLat, toLng := sjPin(1)
	// All cr-sj edges are stored source->target-only, but flag-off must ignore
	// direction/class and keep today's undirected, flat routing behavior.
	got, err := repo.RouteInRegion("cr-sj", "", fromLat, fromLng, toLat, toLng)
	if err != nil {
		t.Fatalf("reverse route with flag off on new schema: %v", err)
	}
	last := got[len(got)-1]
	if last.AggCost != 300 {
		t.Errorf("AggCost = %v, want 300 metres", last.AggCost)
	}
	if last.ElevationAware {
		t.Error("flag-off route claimed ElevationAware")
	}
}

func TestRightOfWayFlagOnMapsColumnsAndRoutesDirected(t *testing.T) {
	db := seedRegionTables(t)
	mustExec(t, db, `ALTER TABLE road_network_edges_pgr
		ADD COLUMN oneway SMALLINT NOT NULL DEFAULT 0 CHECK (oneway IN (-1, 0, 1)),
		ADD COLUMN highway_type TEXT,
		ADD COLUMN road_class SMALLINT NOT NULL DEFAULT 0 CHECK (road_class >= 0 AND road_class <= 7),
		ADD COLUMN osm_way_id BIGINT,
		ADD COLUMN max_speed_kmh INTEGER`)
	mustExec(t, db, `UPDATE road_network_edges_pgr
		SET oneway = 1, highway_type = 'residential', road_class = 5,
		    osm_way_id = 1000 + id, max_speed_kmh = 30
		WHERE region_id = 'cr-sj'`)

	edges, err := loadRegionEdges(db, "cr-sj", true)
	if err != nil {
		t.Fatalf("loadRegionEdges flag-on: %v", err)
	}
	if len(edges) != 3 {
		t.Fatalf("loaded %d edges, want 3", len(edges))
	}
	for _, e := range edges {
		if e.Oneway != 1 || e.Class != 5 {
			t.Errorf("edge %d mapped oneway=%d class=%d, want 1/5", e.ID, e.Oneway, e.Class)
		}
		if e.Cost != 100 {
			t.Errorf("edge %d cost = %v, want pure metres 100", e.ID, e.Cost)
		}
	}

	repo := NewNavigationRepo(db, 50000).configureRightOfWay(true)
	fromLat, fromLng := sjPin(1)
	toLat, toLng := sjPin(4)
	got, err := repo.RouteInRegion("cr-sj", "", fromLat, fromLng, toLat, toLng)
	if err != nil {
		t.Fatalf("forward directed route: %v", err)
	}
	if last := got[len(got)-1]; last.AggCost != 300 {
		t.Errorf("forward AggCost = %v, want 300", last.AggCost)
	}
	if _, err := repo.RouteInRegion("cr-sj", "", toLat, toLng, fromLat, fromLng); !errors.Is(err, routing.ErrNoRoute) {
		t.Fatalf("reverse directed route err = %v, want routing.ErrNoRoute", err)
	}

	// Edge-snap route through the same directed graph: forward succeeds, and
	// reverse is an honest covered-but-directed-unreachable ErrNoRoute.
	fromSnap, ok, err := repo.SnapEdgeWithError(0.0015, 0, "", "cr-sj")
	if err != nil || !ok {
		t.Fatalf("from snap ok=%v err=%v", ok, err)
	}
	toSnap, ok, err := repo.SnapEdgeWithError(0.0025, 0, "", "cr-sj")
	if err != nil || !ok {
		t.Fatalf("to snap ok=%v err=%v", ok, err)
	}
	rows, err := repo.RouteInRegionEdges("cr-sj", "", fromSnap.Edge, toSnap.Edge)
	if err != nil {
		t.Fatalf("forward edge route: %v", err)
	}
	if last := rows[len(rows)-1]; last.AggCost != 100 {
		t.Errorf("forward partial AggCost = %v, want 50+50=100", last.AggCost)
	}
	_, err = repo.RouteInRegionEdges("cr-sj", "", toSnap.Edge, fromSnap.Edge)
	if !errors.Is(err, routing.ErrNoRoute) {
		t.Fatalf("reverse edge route err = %v, want routing.ErrNoRoute", err)
	}
	if errors.Is(err, ErrDatasourceUnavailable) || errors.Is(err, ErrPinUncovered) {
		t.Errorf("directed unreachable must not read as a data-gap estimate: %v", err)
	}
}

func TestRightOfWayFlagOnMissingColumnsFailsClosed(t *testing.T) {
	db := seedRegionTables(t) // legacy 4-column schema, no migration 053 columns
	repo := NewNavigationRepo(db, 50000).configureRightOfWay(true)

	fromLat, fromLng := sjPin(1)
	toLat, toLng := sjPin(4)
	_, err := repo.RouteInRegion("cr-sj", "", fromLat, fromLng, toLat, toLng)
	if err == nil {
		t.Fatal("flag-on graph load on missing columns succeeded; want fail-closed error")
	}
	if !errors.Is(err, errRightOfWaySchemaMissing) {
		t.Fatalf("err = %v, want wrapped errRightOfWaySchemaMissing", err)
	}
	if errors.Is(err, ErrDatasourceUnavailable) || errors.Is(err, ErrPinUncovered) {
		t.Errorf("missing right-of-way schema must be a routing-layer failure, not estimate: %v", err)
	}
	for _, want := range []string{"cr-sj", "scripts/import-road-network.sh --region cr-sj --force", "restart"} {
		if !strings.Contains(err.Error(), want) {
			t.Errorf("error %q missing actionable detail %q", err.Error(), want)
		}
	}

	snap, ok, snapErr := repo.SnapEdgeWithError(0.0015, 0, "", "cr-sj")
	if snapErr == nil {
		t.Fatalf("SnapEdgeWithError err=nil ok=%v snap=%+v; missing schema must fail closed", ok, snap)
	}
	if !errors.Is(snapErr, errRightOfWaySchemaMissing) {
		t.Errorf("snap err = %v, want wrapped errRightOfWaySchemaMissing", snapErr)
	}
	if ok {
		t.Error("missing schema must not report coverage")
	}
}

func TestRightOfWayClassPreferenceAppliedByRepo(t *testing.T) {
	db := seedRegionTables(t)
	mustExec(t, db, `ALTER TABLE road_network_edges_pgr
		ADD COLUMN oneway SMALLINT NOT NULL DEFAULT 0 CHECK (oneway IN (-1, 0, 1)),
		ADD COLUMN highway_type TEXT,
		ADD COLUMN road_class SMALLINT NOT NULL DEFAULT 0 CHECK (road_class >= 0 AND road_class <= 7),
		ADD COLUMN osm_way_id BIGINT,
		ADD COLUMN max_speed_kmh INTEGER`)
	// Edge 1 (1->2, 100 m) is residential; add a 130 m primary parallel edge.
	mustExec(t, db, `UPDATE road_network_edges_pgr
		SET highway_type = 'residential', road_class = 5
		WHERE region_id = 'cr-sj' AND id = 1`)
	mustExec(t, db, `INSERT INTO road_network_edges_pgr
		(region_id, id, source, target, cost, oneway, highway_type, road_class, osm_way_id)
		VALUES ('cr-sj', 10, 1, 2, 130, 0, 'primary', 2, 9999)`)

	fromLat, fromLng := sjPin(1)
	toLat, toLng := sjPin(2)

	offRepo := NewNavigationRepo(db, 50000)
	off, err := offRepo.RouteInRegion("cr-sj", "", fromLat, fromLng, toLat, toLng)
	if err != nil {
		t.Fatalf("flag-off route: %v", err)
	}
	if last := off[len(off)-1]; last.AggCost != 100 {
		t.Errorf("flag-off AggCost = %v, want length-optimal residential 100", last.AggCost)
	}

	onRepo := NewNavigationRepo(db, 50000).configureRightOfWay(true)
	on, err := onRepo.RouteInRegion("cr-sj", "", fromLat, fromLng, toLat, toLng)
	if err != nil {
		t.Fatalf("flag-on route: %v", err)
	}
	last := on[len(on)-1]
	if last.AggCost != 130 {
		t.Errorf("flag-on AggCost = %v, want preferred primary 130 m (reported as true metres)", last.AggCost)
	}
	if last.ElevationAware {
		t.Error("class-only right-of-way profile must not claim ElevationAware")
	}
}
