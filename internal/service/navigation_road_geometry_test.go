package service

import (
	"math"
	"testing"

	"ride-hailing-api/internal/model"
	"ride-hailing-api/internal/repository"
	"ride-hailing-api/internal/routing"
)

// curvedNavRepo routes through a real in-memory routing.Graph carrying stored
// geometry, wrapped in the region-scoped NavigationRepository contract.
type curvedNavRepo struct {
	g *routing.Graph
}

func (r *curvedNavRepo) RegisteredRegions() ([]model.RegionRef, error) {
	return []model.RegionRef{{
		RegionID: "cr-sj", Level: "state", Default: true,
		BBox: [4]float64{-84.5, 9.0, -83.5, 10.2},
	}}, nil
}

func (r *curvedNavRepo) edgeSnap(lat, lng float64) (model.SnapResult, bool) {
	best, ok := r.g.NearestEdge(lat, lng)
	if !ok {
		return model.SnapResult{}, false
	}
	vertexID := best.Source
	if routing.HaversineMeters(best.Lat, best.Lng, best.TargetLat, best.TargetLng) <
		routing.HaversineMeters(best.Lat, best.Lng, best.SourceLat, best.SourceLng) {
		vertexID = best.Target
	}
	return model.SnapResult{
		VertexID: vertexID, DistanceM: best.PerpendicularDistanceM,
		Lat: best.Lat, Lng: best.Lng, Edge: best,
	}, true
}

func (r *curvedNavRepo) Snap(lat, lng float64, _, _ string) (model.SnapResult, bool) {
	return r.edgeSnap(lat, lng)
}

func (r *curvedNavRepo) SnapEdgeWithError(lat, lng float64, _, _ string) (model.SnapResult, bool, error) {
	snap, ok := r.edgeSnap(lat, lng)
	return snap, ok, nil
}

func (r *curvedNavRepo) RouteInRegion(_, _ string, fromLat, fromLng, toLat, toLng float64) ([]repository.RouteResult, error) {
	p, err := r.g.RouteWithWeights(fromLat, fromLng, toLat, toLng, routing.CostWeights{})
	if err != nil {
		return nil, err
	}
	return shapeCurvedRows(p), nil
}

func (r *curvedNavRepo) RouteInRegionEdges(_, _ string, from, to routing.EdgeSnapResult) ([]repository.RouteResult, error) {
	p, err := r.g.RouteEdgeSnapped(from, to, routing.CostWeights{})
	if err != nil {
		return nil, err
	}
	return shapeCurvedRows(p), nil
}

func shapeCurvedRows(p *routing.Path) []repository.RouteResult {
	rows := make([]repository.RouteResult, len(p.Polyline))
	for i, pt := range p.Polyline {
		rows[i] = repository.RouteResult{NodeSeq: i, Lat: pt.Lat, Lng: pt.Lng}
	}
	if len(rows) > 0 {
		last := &rows[len(rows)-1]
		last.AggCost = p.Meters
		last.DurationS = p.DurationS
		last.AscentM = p.AscentM
		last.DescentM = p.DescentM
	}
	return rows
}

func curvedItineraryGraph() *routing.Graph {
	return routing.NewGraph(
		[]routing.Node{
			{ID: 1, Lat: 9.93, Lng: -84.08},
			{ID: 2, Lat: 9.93, Lng: -84.07},
			{ID: 3, Lat: 9.93, Lng: -84.06},
		},
		[]routing.Edge{
			{
				ID: 1, Source: 1, Target: 2, Cost: 1000,
				Geometry: []routing.Point{
					{Lat: 9.93, Lng: -84.08},
					{Lat: 9.932, Lng: -84.075},
					{Lat: 9.93, Lng: -84.07},
				},
			},
			{
				ID: 2, Source: 2, Target: 3, Cost: 1000,
				Geometry: []routing.Point{
					{Lat: 9.93, Lng: -84.07},
					{Lat: 9.928, Lng: -84.065},
					{Lat: 9.93, Lng: -84.06},
				},
			},
		},
	)
}

