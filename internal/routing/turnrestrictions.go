package routing

import (
	"container/heap"
	"math"
)

// Turn restriction kinds stored in road_turn_restrictions.kind.
const (
	// TurnRestrictionNo forbids exactly one transition:
	// (from edge -> via node -> to edge).
	TurnRestrictionNo = "no"
	// TurnRestrictionOnly permits only the named exit(s) from (from edge ->
	// via node); every other exit from that approach at that node is
	// forbidden. Multiple only rows for the same approach form a union.
	TurnRestrictionOnly = "only"
)

// TurnRestriction is one via-node OSM turn restriction in engine form.
// FromEdgeID/ToEdgeID are road_network_edges_pgr ids (Edge.ID); ViaNodeID is
// a road_network_vertices_pgr id (Node.ID). Kind is "no" or "only".
//
// Turn restrictions are a search-transition constraint, not an edge cost:
// they are only consulted when an incoming edge at a node chooses the next
// outgoing edge, and they never alter Edge.Cost / Path.Meters.
type TurnRestriction struct {
	FromEdgeID int64
	ViaNodeID  int64
	ToEdgeID   int64
	Kind       string
}

type turnKey struct {
	via  int64
	from int64
}

type graphOptions struct {
	restrictions []TurnRestriction
}

// GraphOption is an additive NewGraphWithOptions setting.
type GraphOption func(*graphOptions)

// WithTurnRestrictions attaches via-node turn restrictions to the graph.
// Passing an empty slice is equivalent to not passing the option.
func WithTurnRestrictions(restrictions []TurnRestriction) GraphOption {
	cloned := append([]TurnRestriction(nil), restrictions...)
	return func(o *graphOptions) {
		o.restrictions = cloned
	}
}

// buildTurnIndex turns the flat restriction list into the immutable
// (via node, incoming edge) transition lookup. Unknown kinds are ignored here;
// the repository loader rejects them fail-closed before graph construction.
func (g *Graph) buildTurnIndex(restrictions []TurnRestriction) {
	for _, r := range restrictions {
		key := turnKey{via: r.ViaNodeID, from: r.FromEdgeID}
		switch r.Kind {
		case TurnRestrictionNo:
			if g.noTurns == nil {
				g.noTurns = make(map[turnKey]map[int64]struct{})
			}
			exits := g.noTurns[key]
			if exits == nil {
				exits = make(map[int64]struct{}, 1)
				g.noTurns[key] = exits
			}
			exits[r.ToEdgeID] = struct{}{}
		case TurnRestrictionOnly:
			if g.onlyTurns == nil {
				g.onlyTurns = make(map[turnKey]map[int64]struct{})
			}
			exits := g.onlyTurns[key]
			if exits == nil {
				exits = make(map[int64]struct{}, 1)
				g.onlyTurns[key] = exits
			}
			exits[r.ToEdgeID] = struct{}{}
		}
	}
}

func (g *Graph) hasTurnRestrictions() bool {
	return len(g.noTurns) > 0 || len(g.onlyTurns) > 0
}

// noIncomingTurnEdge is the start-state sentinel: at the initial vertex there
// is no approach edge, so no restriction applies there.
const noIncomingTurnEdge int64 = -1

// turnAllowed reports whether the transition (incoming edge -> node via ->
// outgoing edge) is legal under the graph's restrictions. A no rule forbids
// its exact exit; an only rule forbids every exit except its named set (and a
// no rule still wins over an only rule if both name the same transition).
func (g *Graph) turnAllowed(via, fromEdge, toEdge int64) bool {
	if fromEdge == noIncomingTurnEdge {
		return true
	}
	key := turnKey{via: via, from: fromEdge}
	if allowed, ok := g.onlyTurns[key]; ok {
		if _, ok := allowed[toEdge]; !ok {
			return false
		}
	}
	if forbidden, ok := g.noTurns[key]; ok {
		if _, ok := forbidden[toEdge]; ok {
			return false
		}
	}
	return true
}

type turnState struct {
	node   int64
	inEdge int64
}

type turnItem struct {
	state turnState
	g     float64
	f     float64
}

