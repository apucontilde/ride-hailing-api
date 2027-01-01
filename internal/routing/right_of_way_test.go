package routing

import (
	"errors"
	"math"
	"math/rand"
	"testing"
)

// right-of-way profile used across these tests: the named default preference.
func defaultClassWeights() CostWeights {
	return CostWeights{}.WithClassFactors(DefaultRoadClassFactors)
}

func TestRightOfWayZeroValueEdgeIsBidirectionalAndIdentity(t *testing.T) {
	g := NewGraph(
		[]Node{{ID: 1, Lat: 0, Lng: 0}, {ID: 2, Lat: 0, Lng: 0.01}},
		[]Edge{{ID: 10, Source: 1, Target: 2, Cost: 1000}},
	)
	for _, tc := range []struct {
		from, to int64
	}{
		{1, 2},
		{2, 1},
	} {
		p, err := g.RouteWithWeightsIDs(tc.from, tc.to, defaultClassWeights())
		if err != nil {
			t.Fatalf("%d->%d: %v", tc.from, tc.to, err)
		}
		if p.Meters != 1000 || p.Cost != 1000 {
			t.Errorf("%d->%d: meters/cost = %v/%v, want 1000/1000 (zero-value Edge = bidirectional, no class penalty)",
				tc.from, tc.to, p.Meters, p.Cost)
		}
	}
}

func TestEdgeOneWayForwardAndReverseOnly(t *testing.T) {
	cases := []struct {
		name      string
		oneway    int8
		forwardOK bool
		reverseOK bool
	}{
		{name: "forward_only", oneway: 1, forwardOK: true, reverseOK: false},
		{name: "reverse_only", oneway: -1, forwardOK: false, reverseOK: true},
		{name: "bidirectional", oneway: 0, forwardOK: true, reverseOK: true},
		{name: "unknown_value_is_bidirectional", oneway: 2, forwardOK: true, reverseOK: true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			g := NewGraph(
				[]Node{{ID: 1, Lat: 0, Lng: 0}, {ID: 2, Lat: 0, Lng: 0.01}},
				[]Edge{{ID: 1, Source: 1, Target: 2, Cost: 1000, Oneway: tc.oneway}},
			)

			fwd, err := g.RouteWithWeightsIDs(1, 2, CostWeights{})
			if tc.forwardOK {
				if err != nil {
					t.Fatalf("forward route: %v", err)
				}
				if len(fwd.Nodes) != 2 || fwd.Nodes[0] != 1 || fwd.Nodes[1] != 2 || fwd.Meters != 1000 {
					t.Errorf("forward path = %+v, want [1 2] 1000 m", fwd)
				}
			} else if !errors.Is(err, ErrNoRoute) {
				t.Fatalf("forward route err = %v, want ErrNoRoute", err)
			}

			rev, err := g.RouteWithWeightsIDs(2, 1, CostWeights{})
			if tc.reverseOK {
				if err != nil {
					t.Fatalf("reverse route: %v", err)
				}
				if len(rev.Nodes) != 2 || rev.Nodes[0] != 2 || rev.Nodes[1] != 1 || rev.Meters != 1000 {
					t.Errorf("reverse path = %+v, want [2 1] 1000 m", rev)
				}
			} else if !errors.Is(err, ErrNoRoute) {
				t.Fatalf("reverse route err = %v, want ErrNoRoute", err)
			}
		})
	}
}

