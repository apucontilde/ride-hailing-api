package repository

import (
	"errors"
	"fmt"
	"math"
	"testing"

	"github.com/jmoiron/sqlx"

	"ride-hailing-api/internal/routing"
)

// edgeSnapTestGraph is a two-edge chain along lat 9.93 with elevation.
func edgeSnapTestGraph() *routing.Graph {
	return routing.NewGraph(
		[]routing.Node{
			{ID: 1, Lat: 9.9300, Lng: -84.0800, EleM: 100},
			{ID: 2, Lat: 9.9300, Lng: -84.0700, EleM: 110},
			{ID: 3, Lat: 9.9400, Lng: -84.0700, EleM: 120},
		},
		[]routing.Edge{
			{ID: 101, Source: 1, Target: 2, Cost: 1096},
			{ID: 102, Source: 2, Target: 3, Cost: 1112},
		},
	)
}

func TestNativeSnapEdgeProjectsOntoEdgeAndUsesPerpendicularRadius(t *testing.T) {
	g := edgeSnapTestGraph()
	repo := NewNavigationRepo(&sqlx.DB{}, 100)
	repo.graphs["cr-sj"] = &regionGraphEntry{graph: g, datasource: ""}

	// Mid-edge point north of edge 101 by ~55 m: far from either vertex
	// (~560 m) but within 100 m perpendicular of the edge. Edge-based
	// coverage must accept it and project onto the chord.
	lat, lng := 9.9305, -84.0750
	snap, ok, err := repo.SnapEdgeWithError(lat, lng, "", "cr-sj")
	if err != nil {
		t.Fatalf("SnapEdgeWithError: %v", err)
	}
	if !ok {
		t.Fatal("a pin ~55 m perpendicular from the road edge must be covered under a 100 m radius")
	}
	if !snap.Edge.Valid {
		t.Fatalf("snap edge invalid: %+v", snap)
	}
	if snap.Edge.EdgeID != 101 || snap.Edge.Source != 1 || snap.Edge.Target != 2 {
		t.Fatalf("snapped edge = id %d %d->%d, want id 101 1->2", snap.Edge.EdgeID, snap.Edge.Source, snap.Edge.Target)
	}
	if math.Abs(snap.Lat-9.9300) > 1e-6 || math.Abs(snap.Lng-(-84.0750)) > 1e-6 {
		t.Errorf("projected = (%v,%v), want (9.93,-84.075)", snap.Lat, snap.Lng)
	}
	if snap.DistanceM != snap.Edge.PerpendicularDistanceM {
		t.Errorf("DistanceM=%v want the perpendicular distance %v", snap.DistanceM, snap.Edge.PerpendicularDistanceM)
	}
	if snap.DistanceM < 50 || snap.DistanceM > 60 {
		t.Errorf("perpendicular distance = %v m, want ~55 m", snap.DistanceM)
	}
	if math.Abs(snap.Edge.T-0.5) > 1e-6 || math.Abs(snap.Edge.OffsetM-548) > 0.5 {
		t.Errorf("T/Offset = %v/%v, want 0.5/548", snap.Edge.T, snap.Edge.OffsetM)
	}

	// Beyond the perpendicular radius: even though the pin is close to the
	// chord's direction, perpendicular distance > radius is not covered.
	farRepo := NewNavigationRepo(&sqlx.DB{}, 10)
	farRepo.graphs["cr-sj"] = &regionGraphEntry{graph: g, datasource: ""}
	if _, ok, err := farRepo.SnapEdgeWithError(lat, lng, "", "cr-sj"); err != nil || ok {
		t.Fatalf("a ~55 m perpendicular pin must be uncovered under a 10 m radius (ok=%v err=%v)", ok, err)
	}
}

