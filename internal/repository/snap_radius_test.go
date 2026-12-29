package repository

import (
	"math"
	"testing"

	"ride-hailing-api/internal/config"
	"ride-hailing-api/internal/routing"
)

// WithinSnapRadius is the whole "is this pin covered" rule, and it is the branch
// api_plans [routing]_estimate_fallback_default (bug #2) turned on in the
// DEFAULT configuration. There is no always-snap opt-in: non-positive or
// non-finite radii fail closed and never cover a pin.
func TestWithinSnapRadius(t *testing.T) {
	cases := []struct {
		name      string
		distanceM float64
		radiusM   float64
		want      bool
	}{
		{name: "inside_radius", distanceM: 12.5, radiusM: 50000, want: true},
		{name: "exactly_on_the_radius", distanceM: 50000, radiusM: 50000, want: true},
		{name: "just_beyond_the_radius", distanceM: 50000.1, radiusM: 50000, want: false},
		{name: "far_beyond_the_radius", distanceM: 60000, radiusM: 50000, want: false},
		{name: "radius_zero_fails_closed", distanceM: 0, radiusM: 0, want: false},
		{name: "negative_radius_fails_closed", distanceM: 0, radiusM: -1, want: false},
		{name: "nan_radius_fails_closed", distanceM: 0, radiusM: math.NaN(), want: false},
		{name: "inf_radius_fails_closed", distanceM: 0, radiusM: math.Inf(1), want: false},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := WithinSnapRadius(tc.distanceM, tc.radiusM); got != tc.want {
				t.Errorf("WithinSnapRadius(distance=%v, radius=%v) = %v, want %v",
					tc.distanceM, tc.radiusM, got, tc.want)
			}
		})
	}
}

// The shipped default must actually make the estimate path reachable: a pin
// 60 km from the nearest road is covered under an unbounded radius and NOT
// covered under the shipped positive default, which is the whole bug (#2).
// Reading the real config default (rather than restating 50000 here) keeps the
// two from drifting apart.
func TestShippedSnapRadiusDefaultMakesTheEstimateReachable(t *testing.T) {
	t.Setenv("ROUTING_SNAP_RADIUS_M", "")
	radius := config.Load().RoutingSnapRadiusM

	if radius <= 0 {
		t.Fatalf("shipped default ROUTING_SNAP_RADIUS_M = %v; the coverage gate must be positive", radius)
	}

	// A real urban pickup is meters from a road and must be unaffected by the
	// default — the gate is only meant to catch genuinely remote pins.
	const urbanPickupM = 350
	if !WithinSnapRadius(urbanPickupM, radius) {
		t.Errorf("a %v m urban pickup must stay covered under the %v m default", urbanPickupM, radius)
	}

	// A pin in unserved country must be uncovered, so the endpoint answers
	// is_estimate instead of snapping to a road ~60 km away.
	const remotePinM = 60000
	if WithinSnapRadius(remotePinM, radius) {
		t.Errorf("a %v m remote pin must be uncovered under the %v m default, so the endpoint "+
			"answers is_estimate instead of snapping", remotePinM, radius)
	}
	// A non-positive radius is rejected at boot and fails closed here.
	if WithinSnapRadius(remotePinM, 0) {
		t.Error("radius 0 must fail closed; non-positive radii never cover a pin")
	}
}

// ---- the radius has to REACH the native engine, not just the config ---------
//
// NewNavigationRepoWithDatasources is the only production constructor for the
// native engine (internal/router → NewRoutingRepositoryWithPools), and the
// native engine is the permanent default. A constructor that accepts
// snapRadiusM and drops it would silently disable the coverage gate; the
// service suite cannot see it because every radius test there runs against a
// fake that re-implements the predicate.

func TestNativeCtorCarriesSnapRadius(t *testing.T) {
	cases := []struct {
		name    string
		radiusM float64
	}{
		{name: "shipped_default", radiusM: config.DefaultRoutingSnapRadiusM},
		{name: "operator_chosen", radiusM: 1234.5},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			repo := NewNavigationRepoWithDatasources(nil, nil, tc.radiusM, 0)
			if repo.snapRadiusM != tc.radiusM {
				t.Errorf("NewNavigationRepoWithDatasources(.., %v, 0).snapRadiusM = %v, want %v "+
					"(a dropped argument disables the coverage gate, so is_estimate "+
					"stays unreachable in the DEFAULT engine)", tc.radiusM, repo.snapRadiusM, tc.radiusM)
			}
		})
	}
}

