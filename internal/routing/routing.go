// Package routing implements shortest-path routing over a road network
// graph. pgRouting is not available in the dev Postgres image, so the API
// loads the graph once from PostGIS tables and runs A* with a plain
// straight-line (haversine) heuristic. Edge costs are road lengths in
// meters, so the accumulated meters are the route distance in meters; search
// weights (elevation and soft road-class preference) only affect which legal
// directed path A* chooses.
package routing

import (
	"container/heap"
	"errors"
	"math"
)

var ErrNoRoute = errors.New("no route found")

// Node is a road network vertex with a WGS84 coordinate and an optional
// elevation. EleM is meters above sea level and 0 when unknown; it is an
// additive field, so every existing construction site using keyed literals
// stays valid.
type Node struct {
	ID   int64
	Lat  float64
	Lng  float64
	EleM float64
}

// Edge is a stored road segment. Cost is the segment length in meters (never a
// weighted/penalized value). Oneway and Class are additive right-of-way
// attributes: their zero values mean bidirectional traversal and no class
// penalty, so every existing keyed literal and pre-migration/pre-reimport row
// behaves exactly like the historical undirected graph.
//
// ID is the per-region road-network edge key (road_network_edges_pgr.id). It
// travels with the edge through adjacency and partial-edge routing and is the
// deterministic secondary key of nearest-edge snapping: ties on distance break
// on (distance, ID). Test graphs that predate edge IDs may leave it 0.
//
// Geometry is the optional stored OSM road polyline in source->target order
// (road_edges.geom). When present it is the authoritative geometry for
// snapping, coverage distance, partial-edge arc-length fractions and route
// polylines. An omitted/empty Geometry is a PROGRAMMATIC/TEST fallback only:
// NewGraph then uses the legacy two-point source->target chord so synthetic
// graphs, mocks and lattice benchmarks stay valid. The production repository
// loader never omits geometry; it fails closed on missing/invalid rows.
type Edge struct {
	ID       int64
	Source   int64
	Target   int64
	Cost     float64
	Geometry []Point
	// Oneway is the stored-orientation traversal permission:
	// 0 = both directions, 1 = Source->Target only, -1 = Target->Source only.
	// Any other value is treated as 0 (both ways).
	Oneway int8
	// Class is the road-class bucket (RoadClass* constants, 0 = default).
	// It only affects search weight via CostWeights.ClassFactors.
	Class uint8
}

type adjEdge struct {
	to   int64
	cost float64
	// edgeIndex points into Graph.edges; forward records whether traversing
	// this adjacency entry follows the stored Source->Target orientation.
	edgeIndex int
	forward   bool
	class     uint8
}

// edgeGeom and geomVertex live in geometry.go: each routable edge carries its
// normalized stored-geometry polyline (or the programmatic chord fallback),
// local planar projection frame, cumulative arc lengths, and its right-of-way
// attributes (oneway/class) for adjacency and partial-edge direction rules.

// edgeLookupKey is the identity of a snap target: a snap carries (edge_id,
// source, target), and partial-edge routing must resolve exactly that stored
// edge. Edge IDs alone are not sufficient for ID-less test graphs (ID 0) and
// duplicate/parallel inputs, so the triple is the lookup key.
type edgeLookupKey struct {
	id             int64
	source, target int64
}

