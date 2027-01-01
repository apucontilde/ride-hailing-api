package routing

import (
	"errors"
	"math"
	"math/rand"
	"testing"
)

const restrictionEdgeCost = 200.0

// restrictionJunctionGraph is a 4-way junction (node 2) with unique edge ids:
//
//	node 1 west --10-- node 2 --11-- node 3 east
//	node 7 south -13- node 2 --12-- node 5 north
func restrictionJunctionGraph(restrictions []TurnRestriction) *Graph {
	nodes := []Node{
		{ID: 1, Lat: 10.0, Lng: 9.999},
		{ID: 2, Lat: 10.0, Lng: 10.0},
		{ID: 3, Lat: 10.0, Lng: 10.001},
		{ID: 5, Lat: 10.001, Lng: 10.0},
		{ID: 7, Lat: 9.999, Lng: 10.0},
	}
	edges := []Edge{
		{ID: 10, Source: 1, Target: 2, Cost: restrictionEdgeCost},
		{ID: 11, Source: 3, Target: 2, Cost: restrictionEdgeCost},
		{ID: 12, Source: 2, Target: 5, Cost: restrictionEdgeCost},
		{ID: 13, Source: 2, Target: 7, Cost: restrictionEdgeCost},
	}
	return NewGraphWithOptions(nodes, edges, WithTurnRestrictions(restrictions))
}

func mustRouteRestricted(t *testing.T, g *Graph, fromID, toID int64) *Path {
	t.Helper()
	p, err := g.RouteWithWeightsIDs(fromID, toID, CostWeights{})
	if err != nil {
		t.Fatalf("route %d -> %d: %v", fromID, toID, err)
	}
	return p
}

func TestTurnRestrictionNoBlocksOnlySpecificTransition(t *testing.T) {
	g := restrictionJunctionGraph([]TurnRestriction{
		{FromEdgeID: 10, ViaNodeID: 2, ToEdgeID: 12, Kind: TurnRestrictionNo},
	})

	// The direct approach 1 -> 2 -> 5 is banned, so the route detours via one
	// of the free exits (edge 11 or 13) and returns with a different approach.
	p := mustRouteRestricted(t, g, 1, 5)
	if p.Cost != 800 || p.Meters != 800 {
		t.Fatalf("restricted 1->5 cost/meters = %v/%v, want 800/800 (legal detour)", p.Cost, p.Meters)
	}
	if len(p.Nodes) != 5 || p.Nodes[0] != 1 || p.Nodes[len(p.Nodes)-1] != 5 {
		t.Fatalf("restricted 1->5 nodes = %v, want a 5-node detour 1->2->?->2->5", p.Nodes)
	}
	// The ban must never be generated: node 1's edge 10 is used, then node 2's
	// next edge must not be 12. Verify via the first two node pairs.
	if p.Nodes[0] != 1 || p.Nodes[1] != 2 || p.Nodes[2] == 5 {
		t.Fatalf("restricted 1->5 nodes = %v, banned turn 10->12 via 2 was taken", p.Nodes)
	}

	// Other approaches and exits from the same junction stay intact.
	if p := mustRouteRestricted(t, g, 3, 5); p.Cost != 400 {
		t.Fatalf("approach from edge 11 to 5 cost = %v, want 400 (other approach unaffected)", p.Cost)
	}
	if p := mustRouteRestricted(t, g, 1, 7); p.Cost != 400 {
		t.Fatalf("1->7 cost = %v, want 400 (straight-through exit unaffected)", p.Cost)
	}
}