func TestRoundaboutOneWayLoopUsesOnlyLegalDirection(t *testing.T) {
	nodes := []Node{
		{ID: 1, Lat: 0.0000, Lng: 0.0000},
		{ID: 2, Lat: 0.0000, Lng: 0.0050},
		{ID: 3, Lat: 0.0050, Lng: 0.0050},
		{ID: 4, Lat: 0.0050, Lng: 0.0000},
	}
	edges := []Edge{
		{ID: 1, Source: 1, Target: 2, Cost: 600, Oneway: 1},
		{ID: 2, Source: 2, Target: 3, Cost: 600, Oneway: 1},
		{ID: 3, Source: 3, Target: 4, Cost: 600, Oneway: 1},
		{ID: 4, Source: 4, Target: 1, Cost: 600, Oneway: 1},
	}
	g := NewGraph(nodes, edges)

	clockwise, err := g.RouteWithWeightsIDs(1, 3, CostWeights{})
	if err != nil {
		t.Fatalf("1->3: %v", err)
	}
	if len(clockwise.Nodes) != 3 || clockwise.Nodes[0] != 1 || clockwise.Nodes[1] != 2 || clockwise.Nodes[2] != 3 {
		t.Errorf("1->3 nodes = %v, want [1 2 3] (legal loop direction)", clockwise.Nodes)
	}
	if clockwise.Meters != 1200 {
		t.Errorf("1->3 meters = %v, want 1200", clockwise.Meters)
	}

	other, err := g.RouteWithWeightsIDs(3, 1, CostWeights{})
	if err != nil {
		t.Fatalf("3->1: %v", err)
	}
	if len(other.Nodes) != 3 || other.Nodes[0] != 3 || other.Nodes[1] != 4 || other.Nodes[2] != 1 {
		t.Errorf("3->1 nodes = %v, want [3 4 1]", other.Nodes)
	}
}

func TestDirectedComponentSelectsLegalDetourAndTracksTrueMeters(t *testing.T) {
	// Direct 2->1 edge is source->target-only (stored Source=2, Target=1,
	// Oneway=1): it may be used 2->1 only. 1->2 must take the 3-hop legal
	// detour (180 m) instead of the forbidden 100 m direct edge.
	nodes := []Node{
		{ID: 1, Lat: 0, Lng: 0},
		{ID: 2, Lat: 0, Lng: 0.00009},
		{ID: 3, Lat: 0.00003, Lng: 0.00003},
		{ID: 4, Lat: 0.00006, Lng: 0.00006},
	}
	edges := []Edge{
		{ID: 1, Source: 2, Target: 1, Cost: 100, Oneway: 1},
		{ID: 2, Source: 1, Target: 3, Cost: 60},
		{ID: 3, Source: 3, Target: 4, Cost: 60},
		{ID: 4, Source: 4, Target: 2, Cost: 60},
	}
	g := NewGraph(nodes, edges)

	detour, err := g.RouteWithWeightsIDs(1, 2, CostWeights{})
	if err != nil {
		t.Fatalf("1->2: %v", err)
	}
	if detour.Meters != 180 || detour.Cost != 180 {
		t.Errorf("1->2 meters/cost = %v/%v, want detour 180/180", detour.Meters, detour.Cost)
	}
	if len(detour.Nodes) != 4 || detour.Nodes[0] != 1 || detour.Nodes[1] != 3 || detour.Nodes[2] != 4 || detour.Nodes[3] != 2 {
		t.Errorf("1->2 nodes = %v, want [1 3 4 2]", detour.Nodes)
	}

	direct, err := g.RouteWithWeightsIDs(2, 1, CostWeights{})
	if err != nil {
		t.Fatalf("2->1: %v", err)
	}
	if len(direct.Nodes) != 2 || direct.Nodes[0] != 2 || direct.Nodes[1] != 1 || direct.Meters != 100 {
		t.Errorf("2->1 path = %+v, want direct [2 1] 100 m", direct)
	}
}

