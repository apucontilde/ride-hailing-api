package service

import (
	"errors"
	"testing"

	"ride-hailing-api/internal/model"
	"ride-hailing-api/internal/repository"
	"ride-hailing-api/internal/routing"
)

// legacyOnlyRepo implements the old NavigationRepository seam but NONE of the
// required edge-snap capabilities. The route service must fail closed (error,
// HTTP 500) — never fall back to vertex/raw routing.
type legacyOnlyRepo struct{}

func (legacyOnlyRepo) RegisteredRegions() ([]model.RegionRef, error) {
	return registry(), nil
}
func (legacyOnlyRepo) Snap(lat, lng float64, _, _ string) (model.SnapResult, bool) {
	return fakeSnap(lat, lng, 1), true
}
func (legacyOnlyRepo) RouteInRegion(_, _ string, _, _, _, _ float64) ([]repository.RouteResult, error) {
	return []repository.RouteResult{{Lat: 1, Lng: 2, AggCost: 10}}, nil
}

type snapOnlyRepo struct{ legacyOnlyRepo }

func (snapOnlyRepo) SnapEdgeWithError(lat, lng float64, _, _ string) (model.SnapResult, bool, error) {
	return fakeSnap(lat, lng, 1), true, nil
}

type routeOnlyRepo struct{ legacyOnlyRepo }

func (routeOnlyRepo) RouteInRegionEdges(_, _ string, _, _ routing.EdgeSnapResult) ([]repository.RouteResult, error) {
	return []repository.RouteResult{{Lat: 1, Lng: 2, AggCost: 10}}, nil
}

func TestGetRouteFailsClosedWithoutRequiredEdgeSnapCapabilities(t *testing.T) {
	cases := []struct {
		name string
		repo repository.NavigationRepository
	}{
		{"no_edge_snap_at_all", legacyOnlyRepo{}},
		{"snap_without_edge_route", snapOnlyRepo{}},
		{"edge_route_without_snap", routeOnlyRepo{}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			svc := NewNavigationService(tc.repo)
			got, err := svc.GetRoute(sjPin[0], sjPin[1], sjDropPin[0], sjDropPin[1])
			if err == nil {
				t.Fatalf("GetRoute must fail closed without required capability, got %+v", got)
			}
			if got != nil {
				t.Errorf("failed route returned RouteInfo %+v", got)
			}
			if errors.Is(err, repository.ErrPinUncovered) || errors.Is(err, repository.ErrDatasourceUnavailable) {
				t.Errorf("missing capability must not read as a data-gap estimate: %v", err)
			}
			// Multi-waypoint path fails closed the same way.
			_, err = svc.GetItineraryRoute([]model.LatLng{
				{Lat: sjPin[0], Lng: sjPin[1]},
				{Lat: 9.935, Lng: -84.077},
				{Lat: sjDropPin[0], Lng: sjDropPin[1]},
			})
			if err == nil {
				t.Fatal("GetItineraryRoute must fail closed without required capability")
			}
		})
	}
}

func TestGetItineraryRouteSnapsEachWaypointOnceAndReusesLegEndpoints(t *testing.T) {
	repo := newRouterRepo(registry(), cover(sjPin, "cr-sj"))
	stop := [2]float64{9.935, -84.077}
	repo.covered[pinKey(sjDropPin)] = map[string]bool{"cr-sj": true}
	repo.covered[pinKey(stop)] = map[string]bool{"cr-sj": true}
	repo.vertexIDs = map[pinKey]int64{
		pinKey(sjPin):     11,
		pinKey(stop):      22,
		pinKey(sjDropPin): 33,
	}
	repo.routes = map[string][]repository.RouteResult{
		"cr-sj": {
			{NodeSeq: 0, Lat: 9.931, Lng: -84.079},
			{NodeSeq: 1, Lat: 9.935, Lng: -84.077, AggCost: 600},
		},
	}
	svc := NewNavigationService(repo)
	got, err := svc.GetItineraryRoute([]model.LatLng{
		{Lat: sjPin[0], Lng: sjPin[1]},
		{Lat: stop[0], Lng: stop[1]},
		{Lat: sjDropPin[0], Lng: sjDropPin[1]},
	})
	if err != nil {
		t.Fatalf("GetItineraryRoute: %v", err)
	}
	if got.IsEstimate {
		t.Fatalf("covered same-region itinerary must not be an estimate: %+v", got)
	}
	if len(repo.snapCalls) != 3 {
		t.Fatalf("snap calls = %d, want exactly one per waypoint (3)", len(repo.snapCalls))
	}
	if len(repo.edgeRouteIDs) != 2 {
		t.Fatalf("edge route calls = %d, want one per leg (2)", len(repo.edgeRouteIDs))
	}
	leg0, leg1 := repo.edgeRouteIDs[0], repo.edgeRouteIDs[1]
	if leg0.From.EdgeID != 11 || leg0.To.EdgeID != 22 || leg1.From.EdgeID != 22 || leg1.To.EdgeID != 33 {
		t.Fatalf("leg edge snaps = %+v then %+v, want 11->22 then 22->33", leg0, leg1)
	}
	if leg0.To != leg1.From {
		t.Errorf("shared stop snap differs across legs: %+v vs %+v (legs must join on the same snapped endpoint)", leg0.To, leg1.From)
	}
	if len(got.SnappedWaypoints) != 3 {
		t.Fatalf("snapped waypoints = %+v, want pickup+stop+dropoff", got.SnappedWaypoints)
	}
	for i, raw := range [][2]float64{sjPin, stop, sjDropPin} {
		wp := got.SnappedWaypoints[i]
		if wp.RawLat != raw[0] || wp.RawLng != raw[1] {
			t.Errorf("waypoint[%d] raw = (%v,%v), want (%v,%v)", i, wp.RawLat, wp.RawLng, raw[0], raw[1])
		}
		if wp.SnappedLat == nil || wp.SnappedLng == nil {
			t.Errorf("waypoint[%d] must carry a snapped coordinate on a road route: %+v", i, wp)
		}
	}
}