func TestTurnRestrictionOnlyAllowsNamedExitsOnly(t *testing.T) {
	g := restrictionJunctionGraph([]TurnRestriction{
		{FromEdgeID: 10, ViaNodeID: 2, ToEdgeID: 13, Kind: TurnRestrictionOnly},
	})

	// From edge 10 at node 2 only exit 13 is legal. Reaching 5 therefore needs
	// an exit onto 13, a return, and then the free approach from edge 13.
	if p := mustRouteRestricted(t, g, 1, 5); p.Cost != 800 || p.Nodes[2] == 5 {
		t.Fatalf("only_* 1->5 cost=%v nodes=%v, want legal detour cost 800", p.Cost, p.Nodes)
	}
	if p := mustRouteRestricted(t, g, 1, 3); p.Cost != 800 || p.Nodes[2] == 3 {
		t.Fatalf("only_* 1->3 cost=%v nodes=%v, want legal detour cost 800 (edge 11 not allowed from edge 10)", p.Cost, p.Nodes)
	}
	// A different approach is not constrained by the only rule.
	if p := mustRouteRestricted(t, g, 3, 5); p.Cost != 400 {
		t.Fatalf("only_* other approach 3->5 cost=%v, want 400", p.Cost)
	}
}

func TestTurnRestrictionOnlyUnionAndDuplicateRows(t *testing.T) {
	union := restrictionJunctionGraph([]TurnRestriction{
		{FromEdgeID: 10, ViaNodeID: 2, ToEdgeID: 12, Kind: TurnRestrictionOnly},
		{FromEdgeID: 10, ViaNodeID: 2, ToEdgeID: 13, Kind: TurnRestrictionOnly},
	})
	// Both named exits are allowed from edge 10, while edge 11 remains banned.
	if p := mustRouteRestricted(t, union, 1, 5); p.Cost != 400 {
		t.Fatalf("union only 1->5 cost=%v, want 400 (exit 12 allowed)", p.Cost)
	}
	if p := mustRouteRestricted(t, union, 1, 7); p.Cost != 400 {
		t.Fatalf("union only 1->7 cost=%v, want 400 (exit 13 allowed)", p.Cost)
	}
	if p := mustRouteRestricted(t, union, 1, 3); p.Cost != 800 || p.Nodes[2] == 3 {
		t.Fatalf("union only 1->3 cost=%v nodes=%v, want detour 800 (edge 11 not in union)", p.Cost, p.Nodes)
	}

	dupes := restrictionJunctionGraph([]TurnRestriction{
		{FromEdgeID: 10, ViaNodeID: 2, ToEdgeID: 12, Kind: TurnRestrictionNo},
		{FromEdgeID: 10, ViaNodeID: 2, ToEdgeID: 12, Kind: TurnRestrictionNo},
		{FromEdgeID: 10, ViaNodeID: 2, ToEdgeID: 13, Kind: TurnRestrictionOnly},
		{FromEdgeID: 10, ViaNodeID: 2, ToEdgeID: 13, Kind: TurnRestrictionOnly},
	})
	single := restrictionJunctionGraph([]TurnRestriction{
		{FromEdgeID: 10, ViaNodeID: 2, ToEdgeID: 12, Kind: TurnRestrictionNo},
		{FromEdgeID: 10, ViaNodeID: 2, ToEdgeID: 13, Kind: TurnRestrictionOnly},
	})
	for _, pair := range [][2]int64{{1, 5}, {1, 3}, {1, 7}, {3, 5}, {7, 5}} {
		a, errA := dupes.RouteWithWeightsIDs(pair[0], pair[1], CostWeights{})
		b, errB := single.RouteWithWeightsIDs(pair[0], pair[1], CostWeights{})
		if (errA == nil) != (errB == nil) {
			t.Fatalf("%v: dupes err=%v single err=%v", pair, errA, errB)
		}
		if errA == nil && (a.Cost != b.Cost || a.Meters != b.Meters || !equalInt64s(a.Nodes, b.Nodes)) {
			t.Fatalf("%v: duplicate rows changed route: dupes=%+v single=%+v", pair, a, b)
		}
	}
}

func equalInt64s(a, b []int64) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