func TestNativeRouteInRegionEdgesReturnsSnappedRoadPolyline(t *testing.T) {
	g := edgeSnapTestGraph()
	repo := NewNavigationRepo(&sqlx.DB{}, 50000)
	repo.graphs["cr-sj"] = &regionGraphEntry{graph: g, datasource: ""}

	fromPin := [2]float64{9.9303, -84.0750} // off edge 101, projects to (9.93,-84.075)
	toPin := [2]float64{9.9353, -84.0695}   // off edge 102, projects to (9.9353,-84.07)
	fromSnap, ok, err := repo.SnapEdgeWithError(fromPin[0], fromPin[1], "", "cr-sj")
	if err != nil || !ok {
		t.Fatalf("from snap ok=%v err=%v", ok, err)
	}
	toSnap, ok, err := repo.SnapEdgeWithError(toPin[0], toPin[1], "", "cr-sj")
	if err != nil || !ok {
		t.Fatalf("to snap ok=%v err=%v", ok, err)
	}

	rows, err := repo.RouteInRegionEdges("cr-sj", "", fromSnap.Edge, toSnap.Edge)
	if err != nil {
		t.Fatalf("RouteInRegionEdges: %v", err)
	}
	if len(rows) < 3 {
		t.Fatalf("rows = %+v, want snapped start, intermediate vertex, snapped end", rows)
	}
	// Polyline must start/end at the snapped projections, never the raw pins.
	if rows[0].Lat != fromSnap.Edge.Lat || rows[0].Lng != fromSnap.Edge.Lng {
		t.Errorf("first row = (%v,%v), want snapped start (%v,%v)", rows[0].Lat, rows[0].Lng, fromSnap.Edge.Lat, fromSnap.Edge.Lng)
	}
	last := rows[len(rows)-1]
	if last.Lat != toSnap.Edge.Lat || last.Lng != toSnap.Edge.Lng {
		t.Errorf("last row = (%v,%v), want snapped end (%v,%v)", last.Lat, last.Lng, toSnap.Edge.Lat, toSnap.Edge.Lng)
	}
	for i, row := range rows {
		if row.NodeSeq != i {
			t.Errorf("row[%d].NodeSeq=%d want %d", i, row.NodeSeq, i)
		}
		if row.Lat == fromPin[0] && row.Lng == fromPin[1] {
			t.Errorf("polyline contains raw from pin: %+v", rows)
		}
		if row.Lat == toPin[0] && row.Lng == toPin[1] {
			t.Errorf("polyline contains raw to pin: %+v", rows)
		}
	}
	// Partial start to shared vertex 2: (1-t)*1096. Partial goal from vertex 2
	// along edge 102: t*1112. No intermediate full edge is needed.
	wantMeters := (1-fromSnap.Edge.T)*1096 + toSnap.Edge.T*1112
	if math.Abs(last.AggCost-wantMeters) > 1e-6 {
		t.Errorf("AggCost=%v want %v (partial edges prorated)", last.AggCost, wantMeters)
	}
	if last.DurationS <= 0 {
		t.Errorf("DurationS=%v want positive grade-aware duration", last.DurationS)
	}
	// Zero weights => ElevationAware false and ascent/descent hidden.
	if last.ElevationAware || last.AscentM != 0 || last.DescentM != 0 {
		t.Errorf("flat totals = aware %v/%v/%v, want false/0/0", last.ElevationAware, last.AscentM, last.DescentM)
	}
	// Non-last rows carry only geometry.
	if rows[0].AggCost != 0 || rows[0].DurationS != 0 || rows[0].ElevationAware {
		t.Errorf("non-last row carries totals: %+v", rows[0])
	}
}