// Graph is an immutable road network ready for point-to-point routing.
type Graph struct {
	nodes map[int64]Node
	list  []Node
	adj   map[int64][]adjEdge
	edges []edgeGeom
	// edgeByKey maps each stored edge's (id, source, target) to its first
	// index in edges, built once by NewGraph. RouteEdgeSnapped resolves its two
	// snap targets in O(1) instead of scanning all edges twice. Keeping the
	// first occurrence preserves the linear scan's stored-order tie behavior
	// for duplicate triples.
	edgeByKey map[edgeLookupKey]int

	// noTurns/onlyTurns are the immutable per-node transition index for OSM
	// turn restrictions (right-of-way stage 02). Keyed by (via node, incoming
	// edge id): noTurns lists forbidden exit edge ids; onlyTurns lists the
	// permitted exit edge ids (every other exit is forbidden). Both are nil/empty
	// for regions without restrictions, in which case the original node-state
	// A* runs unchanged.
	noTurns   map[turnKey]map[int64]struct{}
	onlyTurns map[turnKey]map[int64]struct{}

	// Uniform spatial grid over the node bbox: cells holds node IDs,
	// bucketed by row-major index row*gridCols+col. Used to answer
	// NearestNode in ~O(1) instead of a linear scan.
	gridRows, gridCols       int
	gridMinLat, gridMinLng   float64
	gridCellLat, gridCellLng float64
	cells                    [][]int64

	// Uniform spatial grid over edge bounding boxes: edgeCells holds indices
	// into edges, bucketed by row-major index row*edgeGridCols+col. Built
	// eagerly next to the node grid and used by NearestEdge.
	edgeGridRows, edgeGridCols       int
	edgeGridMinLat, edgeGridMinLng   float64
	edgeGridCellLat, edgeGridCellLng float64
	edgeCells                        [][]int
}

// IsRoutableEdge reports whether an edge participates in the road graph:
// non-self-loop, positive cost. It intentionally keeps its geometric/length
// semantics (shared by snapping/coverage and RoutableNodeIDs): a one-way edge
// is still a valid snap/coverage edge. Traversal direction is a SEPARATE
// predicate (EdgeAllowsDirection) applied when building adjacency.
// Callers must still verify both endpoints exist in the node set.
func IsRoutableEdge(e Edge) bool {
	return e.Source != e.Target && e.Cost > 0
}

// allowsDirection reports whether oneway permits traversal in the stored
// orientation (forward=true: Source->Target; false: Target->Source). Only the
// locked values -1/1 restrict a direction; 0 and any unexpected value are
// bidirectional. Hard one-way constraints are structural: the forbidden
// adjacency entry is omitted, never encoded as a numeric penalty.
func allowsDirection(oneway int8, forward bool) bool {
	if forward {
		return oneway != -1
	}
	return oneway != 1
}

// EdgeAllowsDirection is the exported traversal predicate used by graph build
// and partial-edge routing roots/goals.
func EdgeAllowsDirection(e Edge, forward bool) bool {
	return allowsDirection(e.Oneway, forward)
}

// minRoutableComponentFraction drops tiny disconnected fragments (OSM footway
// islands, clipped service-road stubs) whose vertex count is below 0.1% of the
// region's largest routable component. The main network and any substantial
// separate components stay routable; a 3-node footway fragment cannot capture
// a nearby snap pin and turn it into ErrNoRoute.
const minRoutableComponentFraction = 0.001

// RoutableNodeIDs returns the node IDs that belong to a component with at least
// one usable incident edge whose other endpoint is also in nodes. This is the
// single definition of a routable vertex shared by NewGraph, the region graph
// loader and coverage filtering so isolated OSM artifacts and tiny disconnected
// fragments are never snap targets.
func RoutableNodeIDs(nodes []Node, edges []Edge) map[int64]bool {
	present := make(map[int64]bool, len(nodes))
	for _, n := range nodes {
		present[n.ID] = true
	}
	parent := make(map[int64]int64, len(nodes))
	for _, n := range nodes {
		parent[n.ID] = n.ID
	}
	var find func(int64) int64
	find = func(x int64) int64 {
		if parent[x] != x {
			parent[x] = find(parent[x])
		}
		return parent[x]
	}
	incident := make(map[int64]bool, len(nodes))
	for _, e := range edges {
		if !IsRoutableEdge(e) {
			continue
		}
		if !present[e.Source] || !present[e.Target] {
			continue
		}
		incident[e.Source] = true
		incident[e.Target] = true
		ra, rb := find(e.Source), find(e.Target)
		if ra != rb {
			parent[ra] = rb
		}
	}
	if len(incident) == 0 {
		return map[int64]bool{}
	}
	sizes := make(map[int64]int)
	for id := range incident {
		sizes[find(id)]++
	}
	largest := 0
	for _, size := range sizes {
		if size > largest {
			largest = size
		}
	}
	minSize := int(math.Ceil(float64(largest) * minRoutableComponentFraction))
	if minSize < 1 {
		minSize = 1
	}
	ids := make(map[int64]bool, len(incident))
	for id := range incident {
		if sizes[find(id)] >= minSize {
			ids[id] = true
		}
	}
	return ids
}