func TestTurnRestrictionUTurnBlocksOnlyUTurn(t *testing.T) {
	g := restrictionJunctionGraph([]TurnRestriction{
		{FromEdgeID: 10, ViaNodeID: 2, ToEdgeID: 10, Kind: TurnRestrictionNo},
	})
	if g.turnAllowed(2, 10, 10) {
		t.Fatal("U-turn restriction from==to edge must block the U-turn transition")
	}
	if !g.turnAllowed(2, 10, 11) {
		t.Fatal("U-turn restriction must not block continuing forward onto another edge")
	}
	if !g.turnAllowed(2, 11, 11) {
		t.Fatal("U-turn restriction applies to the named approach edge only")
	}
	if p := mustRouteRestricted(t, g, 1, 3); p.Cost != 400 {
		t.Fatalf("1->3 cost=%v, want 400 (continuing forward unaffected)", p.Cost)
	}
}

func TestTurnRestrictionStartVertexHasNoIncomingEdge(t *testing.T) {
	g := restrictionJunctionGraph([]TurnRestriction{
		{FromEdgeID: 10, ViaNodeID: 2, ToEdgeID: 12, Kind: TurnRestrictionNo},
	})
	// Start exactly on the via vertex: no approach edge exists yet, so the
	// restriction at (edge 10 -> node 2 -> edge 12) cannot apply.
	p := mustRouteRestricted(t, g, 2, 5)
	if p.Cost != 200 || !equalInt64s(p.Nodes, []int64{2, 5}) {
		t.Fatalf("start at via node 2 -> 5 = cost %v nodes %v, want direct 200 [2 5]", p.Cost, p.Nodes)
	}
}

func TestTurnRestrictionNoLegalRouteIsErrNoRoute(t *testing.T) {
	g := NewGraphWithOptions(
		[]Node{
			{ID: 1, Lat: 10.0, Lng: 9.999},
			{ID: 2, Lat: 10.0, Lng: 10.0},
			{ID: 3, Lat: 10.0, Lng: 10.001},
		},
		[]Edge{
			{ID: 10, Source: 1, Target: 2, Cost: 200},
			{ID: 12, Source: 2, Target: 3, Cost: 200},
		},
		WithTurnRestrictions([]TurnRestriction{
			{FromEdgeID: 10, ViaNodeID: 2, ToEdgeID: 12, Kind: TurnRestrictionNo},
		}),
	)
	if _, err := g.RouteWithWeightsIDs(1, 3, CostWeights{}); !errors.Is(err, ErrNoRoute) {
		t.Fatalf("all exits restricted: err=%v, want ErrNoRoute", err)
	}
}

func snapOnEdge(t *testing.T, g *Graph, edgeID int64, lat, lng float64) EdgeSnapResult {
	t.Helper()
	for _, e := range g.edges {
		if e.id == edgeID {
			return projectOntoEdge(e, lat, lng)
		}
	}
	t.Fatalf("edge id %d not in graph", edgeID)
	return EdgeSnapResult{}
}