func TestRoadClassPreferenceDefaultLengthVsPenaltyProfile(t *testing.T) {
	// Parallel corridor: residential 1200 m (length-optimal) vs arterial 1500 m.
	g := NewGraph(
		[]Node{{ID: 1, Lat: 0, Lng: 0}, {ID: 2, Lat: 0, Lng: 0.01}},
		[]Edge{
			{ID: 1, Source: 1, Target: 2, Cost: 1200, Class: RoadClassResidential},
			{ID: 2, Source: 1, Target: 2, Cost: 1500, Class: RoadClassPrimary},
		},
	)

	flat, err := g.RouteWithWeightsIDs(1, 2, CostWeights{})
	if err != nil {
		t.Fatalf("flat route: %v", err)
	}
	if flat.Meters != 1200 || flat.Cost != 1200 {
		t.Errorf("flat meters/cost = %v/%v, want length-optimal 1200/1200", flat.Meters, flat.Cost)
	}

	preferred, err := g.RouteWithWeightsIDs(1, 2, defaultClassWeights())
	if err != nil {
		t.Fatalf("class route: %v", err)
	}
	if preferred.Meters != 1500 {
		t.Errorf("preferred Meters = %v, want true 1500 m (meters are never weighted)", preferred.Meters)
	}
	if preferred.Cost != 1500 {
		t.Errorf("preferred Cost = %v, want 1500 (arterial factor 1.0)", preferred.Cost)
	}
	if want := 1500.0 / 11.0; math.Abs(preferred.DurationS-want) > 1e-9 {
		t.Errorf("preferred DurationS = %v, want flat %v", preferred.DurationS, want)
	}
	if len(preferred.Nodes) != 2 || preferred.Nodes[0] != 1 || preferred.Nodes[1] != 2 {
		t.Errorf("preferred nodes = %v, want [1 2]", preferred.Nodes)
	}

	// A stronger custom residential penalty keeps the same choice and proves
	// Path.Cost is the weighted search cost while Meters stays the true length.
	strong := CostWeights{}.WithClassFactors([NumRoadClasses]float64{1, 1, 1, 1, 1, 2.0, 2.0, 3.0})
	p, err := g.RouteWithWeightsIDs(1, 2, strong)
	if err != nil {
		t.Fatalf("strong class route: %v", err)
	}
	if p.Meters != 1500 || p.Cost != 1500 {
		t.Errorf("strong meters/cost = %v/%v, want 1500/1500", p.Meters, p.Cost)
	}
}

func TestRoadClassPenaltyRaisesCostNotMetersDurationOrGrade(t *testing.T) {
	nodes := []Node{
		{ID: 1, Lat: 0, Lng: 0, EleM: 0},
		{ID: 2, Lat: 0, Lng: 0.01, EleM: 10},
	}
	g := NewGraph(nodes, []Edge{{ID: 1, Source: 1, Target: 2, Cost: 1000, Class: RoadClassResidential}})
	elev := CostWeights{AscentW: 12, DescentW: 0.3, MaxGrade: 0.15, DeadbandM: 0}

	base, err := g.RouteWithWeightsIDs(1, 2, elev)
	if err != nil {
		t.Fatalf("base: %v", err)
	}
	withClass, err := g.RouteWithWeightsIDs(1, 2, elev.WithClassFactors(DefaultRoadClassFactors))
	if err != nil {
		t.Fatalf("class: %v", err)
	}
	const factor = 1.4 // DefaultRoadClassFactors[RoadClassResidential]
	if !approx(withClass.Meters, base.Meters, 1e-9) || withClass.Meters != 1000 {
		t.Errorf("meters = %v, want unchanged 1000", withClass.Meters)
	}
	if !approx(withClass.DurationS, base.DurationS, 1e-12) {
		t.Errorf("duration = %v, want unchanged %v (class factor must not change grade/duration)", withClass.DurationS, base.DurationS)
	}
	if !approx(withClass.Cost, base.Cost*factor, 1e-9) {
		t.Errorf("cost = %v, want base %v * %v = %v", withClass.Cost, base.Cost, factor, base.Cost*factor)
	}
	if withClass.Cost < withClass.Meters {
		t.Errorf("weighted cost %v < length %v", withClass.Cost, withClass.Meters)
	}
}

func TestClassZeroIsAlwaysIdentityEvenWithFactors(t *testing.T) {
	w := CostWeights{}.WithClassFactors([NumRoadClasses]float64{1, 5, 5, 5, 5, 5, 5, 5})
	if got := weightedEdgeCostForClass(100, 0, RoadClassDefault, w); got != 100 {
		t.Errorf("class 0 cost = %v, want identity 100", got)
	}
	if got := weightedEdgeCostForClass(100, 0, RoadClassResidential, w); got != 500 {
		t.Errorf("class 5 cost = %v, want 500", got)
	}
	// Out-of-range buckets are also identity (no panic).
	if got := weightedEdgeCostForClass(100, 0, 99, w); got != 100 {
		t.Errorf("class 99 cost = %v, want identity 100", got)
	}
}