func TestGetItineraryRouteCurvedLegsJoinOnRoadWithStoredGeometry(t *testing.T) {
	repo := &curvedNavRepo{g: curvedItineraryGraph()}
	svc := NewNavigationService(repo)

	pickup := model.LatLng{Lat: 9.9304, Lng: -84.0795} // off edge 1 near its source
	stop := model.LatLng{Lat: 9.9302, Lng: -84.0702}   // off-road pin near shared vertex 2
	dropoff := model.LatLng{Lat: 9.9285, Lng: -84.0625}
	got, err := svc.GetItineraryRoute([]model.LatLng{pickup, stop, dropoff})
	if err != nil {
		t.Fatalf("curved itinerary: %v", err)
	}
	if got.IsEstimate {
		t.Fatal("a covered curved itinerary must not be an estimate")
	}
	if got.DistanceMeters <= 0 || got.DurationSecs <= 0 {
		t.Errorf("totals = %d m / %d s, want positive road totals", got.DistanceMeters, got.DurationSecs)
	}
	if len(got.Polyline) < 5 {
		t.Fatalf("curved itinerary polyline = %+v, want stored road-following geometry with intermediate vertices", got.Polyline)
	}

	// Ready route starts/ends at the snapped projections, never raw pins.
	if got.SnappedWaypoints[0].SnappedLat == nil || got.SnappedWaypoints[2].SnappedLat == nil {
		t.Fatalf("snapped waypoints missing endpoints: %+v", got.SnappedWaypoints)
	}
	firstSnap := model.LatLng{
		Lat: *got.SnappedWaypoints[0].SnappedLat,
		Lng: *got.SnappedWaypoints[0].SnappedLng,
	}
	lastSnap := model.LatLng{
		Lat: *got.SnappedWaypoints[2].SnappedLat,
		Lng: *got.SnappedWaypoints[2].SnappedLng,
	}
	if got.Polyline[0] != firstSnap || got.Polyline[len(got.Polyline)-1] != lastSnap {
		t.Errorf("polyline endpoints = %+v..%+v, want snapped %+v..%+v",
			got.Polyline[0], got.Polyline[len(got.Polyline)-1], firstSnap, lastSnap)
	}
	if got.Polyline[0] == pickup || got.Polyline[len(got.Polyline)-1] == dropoff {
		t.Error("polyline starts/ends at a raw pin instead of the snapped road projection")
	}

	// The shared stop snap appears between the endpoints and appears once:
	// consecutive legs join on the same road point without a duplicate.
	stopSnap := model.LatLng{
		Lat: *got.SnappedWaypoints[1].SnappedLat,
		Lng: *got.SnappedWaypoints[1].SnappedLng,
	}
	stopCount := 0
	for i, p := range got.Polyline {
		if p == stopSnap {
			stopCount++
		}
		if i > 0 && p == got.Polyline[i-1] {
			t.Errorf("polyline has consecutive duplicate at %d: %+v", i, got.Polyline)
		}
	}
	if stopCount != 1 {
		t.Errorf("shared stop snap %+v appears %d times in polyline %+v, want once", stopSnap, stopCount, got.Polyline)
	}

	// Stored intermediate curve vertices from BOTH legs are present.
	for _, want := range []model.LatLng{
		{Lat: 9.932, Lng: -84.075},
		{Lat: 9.928, Lng: -84.065},
	} {
		found := false
		for _, p := range got.Polyline {
			if p == want {
				found = true
				break
			}
		}
		if !found {
			t.Errorf("polyline %+v missing stored curved vertex %+v", got.Polyline, want)
		}
	}
	// The polyline is a real road path, not the raw straight line.
	if len(got.Polyline) == 2 {
		t.Errorf("polyline collapsed to a straight two-point line: %+v", got.Polyline)
	}
	if math.Abs(float64(got.DistanceMeters)-routing.HaversineMeters(pickup.Lat, pickup.Lng, dropoff.Lat, dropoff.Lng)) < 1 {
		t.Error("curved road distance equals the raw straight-line distance")
	}
}