// NewGraph builds a graph from a node list and edge list. Self-loops, edges
// with non-positive cost, edges whose endpoints are not in the node set, and
// vertices with no usable incident edge are dropped: an isolated vertex can
// never be a routing endpoint, so keeping it in the spatial index would make a
// nearby pin snap to an unroutable node. Every routable edge stays in the snap
// grid/coverage set regardless of direction; adjacency entries are added only
// for permitted directions (Edge.Oneway).
func NewGraph(nodes []Node, edges []Edge) *Graph {
	return NewGraphWithOptions(nodes, edges)
}

// NewGraphWithOptions builds a graph like NewGraph and applies additive
// options (currently only WithTurnRestrictions). Callers that pass no options
// get the exact pre-turn-restriction graph.
func NewGraphWithOptions(nodes []Node, edges []Edge, opts ...GraphOption) *Graph {
	var cfg graphOptions
	for _, opt := range opts {
		if opt != nil {
			opt(&cfg)
		}
	}
	routable := RoutableNodeIDs(nodes, edges)
	g := &Graph{
		nodes:     make(map[int64]Node, len(routable)),
		list:      make([]Node, 0, len(routable)),
		adj:       make(map[int64][]adjEdge, len(routable)),
		edgeByKey: make(map[edgeLookupKey]int, len(edges)),
	}
	for _, n := range nodes {
		if !routable[n.ID] {
			continue
		}
		if _, ok := g.nodes[n.ID]; ok {
			continue
		}
		g.nodes[n.ID] = n
		g.list = append(g.list, n)
	}
	for _, e := range edges {
		if !IsRoutableEdge(e) {
			continue
		}
		src, ok := g.nodes[e.Source]
		if !ok {
			continue
		}
		tgt, ok := g.nodes[e.Target]
		if !ok {
			continue
		}
		idx := len(g.edges)
		g.edges = append(g.edges, buildEdgeGeometry(e, src, tgt))
		key := edgeLookupKey{id: e.ID, source: e.Source, target: e.Target}
		if _, exists := g.edgeByKey[key]; !exists {
			g.edgeByKey[key] = idx
		}
		if EdgeAllowsDirection(e, true) {
			g.adj[e.Source] = append(g.adj[e.Source], adjEdge{to: e.Target, cost: e.Cost, edgeIndex: idx, forward: true, class: e.Class})
		}
		if EdgeAllowsDirection(e, false) {
			g.adj[e.Target] = append(g.adj[e.Target], adjEdge{to: e.Source, cost: e.Cost, edgeIndex: idx, forward: false, class: e.Class})
		}
	}
	g.buildTurnIndex(cfg.restrictions)
	g.buildGrid()
	g.buildEdgeGrid()
	return g
}

// minGridSpan is the floor for a grid axis span, so single-node or single-row
// graphs never divide by zero when hashing nodes into cells.
const minGridSpan = 1e-9