func TestTurnRestrictionPartialEdges(t *testing.T) {
	restriction := TurnRestriction{FromEdgeID: 10, ViaNodeID: 2, ToEdgeID: 12, Kind: TurnRestrictionNo}
	g := restrictionJunctionGraph([]TurnRestriction{restriction})

	// Start mid-edge on edge 10 (approach to node 2), goal mid-edge on edge 12
	// (north exit from node 2). The partial start edge is the approach state at
	// node 2, so the banned turn must be enforced at the junction.
	from := snapOnEdge(t, g, 10, 10.0, 9.9995) // midpoint of edge 10
	to := snapOnEdge(t, g, 12, 10.0005, 10.0)  // midpoint of edge 12
	n, err := g.RouteEdgeSnapped(from, to, CostWeights{})
	if err != nil {
		t.Fatalf("restricted mid-edge route: %v", err)
	}
	// Legal detour: 100 m partial start + 200 m out + 200 m back + 100 m partial goal.
	if math.Abs(n.Meters-600) > 1e-6 || math.Abs(n.Cost-600) > 1e-6 {
		t.Fatalf("restricted mid-edge meters/cost = %v/%v, want 600/600 (detour around banned turn)", n.Meters, n.Cost)
	}
	if len(n.Nodes) < 3 {
		t.Fatalf("restricted mid-edge nodes = %v, want a detour through at least one intermediate edge", n.Nodes)
	}
	// The banned turn means the route cannot go straight from node 2 to node 5
	// after entering node 2 on edge 10. The detour necessarily visits node 3 or 7.
	seenDetour := false
	for _, id := range n.Nodes {
		if id == 3 || id == 7 {
			seenDetour = true
		}
	}
	if !seenDetour {
		t.Fatalf("restricted mid-edge nodes = %v, want detour via node 3 or 7", n.Nodes)
	}

	// Same-edge direct ignores restrictions completely (no junction).
	sameFrom := snapOnEdge(t, g, 10, 10.0, 9.9992)
	sameTo := snapOnEdge(t, g, 10, 10.0, 9.9998)
	direct, err := g.RouteEdgeSnapped(sameFrom, sameTo, CostWeights{})
	if err != nil {
		t.Fatalf("same-edge direct with restrictions: %v", err)
	}
	wantDirect := math.Abs(sameTo.T-sameFrom.T) * restrictionEdgeCost
	if math.Abs(direct.Meters-wantDirect) > 1e-6 || len(direct.Polyline) != 2 {
		t.Fatalf("same-edge direct meters/polyline = %v/%d, want %v/2", direct.Meters, len(direct.Polyline), wantDirect)
	}

	// Start exactly on the via vertex (T=1 on edge 10): the zero-length partial
	// start has no incoming edge, so the exit onto edge 12 is not restricted
	// and the mid-edge goal on edge 12 is reached directly.
	startVertex := snapOnEdge(t, g, 10, 10.0, 10.0)
	directGoal, err := g.RouteEdgeSnapped(startVertex, to, CostWeights{})
	if err != nil {
		t.Fatalf("start at vertex to mid-edge goal with restrictions: %v", err)
	}
	if math.Abs(directGoal.Meters-100) > 1e-6 {
		t.Fatalf("start-vertex -> mid-edge goal meters = %v, want 100 (no self-restriction at start vertex)", directGoal.Meters)
	}
}

func TestTurnRestrictionUTurnDoesNotBlockSameEdgeDirect(t *testing.T) {
	g := restrictionJunctionGraph([]TurnRestriction{
		{FromEdgeID: 10, ViaNodeID: 2, ToEdgeID: 10, Kind: TurnRestrictionNo},
	})
	from := snapOnEdge(t, g, 10, 10.0, 9.9992)
	to := snapOnEdge(t, g, 10, 10.0, 9.9998)
	p, err := g.RouteEdgeSnapped(from, to, CostWeights{})
	if err != nil {
		t.Fatalf("same-edge direct with U-turn restriction: %v", err)
	}
	if math.Abs(p.Meters-0.6*restrictionEdgeCost) > 1e-6 {
		t.Fatalf("same-edge direct meters = %v, want %v", p.Meters, 0.6*restrictionEdgeCost)
	}
}

func TestNewGraphWithEmptyRestrictionsMatchesNewGraph(t *testing.T) {
	nodes := []Node{
		{ID: 1, Lat: 0, Lng: 0, EleM: 10},
		{ID: 2, Lat: 0, Lng: 0.001, EleM: 25},
		{ID: 3, Lat: 0.001, Lng: 0.001, EleM: 15},
		{ID: 4, Lat: 0.001, Lng: 0, EleM: 5},
	}
	edges := []Edge{
		{ID: 1, Source: 1, Target: 2, Cost: HaversineMeters(0, 0, 0, 0.001)},
		{ID: 2, Source: 2, Target: 3, Cost: HaversineMeters(0, 0.001, 0.001, 0.001)},
		{ID: 3, Source: 3, Target: 4, Cost: HaversineMeters(0.001, 0.001, 0.001, 0)},
		{ID: 4, Source: 4, Target: 1, Cost: HaversineMeters(0.001, 0, 0, 0)},
	}
	plain := NewGraph(nodes, edges)
	empty := NewGraphWithOptions(nodes, edges, WithTurnRestrictions(nil))
	if empty.hasTurnRestrictions() {
		t.Fatal("empty restriction option must not enable the state-expanded search")
	}
	w := CostWeights{AscentW: 1.5, DescentW: 0.3, MaxGrade: 0.15, DeadbandM: 0}
	for _, pair := range [][2]int64{{1, 3}, {2, 4}, {1, 2}} {
		a, errA := plain.RouteWithWeightsIDs(pair[0], pair[1], w)
		b, errB := empty.RouteWithWeightsIDs(pair[0], pair[1], w)
		if errA != nil || errB != nil {
			t.Fatalf("%v: plain err=%v empty err=%v", pair, errA, errB)
		}
		if a.Cost != b.Cost || a.Meters != b.Meters || a.DurationS != b.DurationS ||
			a.AscentM != b.AscentM || a.DescentM != b.DescentM || a.Expanded != b.Expanded ||
			!equalInt64s(a.Nodes, b.Nodes) {
			t.Fatalf("%v: empty-restriction path differs from NewGraph: plain=%+v empty=%+v", pair, a, b)
		}
	}
}