type turnHeap []*turnItem

func (h turnHeap) Len() int { return len(h) }
func (h turnHeap) Less(i, j int) bool {
	if h[i].f != h[j].f {
		return h[i].f < h[j].f
	}
	if h[i].g != h[j].g {
		return h[i].g < h[j].g
	}
	if h[i].state.node != h[j].state.node {
		return h[i].state.node < h[j].state.node
	}
	return h[i].state.inEdge < h[j].state.inEdge
}
func (h turnHeap) Swap(i, j int)       { h[i], h[j] = h[j], h[i] }
func (h *turnHeap) Push(x interface{}) { *h = append(*h, x.(*turnItem)) }
func (h *turnHeap) Pop() interface{} {
	old := *h
	n := len(old)
	x := old[n-1]
	*h = old[:n-1]
	return x
}

// routeBetweenRestricted is the state-expanded (edge-based) A*: state is
// (current node, incoming edge id). Forbidden transitions are never generated;
// all telemetry accumulates per traversed edge exactly like the node-based
// search, so Path.Meters stays true metres and Cost/DurationS keep their
// weighted meanings. The heuristic is unchanged and remains admissible because
// restrictions only remove transitions.
func (g *Graph) routeBetweenRestricted(start, goal Node, w CostWeights) (*Path, error) {
	scale := w.heuristicScale()
	goalNode := g.nodes[goal.ID]

	startState := turnState{node: start.ID, inEdge: noIncomingTurnEdge}
	open := &turnHeap{}
	heap.Init(open)
	heap.Push(open, &turnItem{state: startState, g: 0, f: 0})

	cameFrom := make(map[turnState]turnState)
	gScore := map[turnState]float64{startState: 0}
	metersScore := map[turnState]float64{startState: 0}
	durationScore := map[turnState]float64{startState: 0}
	closed := make(map[turnState]bool)

	expanded := 0
	for open.Len() > 0 {
		cur := heap.Pop(open).(*turnItem)
		if closed[cur.state] {
			continue
		}
		closed[cur.state] = true
		expanded++

		if cur.state.node == goal.ID {
			p, err := g.reconstructTurnPath(cameFrom, startState, cur.state,
				gScore[cur.state], metersScore[cur.state], durationScore[cur.state])
			if err != nil {
				return nil, err
			}
			p.Expanded = expanded
			return p, nil
		}

		from := g.nodes[cur.state.node]
		for _, e := range g.adj[cur.state.node] {
			toEdgeID := g.edges[e.edgeIndex].id
			if !g.turnAllowed(cur.state.node, cur.state.inEdge, toEdgeID) {
				continue
			}
			next := turnState{node: e.to, inEdge: toEdgeID}
			if closed[next] {
				continue
			}
			to := g.nodes[e.to]
			dz := to.EleM - from.EleM
			c := weightedEdgeCostForClass(e.cost, dz, e.class, w)
			tent := gScore[cur.state] + c
			if prev, ok := gScore[next]; !ok || tent < prev {
				cameFrom[next] = cur.state
				gScore[next] = tent
				metersScore[next] = metersScore[cur.state] + e.cost
				durationScore[next] = durationScore[cur.state] +
					edgeDurationSeconds(e.cost, edgeGrade(e.cost, dz, w), defaultGradeDurationModel)
				heur := scale * HaversineMeters(to.Lat, to.Lng, goalNode.Lat, goalNode.Lng)
				heap.Push(open, &turnItem{state: next, g: tent, f: tent + heur})
			}
		}
	}
	return nil, ErrNoRoute
}

func (g *Graph) reconstructTurnPath(cameFrom map[turnState]turnState, start, goal turnState, cost, meters, duration float64) (*Path, error) {
	states := []turnState{goal}
	for st := goal; st != start; {
		prev, ok := cameFrom[st]
		if !ok {
			return nil, ErrNoRoute
		}
		states = append(states, prev)
		st = prev
	}
	for i, j := 0, len(states)-1; i < j; i, j = i+1, j-1 {
		states[i], states[j] = states[j], states[i]
	}
	path := make([]int64, len(states))
	for i, st := range states {
		path[i] = st.node
	}

	p := &Path{Nodes: path, Meters: meters, Cost: cost, DurationS: duration}
	for i := 1; i < len(path); i++ {
		dz := g.nodes[path[i]].EleM - g.nodes[path[i-1]].EleM
		if dz > 0 {
			p.AscentM += dz
		} else {
			p.DescentM += -dz
		}
	}
	return p, nil
}