func TestClassFactorsAlwaysPenaltyAndWeightedCostNotBelowLength(t *testing.T) {
	for i, f := range DefaultRoadClassFactors {
		if math.IsNaN(f) || math.IsInf(f, 0) || f < 1 {
			t.Errorf("DefaultRoadClassFactors[%d] = %v, want finite >= 1", i, f)
		}
	}
	profiles := map[string]CostWeights{
		"zero":    {},
		"default": defaultClassWeights(),
		"custom":  CostWeights{}.WithClassFactors([NumRoadClasses]float64{1, 1.0, 1.2, 1.5, 1.8, 2.2, 2.6, 3.0}),
	}
	var edges []Edge
	for class := uint8(0); class < NumRoadClasses; class++ {
		edges = append(edges, Edge{
			ID:     int64(class + 1),
			Source: 1,
			Target: 2,
			Cost:   1000,
			Class:  class,
		})
	}
	g := NewGraph([]Node{{ID: 1, Lat: 0, Lng: 0}, {ID: 2, Lat: 0, Lng: 0.01}}, edges)
	if len(g.edges) != int(NumRoadClasses) {
		t.Fatalf("graph retained %d edges, want %d", len(g.edges), NumRoadClasses)
	}
	for name, w := range profiles {
		if err := w.Validate(); err != nil {
			t.Fatalf("%s profile invalid: %v", name, err)
		}
		for _, e := range g.edges {
			got := weightedEdgeCostForClass(e.cost, 0, e.class, w)
			if got < e.cost-1e-9 {
				t.Errorf("%s profile class %d: weighted cost %v < length %v", name, e.class, got, e.cost)
			}
			base := weightedEdgeCost(e.cost, 0, w)
			if got < base-1e-9 {
				t.Errorf("%s profile class %d: class cost %v < base elevation cost %v", name, e.class, got, base)
			}
		}
	}
}

func TestCostWeightsValidateClassFactorsAndInvalidFallsBackFlat(t *testing.T) {
	bad := []CostWeights{
		{ClassFactors: [NumRoadClasses]float64{1, 1, 1, 1, 1, 0.5, 1, 1}},
		{ClassFactors: [NumRoadClasses]float64{1, 1, 1, 1, 1, -1, 1, 1}},
		{ClassFactors: [NumRoadClasses]float64{1, 1, 1, 1, 1, math.NaN(), 1, 1}},
		{ClassFactors: [NumRoadClasses]float64{1, 1, 1, 1, 1, math.Inf(1), 1, 1}},
		{ClassFactors: [NumRoadClasses]float64{2, 1, 1, 1, 1, 1, 1, 1}},
	}
	for i, w := range bad {
		if err := w.Validate(); err == nil {
			t.Errorf("bad profile %d validated; want rejection", i)
		}
	}
	if err := defaultClassWeights().Validate(); err != nil {
		t.Errorf("default profile invalid: %v", err)
	}
	if err := (CostWeights{}).Validate(); err != nil {
		t.Errorf("zero profile invalid: %v", err)
	}

	// Invalid weights fall back to the zero profile (flat, identity), not a crash.
	g := NewGraph(
		[]Node{{ID: 1, Lat: 0, Lng: 0}, {ID: 2, Lat: 0, Lng: 0.01}},
		[]Edge{
			{ID: 1, Source: 1, Target: 2, Cost: 1200, Class: RoadClassResidential},
			{ID: 2, Source: 1, Target: 2, Cost: 1500, Class: RoadClassPrimary},
		},
	)
	p, err := g.RouteWithWeightsIDs(1, 2, bad[0])
	if err != nil {
		t.Fatalf("invalid class weights: %v", err)
	}
	if p.Meters != 1200 || p.Cost != 1200 {
		t.Errorf("invalid class profile meters/cost = %v/%v, want flat fallback 1200/1200", p.Meters, p.Cost)
	}
}