func TestEstimateCarriesRawWaypointsWithNilSnaps(t *testing.T) {
	repo := newRouterRepo(registry(), nil) // no coverage
	svc := NewNavigationService(repo)
	got, err := svc.GetItineraryRoute([]model.LatLng{
		{Lat: 5.0, Lng: -90.0},
		{Lat: 5.01, Lng: -90.01},
		{Lat: 5.02, Lng: -90.0},
	})
	if err != nil {
		t.Fatalf("estimate itinerary: %v", err)
	}
	if !got.IsEstimate {
		t.Fatal("uncovered itinerary must be is_estimate")
	}
	if len(got.SnappedWaypoints) != 3 {
		t.Fatalf("snapped_waypoints = %+v, want one per waypoint", got.SnappedWaypoints)
	}
	for i, wp := range got.SnappedWaypoints {
		if wp.SnappedLat != nil || wp.SnappedLng != nil {
			t.Errorf("estimate waypoint %d must have nil snapped coords (no fabricated snap): %+v", i, wp)
		}
	}
	if got.SnappedWaypoints[0].RawLat != 5.0 || got.SnappedWaypoints[0].RawLng != -90.0 {
		t.Errorf("estimate waypoint raw = %+v, want request pin", got.SnappedWaypoints[0])
	}
}

func TestGetRouteRoadNetworkMissingSnapFailureIsNotAnEstimate(t *testing.T) {
	repo := newRouterRepo(registry(), cover(sjPin, "cr-sj"))
	repo.covered[pinKey(sjDropPin)] = map[string]bool{"cr-sj": true}
	repo.snapErr = errors.New(`road network not imported for region "cr-sj": run scripts/import-road-network.sh --region cr-sj`)

	got, err := NewNavigationService(repo).GetRoute(sjPin[0], sjPin[1], sjDropPin[0], sjDropPin[1])
	if err == nil {
		t.Fatalf("missing road network must fail the route, got estimate/route %+v", got)
	}
	if got != nil {
		t.Errorf("failed route returned RouteInfo %+v", got)
	}
	if errors.Is(err, repository.ErrPinUncovered) || errors.Is(err, repository.ErrDatasourceUnavailable) {
		t.Errorf("missing road network must be an internal error, not a data-gap estimate: %v", err)
	}
}

func TestGetRouteInvalidEdgeSnapFailsClosed(t *testing.T) {
	repo := newRouterRepo(registry(), cover(sjPin, "cr-sj"))
	repo.covered[pinKey(sjDropPin)] = map[string]bool{"cr-sj": true}
	// Force an invalid edge snap from the fake via a custom map is not exposed;
	// use radiusRepoFake? Instead build a tiny repo whose SnapEdge returns an
	// invalid edge result with ok=true.
	svc := NewNavigationService(&invalidEdgeSnapRepo{})
	got, err := svc.GetRoute(sjPin[0], sjPin[1], sjDropPin[0], sjDropPin[1])
	if err == nil || got != nil {
		t.Fatalf("invalid edge snap must fail closed (500), got %+v / %v", got, err)
	}
}

type invalidEdgeSnapRepo struct{ legacyOnlyRepo }

func (invalidEdgeSnapRepo) SnapEdgeWithError(lat, lng float64, _, _ string) (model.SnapResult, bool, error) {
	return model.SnapResult{VertexID: 1, DistanceM: 0, Lat: lat, Lng: lng}, true, nil
}

func (invalidEdgeSnapRepo) RouteInRegionEdges(_, _ string, _, _ routing.EdgeSnapResult) ([]repository.RouteResult, error) {
	return []repository.RouteResult{{NodeSeq: 0, Lat: 1, Lng: 2}}, nil
}