// restrictedGridGraph builds an n×n lattice with unique edge ids (1..), haversine
// costs and deterministic pseudo-random elevations, for the brute-force oracle.
func restrictedGridGraph(n int, seed int64) (*Graph, map[[2]int64]int64) {
	step := 0.001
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
				EleM: rng.Float64()*120 - 60,
			})
		}
	}
	var edges []Edge
	pairEdge := make(map[[2]int64]int64, 2*n*(n-1))
	var edgeID int64 = 1
	add := func(u, v int64) {
		a, b := u, v
		if a > b {
			a, b = b, a
		}
		pairEdge[[2]int64{a, b}] = edgeID
		edges = append(edges, Edge{
			ID:     edgeID,
			Source: u,
			Target: v,
			Cost:   HaversineMeters(nodes[u-1].Lat, nodes[u-1].Lng, nodes[v-1].Lat, nodes[v-1].Lng),
		})
		edgeID++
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
	return NewGraph(nodes, edges), pairEdge
}

func edgeBetween(pairEdge map[[2]int64]int64, a, b int64) int64 {
	if a > b {
		a, b = b, a
	}
	return pairEdge[[2]int64{a, b}]
}

func bruteForceRestricted(g *Graph, src, dst int64, w CostWeights) (cost, meters float64, reachable bool) {
	type st struct {
		node   int64
		inEdge int64
	}
	start := st{node: src, inEdge: noIncomingTurnEdge}
	dist := map[st]float64{start: 0}
	met := map[st]float64{start: 0}
	visited := map[st]bool{}
	for {
		var cur st
		found := false
		var curD float64
		for s, d := range dist {
			if visited[s] {
				continue
			}
			if !found || d < curD {
				cur = s
				curD = d
				found = true
			}
		}
		if !found {
			return 0, 0, false
		}
		if cur.node == dst {
			return curD, met[cur], true
		}
		visited[cur] = true
		for _, e := range g.adj[cur.node] {
			toEdge := g.edges[e.edgeIndex].id
			if !g.turnAllowed(cur.node, cur.inEdge, toEdge) {
				continue
			}
			next := st{node: e.to, inEdge: toEdge}
			if visited[next] {
				continue
			}
			c := weightedEdgeCost(e.cost, g.nodes[e.to].EleM-g.nodes[cur.node].EleM, w)
			nd := curD + c
			if prev, ok := dist[next]; !ok || nd < prev {
				dist[next] = nd
				met[next] = met[cur] + e.cost
			}
		}
	}
}