// routeBetweenSnapsRestricted is the edge-state counterpart of
// routeBetweenSnaps. The virtual start enters the first edge from the snap
// projection; when the projection is strictly inside that edge the approach
// state at each endpoint is the partial edge itself, so restrictions apply at
// the first junction. A zero-length partial start (snap exactly on a vertex)
// has no incoming edge, matching the vertex-routing start rule. The virtual
// goal enters the exit edge only when it actually has to traverse a non-zero
// partial segment, so a restricted turn is enforced when entering a mid-edge
// goal edge but reaching a goal exactly on a vertex is never blocked by it.
func (g *Graph) routeBetweenSnapsRestricted(fromEdge, toEdge edgeGeom, from, to EdgeSnapResult, w CostWeights) (*Path, error) {
	scale := w.heuristicScale()
	goalPoint := Point{Lat: to.Lat, Lng: to.Lng}

	open := &turnHeap{}
	heap.Init(open)
	gScore := make(map[turnState]float64)
	cameFrom := make(map[turnState]turnState)
	cameEdge := make(map[turnState]adjEdge)
	closed := make(map[turnState]bool)

	roots := []struct {
		node  int64
		bound float64
	}{}
	if edgeAllowsTravel(fromEdge, from.S, 0) {
		roots = append(roots, struct {
			node  int64
			bound float64
		}{node: fromEdge.source, bound: 0})
	}
	if edgeAllowsTravel(fromEdge, from.S, 1) {
		roots = append(roots, struct {
			node  int64
			bound float64
		}{node: fromEdge.target, bound: 1})
	}
	for _, root := range roots {
		m := g.edgeSegmentMetrics(fromEdge, from.S, root.bound, w)
		inEdge := fromEdge.id
		if m.meters == 0 {
			inEdge = noIncomingTurnEdge
		}
		st := turnState{node: root.node, inEdge: inEdge}
		if prev, seen := gScore[st]; !seen || m.cost < prev {
			gScore[st] = m.cost
			n := g.nodes[root.node]
			heur := scale * HaversineMeters(n.Lat, n.Lng, goalPoint.Lat, goalPoint.Lng)
			heap.Push(open, &turnItem{state: st, g: m.cost, f: m.cost + heur})
		}
	}

	partialGoal := func(st turnState) (segMetrics, bool) {
		var m segMetrics
		var ok bool
		switch st.node {
		case toEdge.source:
			if !edgeAllowsTravel(toEdge, 0, to.S) {
				return segMetrics{}, false
			}
			m = g.edgeSegmentMetrics(toEdge, 0, to.S, w)
			ok = true
		case toEdge.target:
			if !edgeAllowsTravel(toEdge, 1, to.S) {
				return segMetrics{}, false
			}
			m = g.edgeSegmentMetrics(toEdge, 1, to.S, w)
			ok = true
		}
		if !ok {
			return segMetrics{}, false
		}
		// Only an actual non-zero traversal of the exit edge is a turn at the
		// junction; ending exactly at the vertex needs no exit edge.
		if m.meters > 0 && !g.turnAllowed(st.node, st.inEdge, toEdge.id) {
			return segMetrics{}, false
		}
		return m, true
	}

	bestTotal := math.Inf(1)
	var bestGoal turnState
	found := false
	expanded := 0

	for open.Len() > 0 {
		cur := heap.Pop(open).(*turnItem)
		if closed[cur.state] {
			continue
		}
		if found && cur.f >= bestTotal {
			break
		}
		closed[cur.state] = true
		expanded++

		if m, ok := partialGoal(cur.state); ok {
			if total := cur.g + m.cost; !found || total < bestTotal {
				bestTotal = total
				bestGoal = cur.state
				found = true
			}
		}

		fromNode := g.nodes[cur.state.node]
		for _, e := range g.adj[cur.state.node] {
			toEdgeID := g.edges[e.edgeIndex].id
			if !g.turnAllowed(cur.state.node, cur.state.inEdge, toEdgeID) {
				continue
			}
			next := turnState{node: e.to, inEdge: toEdgeID}
			if closed[next] {
				continue
			}
			toNode := g.nodes[e.to]
			dz := toNode.EleM - fromNode.EleM
			c := weightedEdgeCostForClass(e.cost, dz, e.class, w)
			tent := gScore[cur.state] + c
			if prev, ok := gScore[next]; !ok || tent < prev {
				gScore[next] = tent
				cameFrom[next] = cur.state
				cameEdge[next] = e
				heur := scale * HaversineMeters(toNode.Lat, toNode.Lng, goalPoint.Lat, goalPoint.Lng)
				heap.Push(open, &turnItem{state: next, g: tent, f: tent + heur})
			}
		}
	}
	if !found {
		return nil, ErrNoRoute
	}

	revStates := []turnState{bestGoal}
	for {
		link, ok := cameFrom[revStates[len(revStates)-1]]
		if !ok {
			break
		}
		revStates = append(revStates, link)
	}
	states := make([]turnState, len(revStates))
	for i := range revStates {
		states[i] = revStates[len(revStates)-1-i]
	}
	chain := make([]int64, len(states))
	for i, st := range states {
		chain[i] = st.node
	}
	startRoot := chain[0]
	if startRoot != fromEdge.source && startRoot != fromEdge.target {
		return nil, ErrNoRoute
	}

	var total segMetrics
	startBound := 0.0
	if startRoot == fromEdge.target {
		startBound = 1
	}
	addSeg(&total, g.edgeSegmentMetrics(fromEdge, from.S, startBound, w))
	for i := 1; i < len(states); i++ {
		link, ok := cameEdge[states[i]]
		if !ok || cameFrom[states[i]] != states[i-1] || link.to != chain[i] {
			return nil, ErrNoRoute
		}
		e := g.edges[link.edgeIndex]
		if link.forward {
			addSeg(&total, g.edgeSegmentMetrics(e, 0, 1, w))
		} else {
			addSeg(&total, g.edgeSegmentMetrics(e, 1, 0, w))
		}
	}
	goalBound := 0.0
	if bestGoal.node == toEdge.target {
		goalBound = 1
	}
	addSeg(&total, g.edgeSegmentMetrics(toEdge, goalBound, to.S, w))

	// Stitch the exact stored geometry, matching routeBetweenSnaps: snapped
	// start -> partial fromEdge slice to the chosen root -> every traversed full
	// edge geometry in its adjacency orientation -> partial toEdge slice ->
	// snapped end.
	poly := appendPolyPoint(nil, Point{Lat: from.Lat, Lng: from.Lng})
	startSlice := fromEdge.slice(from.S, startBound)
	if len(startSlice) > 0 {
		startSlice[0] = Point{Lat: from.Lat, Lng: from.Lng}
	}
	for _, p := range startSlice {
		poly = appendPolyPoint(poly, p)
	}
	for i := 1; i < len(states); i++ {
		link := cameEdge[states[i]]
		e := g.edges[link.edgeIndex]
		var seg []Point
		if link.forward {
			seg = e.slice(0, 1)
		} else {
			seg = e.slice(1, 0)
		}
		for _, p := range seg {
			poly = appendPolyPoint(poly, p)
		}
	}
	goalSlice := toEdge.slice(goalBound, to.S)
	if len(goalSlice) > 0 {
		goalSlice[len(goalSlice)-1] = Point{Lat: to.Lat, Lng: to.Lng}
	}
	for _, p := range goalSlice {
		poly = appendPolyPoint(poly, p)
	}

	return &Path{
		Nodes:     chain,
		Meters:    total.meters,
		Cost:      total.cost,
		DurationS: total.duration,
		AscentM:   total.ascent,
		DescentM:  total.descent,
		Expanded:  expanded,
		Polyline:  poly,
	}, nil
}