// buildGrid buckets every node into a uniform grid over the node bbox. The
// number of cells per axis is ceil(sqrt(n)), giving ~one node per cell on
// average for reasonably uniform networks.
func (g *Graph) buildGrid() {
	n := len(g.list)
	if n == 0 {
		return
	}
	minLat, minLng := g.list[0].Lat, g.list[0].Lng
	maxLat, maxLng := minLat, minLng
	for _, node := range g.list[1:] {
		minLat = min(minLat, node.Lat)
		maxLat = max(maxLat, node.Lat)
		minLng = min(minLng, node.Lng)
		maxLng = max(maxLng, node.Lng)
	}
	spanLat := max(maxLat-minLat, minGridSpan)
	spanLng := max(maxLng-minLng, minGridSpan)

	c := int(math.Ceil(math.Sqrt(float64(n))))
	g.gridRows, g.gridCols = c, c
	g.gridMinLat, g.gridMinLng = minLat, minLng
	g.gridCellLat = spanLat / float64(c)
	g.gridCellLng = spanLng / float64(c)
	g.cells = make([][]int64, c*c)

	for _, node := range g.list {
		idx := g.rowFor(node.Lat)*g.gridCols + g.colFor(node.Lng)
		g.cells[idx] = append(g.cells[idx], node.ID)
	}
}

func (g *Graph) rowFor(lat float64) int {
	f := (lat - g.gridMinLat) / g.gridCellLat
	if f <= 0 {
		return 0
	}
	if f >= float64(g.gridRows-1) {
		return g.gridRows - 1
	}
	return int(f)
}

func (g *Graph) colFor(lng float64) int {
	f := (lng - g.gridMinLng) / g.gridCellLng
	if f <= 0 {
		return 0
	}
	if f >= float64(g.gridCols-1) {
		return g.gridCols - 1
	}
	return int(f)
}

// NodeByID returns the node with the given ID.
func (g *Graph) NodeByID(id int64) (Node, bool) {
	n, ok := g.nodes[id]
	return n, ok
}

// NearestNode returns the node closest to the given coordinates, using the
// spatial grid index.
func (g *Graph) NearestNode(lat, lng float64) (Node, bool) {
	return g.gridNearest(lat, lng)
}

// scanNearest is the linear haversine scan over the node list. It is retained
// as the reference implementation: tests and benchmarks cross-check the grid
// index against it for identical results.
func (g *Graph) scanNearest(lat, lng float64) (Node, bool) {
	best := Node{}
	bestD := math.MaxFloat64
	found := false
	for _, n := range g.list {
		d := HaversineMeters(n.Lat, n.Lng, lat, lng)
		if d < bestD {
			bestD = d
			best = n
			found = true
		}
	}
	return best, found
}

// gridNearest finds the nearest node via the spatial grid. It seeds the best
// result from the query's own cell, then scans only the candidate rectangle of
// cells that could still contain a closer node (derived conservatively from
// the seed distance). The result is never worse than the linear scan's.
func (g *Graph) gridNearest(lat, lng float64) (Node, bool) {
	if len(g.list) == 0 {
		return Node{}, false
	}
	row := g.rowFor(lat)
	col := g.colFor(lng)

	best := Node{}
	bestD := math.MaxFloat64
	found := false

	pick := func(id int64) {
		n := g.nodes[id]
		if d := HaversineMeters(n.Lat, n.Lng, lat, lng); d < bestD {
			bestD = d
			best = n
			found = true
		}
	}
	for _, id := range g.cells[row*g.gridCols+col] {
		pick(id)
	}

	dLat, dLng := candidateBounds(lat, bestD)
	rLo := g.rowFor(lat - dLat)
	rHi := g.rowFor(lat + dLat)
	cLo := g.colFor(lng - dLng)
	cHi := g.colFor(lng + dLng)
	for r := rLo; r <= rHi; r++ {
		for c := cLo; c <= cHi; c++ {
			for _, id := range g.cells[r*g.gridCols+c] {
				pick(id)
			}
		}
	}
	return best, found
}