func TestNativeSnapEdgeWithErrorDistinguishesRoadNetworkMissingFromDatasourceUnavailable(t *testing.T) {
	// Seed the per-region in-flight load result so the regionGraph error split
	// is exercised without a live database.
	withLoadErr := func(err error) *NativeNavigationRepo {
		done := make(chan struct{})
		close(done)
		repo := NewNavigationRepo(&sqlx.DB{}, 50000)
		repo.loading["cr-sj"] = &graphLoad{done: done, err: err}
		return repo
	}

	t.Run("road_network_missing_is_internal_error", func(t *testing.T) {
		missing := fmt.Errorf("%w for region %q: run scripts/import-road-network.sh --region cr-sj",
			errRoadNetworkMissing, "cr-sj")
		repo := withLoadErr(missing)
		snap, ok, err := repo.SnapEdgeWithError(9.93, -84.08, "", "cr-sj")
		if err == nil {
			t.Fatalf("SnapEdgeWithError err=nil ok=%v snap=%+v; missing road network must propagate as an internal error", ok, snap)
		}
		if !errors.Is(err, errRoadNetworkMissing) {
			t.Errorf("err=%v want wrapped errRoadNetworkMissing", err)
		}
		if ok {
			t.Error("missing road network must not report covered")
		}
		if errors.Is(err, ErrDatasourceUnavailable) || errors.Is(err, ErrPinUncovered) {
			t.Errorf("missing road network must not read as a data-gap estimate: %v", err)
		}
	})

	t.Run("datasource_unavailable_stays_not_covered_for_estimate", func(t *testing.T) {
		unavailable := fmt.Errorf("%w: datasource %q has no usable pool", ErrDatasourceUnavailable, "lc-db")
		repo := withLoadErr(unavailable)
		snap, ok, err := repo.SnapEdgeWithError(9.93, -84.08, "", "cr-sj")
		if err != nil || ok {
			t.Fatalf("SnapEdgeWithError ok=%v err=%v snap=%+v, want not covered with nil error (estimate path)", ok, err, snap)
		}
	})
}

func TestNativeRouteInRegionEdgesDisconnectedCoveredGraphStaysNoRoute(t *testing.T) {
	g := routing.NewGraph(
		[]routing.Node{
			{ID: 1, Lat: 9.9300, Lng: -84.0800},
			{ID: 2, Lat: 9.9300, Lng: -84.0700},
			{ID: 3, Lat: 9.9500, Lng: -84.0800},
			{ID: 4, Lat: 9.9500, Lng: -84.0700},
		},
		[]routing.Edge{
			{ID: 1, Source: 1, Target: 2, Cost: 1096},
			{ID: 2, Source: 3, Target: 4, Cost: 1096},
		},
	)
	repo := NewNavigationRepo(nil, 50000)
	repo.graphs["cr-sj"] = &regionGraphEntry{graph: g, datasource: ""}
	from, _ := g.NearestEdge(9.93, -84.075)
	to, _ := g.NearestEdge(9.95, -84.075)
	if _, err := repo.RouteInRegionEdges("cr-sj", "", from, to); !errors.Is(err, routing.ErrNoRoute) {
		t.Fatalf("err=%v want routing.ErrNoRoute", err)
	}
}

func TestShapeEdgeRouteResultsCarriesTotalsOnLastRowOnly(t *testing.T) {
	g := routing.NewGraph(
		[]routing.Node{
			{ID: 1, Lat: 0, Lng: 0, EleM: 100},
			{ID: 2, Lat: 0, Lng: 0.01, EleM: 110},
		},
		[]routing.Edge{{ID: 1, Source: 1, Target: 2, Cost: 1112}},
	)
	weights := routing.CostWeights{AscentW: 12, DescentW: 0.3, MaxGrade: 0.15, DeadbandM: 0}
	from, _ := g.NearestEdge(0, 0)
	to, _ := g.NearestEdge(0, 0.01)
	p, err := g.RouteEdgeSnapped(from, to, weights)
	if err != nil {
		t.Fatalf("RouteEdgeSnapped: %v", err)
	}
	rows, err := shapeEdgeRouteResults(p, weights)
	if err != nil {
		t.Fatalf("shapeEdgeRouteResults: %v", err)
	}
	if len(rows) != len(p.Polyline) {
		t.Fatalf("rows=%d want polyline points %d", len(rows), len(p.Polyline))
	}
	last := rows[len(rows)-1]
	if last.AggCost != p.Meters || last.DurationS != p.DurationS {
		t.Errorf("last totals = %v/%v want %v/%v", last.AggCost, last.DurationS, p.Meters, p.DurationS)
	}
	if !last.ElevationAware || last.AscentM != 10 || last.DescentM != 0 {
		t.Errorf("elevation totals = aware %v ascent %v descent %v, want true/10/0", last.ElevationAware, last.AscentM, last.DescentM)
	}
	for i := 0; i < len(rows)-1; i++ {
		if rows[i].AggCost != 0 || rows[i].DurationS != 0 || rows[i].ElevationAware || rows[i].AscentM != 0 {
			t.Errorf("non-last row %d carries totals: %+v", i, rows[i])
		}
	}
}