// The constructor is only half the wiring: the engine factory is what
// internal/router actually calls, so the config value has to survive THAT too.
// With FEATURE_PGROUTING_ENABLED unset (the shipped default) the factory wraps
// the native repo — the permanent default and fallback — carrying the shipped
// radius.
func TestEngineFactoryCarriesConfiguredSnapRadiusToTheNativeRepo(t *testing.T) {
	t.Setenv("FEATURE_PGROUTING_ENABLED", "")
	t.Setenv("ROUTING_SNAP_RADIUS_M", "")
	cfg := config.Load()

	navRepo := NewRoutingRepositoryWithPools(nil, nil, cfg)
	composite, ok := navRepo.(*CompositeNavigationRepo)
	if !ok {
		t.Fatalf("engine = %T, want the composite feature-gated router", navRepo)
	}
	native, ok := composite.native.(*NativeNavigationRepo)
	if !ok {
		t.Fatalf("composite native engine = %T, want *NativeNavigationRepo", composite.native)
	}
	if native.snapRadiusM != cfg.RoutingSnapRadiusM {
		t.Errorf("factory-built native repo snapRadiusM = %v, want the configured %v",
			native.snapRadiusM, cfg.RoutingSnapRadiusM)
	}
}

// Non-positive ROUTING_SNAP_RADIUS_M fails closed at config validation instead
// of reaching the engine as a coverage-disabling radius.
func TestEngineFactoryRejectsNonPositiveConfiguredSnapRadius(t *testing.T) {
	t.Setenv("ROUTING_SNAP_RADIUS_M", "0")
	cfg := config.Load()
	if cfg.RoutingSnapRadiusError == nil {
		t.Fatal("ROUTING_SNAP_RADIUS_M=0 must set RoutingSnapRadiusError")
	}
	if err := cfg.Validate(); err == nil {
		t.Fatal("Validate() must reject ROUTING_SNAP_RADIUS_M=0")
	}
}

// A covered pin must still get a full road-following answer: the radius gate
// lives in the resolver's Snap, it does not reshape the success path.
func TestNativeRouteSuccessPathIsUnchanged(t *testing.T) {
	g := nativeTestGraph()
	from := [2]float64{9.92730, -84.08000} // ~300 m from the graph
	to := [2]float64{9.94270, -84.08000}   // ~300 m from the far end

	results, err := routeResults(g, routing.CostWeights{}, from[0], from[1], to[0], to[1])
	if err != nil {
		t.Fatalf("covered pins must route, got %v", err)
	}
	if len(results) == 0 {
		t.Fatal("covered pins must return path nodes")
	}
	last := results[len(results)-1]
	if last.AggCost != 1112 {
		t.Errorf("AggCost = %v, want 1112 (the edge cost in meters)", last.AggCost)
	}
	if last.NodeSeq != len(results)-1 {
		t.Errorf("NodeSeq = %d on the last node, want %d", last.NodeSeq, len(results)-1)
	}
}

// nativeTestGraph is a two-vertex graph shaped like the loaded road network:
// vertices ~1.1 km apart joined by one ~1.1 km edge.
func nativeTestGraph() *routing.Graph {
	return routing.NewGraph(
		[]routing.Node{
			{ID: 1, Lat: 9.9300, Lng: -84.0800},
			{ID: 2, Lat: 9.9400, Lng: -84.0800},
		},
		[]routing.Edge{{Source: 1, Target: 2, Cost: 1112}},
	)
}

// snapDistanceM is what the engine's NearestNode would resolve a pin to, in
// meters — the value WithinSnapRadius is compared against.
func snapDistanceM(g *routing.Graph, lat, lng float64) float64 {
	n, ok := g.NearestNode(lat, lng)
	if !ok {
		return math.Inf(1)
	}
	return routing.HaversineMeters(lat, lng, n.Lat, n.Lng)
}