// directedClassGraph builds a seeded randomized directed lattice with road
// classes and elevations; costs are >= straight-line haversine so the
// heuristic lower-bound property is meaningful.
func directedClassGraph(n int, seed int64) *Graph {
	step := 0.002
	rng := rand.New(rand.NewSource(seed))
	var nodes []Node
	idAt := make([][]int64, n)
	var next int64 = 1
	for i := 0; i < n; i++ {
		idAt[i] = make([]int64, n)
		for j := 0; j < n; j++ {
			id := next
			next++
			idAt[i][j] = id
			nodes = append(nodes, Node{
				ID:   id,
				Lat:  float64(i) * step,
				Lng:  float64(j) * step,
				EleM: rng.Float64()*100 - 50,
			})
		}
	}
	onewayChoices := []int8{-1, 0, 1}
	var edges []Edge
	add := func(u, v int64) {
		nu, nv := nodes[u-1], nodes[v-1]
		dist := HaversineMeters(nu.Lat, nu.Lng, nv.Lat, nv.Lng)
		edges = append(edges, Edge{
			ID:     int64(len(edges) + 1),
			Source: u,
			Target: v,
			Cost:   dist * (1 + rng.Float64()*0.5),
			Oneway: onewayChoices[rng.Intn(len(onewayChoices))],
			Class:  uint8(rng.Intn(int(NumRoadClasses))),
		})
	}
	for i := 0; i < n; i++ {
		for j := 0; j < n; j++ {
			if j+1 < n {
				add(idAt[i][j], idAt[i][j+1])
			}
			if i+1 < n {
				add(idAt[i][j], idAt[i+1][j])
			}
		}
	}
	return NewGraph(nodes, edges)
}

func TestDirectedWeightedAStarMatchesBruteForceAndHeuristicAdmissible(t *testing.T) {
	w := CostWeights{
		AscentW:      1.5,
		DescentW:     0.3,
		MaxGrade:     0.15,
		DeadbandM:    3,
		ClassFactors: DefaultRoadClassFactors,
	}
	if err := w.Validate(); err != nil {
		t.Fatalf("weights invalid: %v", err)
	}
	scale := w.heuristicScale()
	for seed := int64(0); seed < 8; seed++ {
		g := directedClassGraph(5, seed)
		nodes := g.list
		reachablePairs := 0
		for aIdx := 0; aIdx < len(nodes); aIdx += 2 {
			for bIdx := 0; bIdx < len(nodes); bIdx += 3 {
				a, b := nodes[aIdx], nodes[bIdx]
				if a.ID == b.ID {
					continue
				}
				p, err := g.RouteWithWeightsIDs(a.ID, b.ID, w)
				wantCost, wantMeters, reachable := bruteForceWeighted(g, a.ID, b.ID, w)
				if err != nil {
					if reachable {
						t.Fatalf("seed %d %d->%d: A* errored %v but brute-force reached %v",
							seed, a.ID, b.ID, err, wantCost)
					}
					continue
				}
				if !reachable {
					t.Fatalf("seed %d %d->%d: A* found %+v but brute-force unreachable", seed, a.ID, b.ID, p)
				}
				reachablePairs++
				if math.Abs(p.Cost-wantCost) > 1e-5 {
					t.Fatalf("seed %d %d->%d: cost %v, want brute-force %v", seed, a.ID, b.ID, p.Cost, wantCost)
				}
				if math.Abs(p.Meters-wantMeters) > 1e-5 {
					t.Fatalf("seed %d %d->%d: meters %v, want brute-force %v", seed, a.ID, b.ID, p.Meters, wantMeters)
				}
				h := scale * HaversineMeters(a.Lat, a.Lng, b.Lat, b.Lng)
				if h > wantCost+1e-9 {
					t.Fatalf("seed %d %d->%d: heuristic %v exceeds optimal cost %v", seed, a.ID, b.ID, h, wantCost)
				}
			}
		}
		if reachablePairs == 0 {
			t.Fatalf("seed %d: fixture produced no reachable directed pair", seed)
		}
	}
}

func TestOneWayEdgeRemainsSnapAndRoutableTarget(t *testing.T) {
	nodes := []Node{{ID: 1, Lat: 0, Lng: 0}, {ID: 2, Lat: 0, Lng: 0.01}}
	edges := []Edge{{ID: 42, Source: 1, Target: 2, Cost: 1000, Oneway: 1}}
	routable := RoutableNodeIDs(nodes, edges)
	if !routable[1] || !routable[2] {
		t.Errorf("RoutableNodeIDs = %v, want both endpoints of a one-way edge routable (snap targets)", routable)
	}
	g := NewGraph(nodes, edges)
	snap, ok := g.NearestEdge(0, 0.005)
	if !ok || !snap.Valid || snap.EdgeID != 42 {
		t.Fatalf("NearestEdge on one-way edge = %+v ok=%v, want edge 42", snap, ok)
	}
	if len(g.edges) != 1 {
		t.Fatalf("graph dropped one-way edge from snap/coverage set: %d edges", len(g.edges))
	}
}