func TestTurnRestrictionMatchesBruteForceDijkstra(t *testing.T) {
	weights := []CostWeights{
		{},
		{AscentW: 1.5, DescentW: 0.3, MaxGrade: 0.15, DeadbandM: 3},
	}
	for _, w := range weights {
		for seed := int64(0); seed < 6; seed++ {
			base, pairEdge := restrictedGridGraph(6, seed)
			// Restrict some turns on the base graph's edge ids.
			id := func(i, j int) int64 { return int64(i*6 + j + 1) }
			restrictions := []TurnRestriction{
				{
					FromEdgeID: edgeBetween(pairEdge, id(1, 0), id(1, 1)),
					ViaNodeID:  id(1, 1),
					ToEdgeID:   edgeBetween(pairEdge, id(1, 1), id(0, 1)),
					Kind:       TurnRestrictionNo,
				},
				{
					FromEdgeID: edgeBetween(pairEdge, id(2, 1), id(2, 2)),
					ViaNodeID:  id(2, 2),
					ToEdgeID:   edgeBetween(pairEdge, id(2, 2), id(2, 3)),
					Kind:       TurnRestrictionOnly,
				},
				{
					FromEdgeID: edgeBetween(pairEdge, id(3, 3), id(4, 3)),
					ViaNodeID:  id(4, 3),
					ToEdgeID:   edgeBetween(pairEdge, id(3, 3), id(4, 3)),
					Kind:       TurnRestrictionNo,
				},
			}
			nodes := base.list
			g := NewGraphWithOptions(nodes, baseEdges(base), WithTurnRestrictions(restrictions))
			for aIdx := 0; aIdx < len(nodes); aIdx += 5 {
				for bIdx := 0; bIdx < len(nodes); bIdx += 7 {
					a, b := nodes[aIdx], nodes[bIdx]
					if a.ID == b.ID {
						continue
					}
					p, err := g.RouteWithWeightsIDs(a.ID, b.ID, w)
					wantCost, wantMeters, reachable := bruteForceRestricted(g, a.ID, b.ID, w)
					if err != nil {
						if errors.Is(err, ErrNoRoute) && reachable {
							t.Fatalf("seed %d w=%+v %d->%d: A* ErrNoRoute but brute-force reachable", seed, w, a.ID, b.ID)
						}
						if !errors.Is(err, ErrNoRoute) {
							t.Fatalf("seed %d w=%+v %d->%d: unexpected err %v", seed, w, a.ID, b.ID, err)
						}
						continue
					}
					if !reachable {
						t.Fatalf("seed %d w=%+v %d->%d: A* found route but brute-force unreachable", seed, w, a.ID, b.ID)
					}
					if math.Abs(p.Cost-wantCost) > 1e-5 || math.Abs(p.Meters-wantMeters) > 1e-5 {
						t.Fatalf("seed %d w=%+v %d->%d: cost/meters=%v/%v want %v/%v",
							seed, w, a.ID, b.ID, p.Cost, p.Meters, wantCost, wantMeters)
					}
					if p.Nodes[0] != a.ID || p.Nodes[len(p.Nodes)-1] != b.ID {
						t.Fatalf("seed %d w=%+v %d->%d: nodes %v must start/end at OD", seed, w, a.ID, b.ID, p.Nodes)
					}
					// Every transition in the returned path must satisfy the restrictions.
					prevEdge := noIncomingTurnEdge
					for i := 1; i < len(p.Nodes); i++ {
						edgeID := edgeBetween(pairEdge, p.Nodes[i-1], p.Nodes[i])
						if !g.turnAllowed(p.Nodes[i-1], prevEdge, edgeID) {
							t.Fatalf("seed %d w=%+v %d->%d: path %v takes banned transition via %d from %d to %d",
								seed, w, a.ID, b.ID, p.Nodes, p.Nodes[i-1], prevEdge, edgeID)
						}
						prevEdge = edgeID
					}
					if p.DurationS < 0 {
						t.Fatalf("seed %d w=%+v %d->%d: negative duration %v", seed, w, a.ID, b.ID, p.DurationS)
					}
				}
			}
		}
	}
}

// baseEdges exposes the graph's stored edges (with original IDs) for rebuilding
// with restrictions in tests.
func baseEdges(g *Graph) []Edge {
	out := make([]Edge, 0, len(g.edges))
	for _, e := range g.edges {
		out = append(out, Edge{ID: e.id, Source: e.source, Target: e.target, Cost: e.cost})
	}
	return out
}