// candidateBounds converts a best distance in meters into a lat/lng rectangle
// (in degrees) guaranteed to contain every point closer than bestD to the
// query. The longitude bound uses the minimum expected cos(lat) inside the
// rectangle so the rectangle is never drawn too tight to prune a candidate.
func candidateBounds(lat, bestD float64) (dLat, dLng float64) {
	const r = 6371000.0
	const degRad = math.Pi / 180
	dLat = bestD / (r * degRad)
	worst := math.Abs(lat) + dLat
	if worst > 90 {
		worst = 90
	}
	cosLat := math.Cos(worst * degRad)
	if cosLat < 0.05 {
		cosLat = 0.05
	}
	dLng = bestD / (r * degRad * cosLat)
	return dLat, dLng
}

// Route returns the ordered node IDs of the shortest path from (fromLat,
// fromLng) to (toLat, toLng), snapping both endpoints to their nearest nodes,
// plus the total distance in meters. The first path node is the snapped
// origin and the last is the snapped destination.
//
// Route is unchanged in SIGNATURE and MEANING: it is the shortest path by
// distance (CostWeights{}), and its second return value is always meters —
// today that equals the weighted cost, but it is reported separately so stage
// 02 can turn elevation on without touching total_distance_m.
func (g *Graph) Route(fromLat, fromLng, toLat, toLng float64) ([]int64, float64, error) {
	p, err := g.RouteWithWeights(fromLat, fromLng, toLat, toLng, CostWeights{})
	if err != nil {
		return nil, 0, err
	}
	return p.Nodes, p.Meters, nil
}

// RouteWithWeights runs A* under the given elevation weights, returning the
// full Path telemetry (nodes, true road length Meters, weighted search Cost,
// and raw AscentM/DescentM). An invalid weight set is treated as CostWeights{}
// — a misconfigured deploy gets a flat router, never a wrong one or a crash.
func (g *Graph) RouteWithWeights(fromLat, fromLng, toLat, toLng float64, w CostWeights) (*Path, error) {
	if err := w.Validate(); err != nil {
		w = CostWeights{}
	}

	start, ok := g.NearestNode(fromLat, fromLng)
	if !ok {
		return nil, ErrNoRoute
	}
	goal, ok := g.NearestNode(toLat, toLng)
	if !ok {
		return nil, ErrNoRoute
	}
	return g.routeBetween(start, goal, w)
}

// RouteWithWeightsIDs runs A* between two already-resolved vertex IDs. It is
// the single-source-snap entry point: the service resolved both pins through
// coverage Snap, so the engine must route between those exact vertices instead
// of re-snapping with a different formula/spatial index. Unknown IDs return
// ErrNoRoute.
func (g *Graph) RouteWithWeightsIDs(fromID, toID int64, w CostWeights) (*Path, error) {
	if err := w.Validate(); err != nil {
		w = CostWeights{}
	}
	start, ok := g.nodes[fromID]
	if !ok {
		return nil, ErrNoRoute
	}
	goal, ok := g.nodes[toID]
	if !ok {
		return nil, ErrNoRoute
	}
	return g.routeBetween(start, goal, w)
}