func singleEdgeForOneway(oneway int8) *Graph {
	return NewGraph(
		[]Node{{ID: 1, Lat: 0, Lng: 0}, {ID: 2, Lat: 0, Lng: 0.01}},
		[]Edge{{ID: 10, Source: 1, Target: 2, Cost: 1000, Oneway: oneway}},
	)
}

func TestRouteEdgeSnappedSameEdgeDirectional(t *testing.T) {
	t.Run("forward_only", func(t *testing.T) {
		g := singleEdgeForOneway(1)
		from, _ := g.NearestEdge(0, 0.002) // t=0.2
		to, _ := g.NearestEdge(0, 0.008)   // t=0.8
		fwd, err := g.RouteEdgeSnapped(from, to, CostWeights{})
		if err != nil {
			t.Fatalf("allowed forward direct: %v", err)
		}
		if !approx(fwd.Meters, 600, 1e-6) || !approx(fwd.Cost, 600, 1e-6) {
			t.Errorf("forward meters/cost = %v/%v, want 600/600", fwd.Meters, fwd.Cost)
		}
		if _, rerr := g.RouteEdgeSnapped(to, from, CostWeights{}); !errors.Is(rerr, ErrNoRoute) {
			t.Fatalf("forbidden reverse direct err = %v, want ErrNoRoute", rerr)
		}
		// A zero-length same-point trip never traverses the edge.
		zero, err := g.RouteEdgeSnapped(from, from, CostWeights{})
		if err != nil || zero.Meters != 0 {
			t.Fatalf("zero-length same point = %+v err=%v, want allowed zero", zero, err)
		}
	})

	t.Run("reverse_only", func(t *testing.T) {
		g := singleEdgeForOneway(-1)
		from, _ := g.NearestEdge(0, 0.002) // t=0.2
		to, _ := g.NearestEdge(0, 0.008)   // t=0.8
		rev, err := g.RouteEdgeSnapped(to, from, CostWeights{})
		if err != nil {
			t.Fatalf("allowed reverse direct: %v", err)
		}
		if !approx(rev.Meters, 600, 1e-6) {
			t.Errorf("reverse meters = %v, want 600", rev.Meters)
		}
		if _, rerr := g.RouteEdgeSnapped(from, to, CostWeights{}); !errors.Is(rerr, ErrNoRoute) {
			t.Fatalf("forbidden forward direct err = %v, want ErrNoRoute", rerr)
		}
	})
}

func TestRouteEdgeSnappedDirectionalRootsAndGoals(t *testing.T) {
	// 1 --id10 (forward-only)--> 2 --id20 (bidirectional)--> 3.
	g := NewGraph(
		[]Node{
			{ID: 1, Lat: 0, Lng: 0},
			{ID: 2, Lat: 0, Lng: 0.01},
			{ID: 3, Lat: 0, Lng: 0.02},
		},
		[]Edge{
			{ID: 10, Source: 1, Target: 2, Cost: 1000, Oneway: 1},
			{ID: 20, Source: 2, Target: 3, Cost: 1000},
		},
	)
	mid10, _ := g.NearestEdge(0, 0.005) // t=0.5 on forward-only edge 10
	mid20, _ := g.NearestEdge(0, 0.015) // t=0.5 on bidirectional edge 20

	p, err := g.RouteEdgeSnapped(mid10, mid20, CostWeights{})
	if err != nil {
		t.Fatalf("mid10 -> mid20: %v", err)
	}
	if !approx(p.Meters, 1000, 1e-6) {
		t.Errorf("mid10 -> mid20 meters = %v, want 500+500=1000", p.Meters)
	}
	if len(p.Nodes) != 1 || p.Nodes[0] != 2 {
		t.Errorf("mid10 -> mid20 nodes = %v, want [2]", p.Nodes)
	}

	// Mid forward-only edge 10 only seeds the target endpoint (node 2): from
	// node 2 there is no legal way back to source node 1, so approaching mid10
	// from its source side is impossible.
	if _, err := g.RouteEdgeSnapped(mid20, mid10, CostWeights{}); !errors.Is(err, ErrNoRoute) {
		t.Fatalf("mid20 -> mid10 err = %v, want ErrNoRoute (target root must not be seeded backwards)", err)
	}
}