func (g *Graph) routeBetween(start, goal Node, w CostWeights) (*Path, error) {
	if start.ID == goal.ID {
		return &Path{Nodes: []int64{start.ID}, Expanded: 1}, nil
	}
	if g.hasTurnRestrictions() {
		return g.routeBetweenRestricted(start, goal, w)
	}

	open := &nodeHeap{}
	heap.Init(open)
	heap.Push(open, &item{node: start.ID, g: 0, f: 0})

	cameFrom := make(map[int64]int64)
	gScore := map[int64]float64{start.ID: 0}
	metersScore := map[int64]float64{start.ID: 0}
	durationScore := map[int64]float64{start.ID: 0}
	closed := make(map[int64]bool)

	// scale is the heuristic lower-bound factor D. Once validated, D > 0, so
	// every weighted cost is > 0 and each node expands at most once.
	scale := w.heuristicScale()
	goalNode := g.nodes[goal.ID]

	expanded := 0
	for open.Len() > 0 {
		cur := heap.Pop(open).(*item)
		if closed[cur.node] {
			continue
		}
		closed[cur.node] = true
		expanded++

		if cur.node == goal.ID {
			p, err := g.reconstructWeighted(cameFrom, start.ID, goal.ID,
				gScore[goal.ID], metersScore[goal.ID], durationScore[goal.ID])
			if err != nil {
				return nil, err
			}
			p.Expanded = expanded
			return p, nil
		}

		from := g.nodes[cur.node]
		for _, e := range g.adj[cur.node] {
			if closed[e.to] {
				continue
			}
			to := g.nodes[e.to]
			dz := to.EleM - from.EleM
			c := weightedEdgeCostForClass(e.cost, dz, e.class, w)
			tent := gScore[cur.node] + c
			if prev, ok := gScore[e.to]; !ok || tent < prev {
				cameFrom[e.to] = cur.node
				gScore[e.to] = tent
				metersScore[e.to] = metersScore[cur.node] + e.cost
				durationScore[e.to] = durationScore[cur.node] +
					edgeDurationSeconds(e.cost, edgeGrade(e.cost, dz, w), defaultGradeDurationModel)
				heur := scale * HaversineMeters(to.Lat, to.Lng, goalNode.Lat, goalNode.Lng)
				heap.Push(open, &item{node: e.to, g: tent, f: tent + heur})
			}
		}
	}

	return nil, ErrNoRoute
}

// reconstructWeighted reverses the cameFrom trail into an ordered node slice
// and builds the Path telemetry: Meters is the authoritative metersScore (the
// sum over the same relaxation sequence that produced the cost), DurationS is
// the grade-aware time accumulated along the same relaxed edges, and
// AscentM/DescentM are raw (pre-deadband, pre-clamp) elevation deltas of the
// actual followed path — telemetry, not the optimized quantity.
func (g *Graph) reconstructWeighted(cameFrom map[int64]int64, start, goal int64, cost, meters, duration float64) (*Path, error) {
	path := []int64{goal}
	for node := goal; node != start; {
		prev, ok := cameFrom[node]
		if !ok {
			return nil, ErrNoRoute
		}
		path = append(path, prev)
		node = prev
	}
	for i, j := 0, len(path)-1; i < j; i, j = i+1, j-1 {
		path[i], path[j] = path[j], path[i]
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

// HaversineMeters is the great-circle distance in meters between two WGS84
// coordinates. It is the ONE haversine implementation in the API: the engine's
// A* heuristic, the region resolver's candidate ordering and the no-coverage
// estimate (api_plans/05) all call it, so no caller copies the formula.
// R matches the earth radius the rest of the package assumes.
func HaversineMeters(lat1, lng1, lat2, lng2 float64) float64 {
	const r = 6371000.0
	phi1 := lat1 * math.Pi / 180
	phi2 := lat2 * math.Pi / 180
	dPhi := (lat2 - lat1) * math.Pi / 180
	dLambda := (lng2 - lng1) * math.Pi / 180
	a := math.Sin(dPhi/2)*math.Sin(dPhi/2) +
		math.Cos(phi1)*math.Cos(phi2)*math.Sin(dLambda/2)*math.Sin(dLambda/2)
	return 2 * r * math.Atan2(math.Sqrt(a), math.Sqrt(1-a))
}

type item struct {
	node int64
	g    float64
	f    float64
}

type nodeHeap []*item

func (h nodeHeap) Len() int            { return len(h) }
func (h nodeHeap) Less(i, j int) bool  { return h[i].f < h[j].f }
func (h nodeHeap) Swap(i, j int)       { h[i], h[j] = h[j], h[i] }
func (h *nodeHeap) Push(x interface{}) { *h = append(*h, x.(*item)) }
func (h *nodeHeap) Pop() interface{} {
	old := *h
	n := len(old)
	x := old[n-1]
	*h = old[:n-1]
	return x
}