func TestRouteEdgeSnappedSameEdgeForbiddenDirectTakesLegalLoopDetour(t *testing.T) {
	// Square loop with edge 1->2 forward-only: from t=0.8 to t=0.2 on edge 1->2
	// may not travel backwards directly, but may loop 2->3->4->1 and re-enter
	// from the source side (forward) to t=0.2.
	nodes := []Node{
		{ID: 1, Lat: 0.0000, Lng: 0.0000},
		{ID: 2, Lat: 0.0000, Lng: 0.0050},
		{ID: 3, Lat: 0.0050, Lng: 0.0050},
		{ID: 4, Lat: 0.0050, Lng: 0.0000},
	}
	edges := []Edge{
		{ID: 10, Source: 1, Target: 2, Cost: 1000, Oneway: 1},
		{ID: 23, Source: 2, Target: 3, Cost: 1000},
		{ID: 34, Source: 3, Target: 4, Cost: 1000},
		{ID: 41, Source: 4, Target: 1, Cost: 1000},
	}
	g := NewGraph(nodes, edges)
	from, _ := g.NearestEdge(0, 0.004) // edge 10 t=0.8
	to, _ := g.NearestEdge(0, 0.001)   // edge 10 t=0.2
	if from.EdgeID != 10 || to.EdgeID != 10 {
		t.Fatalf("snap edges = %d/%d, want edge 10", from.EdgeID, to.EdgeID)
	}
	p, err := g.RouteEdgeSnapped(from, to, CostWeights{})
	if err != nil {
		t.Fatalf("legal detour: %v", err)
	}
	// 0.8->1 (200 m) + 3 full loop edges (3000 m) + 0->0.2 (200 m) = 3400 m.
	if !approx(p.Meters, 3400, 1e-6) {
		t.Errorf("detour meters = %v, want 3400", p.Meters)
	}
	wantNodes := []int64{2, 3, 4, 1}
	if len(p.Nodes) != len(wantNodes) {
		t.Fatalf("detour nodes = %v, want %v", p.Nodes, wantNodes)
	}
	for i := range wantNodes {
		if p.Nodes[i] != wantNodes[i] {
			t.Errorf("detour nodes[%d] = %d, want %d", i, p.Nodes[i], wantNodes[i])
		}
	}
}

func TestRouteEdgeSnappedClassPenaltyProratesCostOnly(t *testing.T) {
	g := NewGraph(
		[]Node{{ID: 1, Lat: 0, Lng: 0, EleM: 0}, {ID: 2, Lat: 0, Lng: 0.01, EleM: 10}},
		[]Edge{{ID: 1, Source: 1, Target: 2, Cost: 1000, Class: RoadClassResidential}},
	)
	from, _ := g.NearestEdge(0, 0.002) // t=0.2
	to, _ := g.NearestEdge(0, 0.008)   // t=0.8
	elev := CostWeights{AscentW: 12, DescentW: 0.3, MaxGrade: 0.15, DeadbandM: 0}
	base, err := g.RouteEdgeSnapped(from, to, elev)
	if err != nil {
		t.Fatalf("base partial: %v", err)
	}
	got, err := g.RouteEdgeSnapped(from, to, elev.WithClassFactors(DefaultRoadClassFactors))
	if err != nil {
		t.Fatalf("class partial: %v", err)
	}
	if !approx(got.Meters, 600, 1e-6) || !approx(got.Meters, base.Meters, 1e-9) {
		t.Errorf("meters = %v, want unchanged 600", got.Meters)
	}
	if !approx(got.DurationS, base.DurationS, 1e-12) {
		t.Errorf("duration = %v, want unchanged %v", got.DurationS, base.DurationS)
	}
	if !approx(got.Cost, base.Cost*1.4, 1e-9) {
		t.Errorf("cost = %v, want base %v * 1.4 = %v", got.Cost, base.Cost, base.Cost*1.4)
	}
}
