package routing

import (
	"container/heap"
	"math"
)

// Point is one WGS84 coordinate of a route polyline.
type Point struct {
	Lat float64
	Lng float64
}

// EdgeSnapResult is the outcome of projecting a pin onto the nearest routable
// road edge. The projection uses the edge's stored road geometry polyline
// (road_edges.geom), not a straight source->target chord. Valid reports
// whether a snap was found; the zero value is invalid.
//
// S is the normalized ARC-LENGTH fraction along the stored geometry polyline:
// S = (arc length from geometry start to the projected foot) / (total geometry
// length), clamped to [0,1]. It replaces the retired chord parameter T;
// OffsetM = S * edge.Cost. The full edge cost stays authoritative in meters;
// partial-edge distances/costs/durations use |toS - fromS|.
type EdgeSnapResult struct {
	Valid                  bool
	Lat                    float64
	Lng                    float64
	EdgeID                 int64
	Source                 int64
	Target                 int64
	SourceLat              float64
	SourceLng              float64
	TargetLat              float64
	TargetLng              float64
	Cost                   float64
	S                      float64
	OffsetM                float64
	PerpendicularDistanceM float64
}

const earthRadiusM = 6371000.0

// projectOntoEdge projects (lat, lng) onto the stored geometry polyline of e
// using the edge's precomputed local equirectangular metric frame (R=6371000,
// cos-scaled longitude at the geometry's reference latitude). Every polyline
// segment is projected with a clamped segment fraction; the nearest foot wins
// (equal-distance ties pick the lower segment index, hence the lower arc
// fraction). The projected coordinate is interpolated back onto that segment
// (exact stored coordinates at segment endpoints), perpendicular distance is
// the point-to-foot local metric distance, and S is the arc-length fraction.
//
// offset_m is defined as S * edge.Cost (Cost is the routed full-edge length
// and need not equal the geometry length). Antimeridian crossing is out of
// scope.
func projectOntoEdge(e edgeGeom, lat, lng float64) EdgeSnapResult {
	qx := (lng - e.originLng) * e.mPerDegLng
	qy := (lat - e.originLat) * e.mPerDegLat

	bestSeg := 0
	bestT := 0.0
	bestDist := math.MaxFloat64
	bestLat, bestLng := e.sourcePoint().Lat, e.sourcePoint().Lng
	found := false

	for i := 0; i+1 < len(e.geometry); i++ {
		a := e.geometry[i]
		b := e.geometry[i+1]
		vx := b.x - a.x
		vy := b.y - a.y
		wx := qx - a.x
		wy := qy - a.y
		len2 := vx*vx + vy*vy
		var t float64
		if len2 > 0 {
			t = (wx*vx + wy*vy) / len2
			if t < 0 {
				t = 0
			} else if t > 1 {
				t = 1
			}
		}
		dist := math.Hypot(wx-t*vx, wy-t*vy)
		if found && dist >= bestDist {
			continue
		}
		var projLat, projLng float64
		switch t {
		case 0:
			projLat, projLng = a.lat, a.lng
		case 1:
			projLat, projLng = b.lat, b.lng
		default:
			projLat = a.lat + t*(b.lat-a.lat)
			projLng = a.lng + t*(b.lng-a.lng)
		}
		found = true
		bestSeg = i
		bestT = t
		bestDist = dist
		bestLat, bestLng = projLat, projLng
	}
	if !found {
		return EdgeSnapResult{}
	}

	arc := 0.0
	if bestSeg+1 < len(e.geometry) {
		a := e.geometry[bestSeg]
		b := e.geometry[bestSeg+1]
		arc = a.cum + bestT*(b.cum-a.cum)
	}
	s := 0.0
	if e.geomLen > 0 {
		s = clamp01(arc / e.geomLen)
	}
	src := e.sourcePoint()
	tgt := e.targetPoint()
	return EdgeSnapResult{
		Valid:                  true,
		Lat:                    bestLat,
		Lng:                    bestLng,
		EdgeID:                 e.id,
		Source:                 e.source,
		Target:                 e.target,
		SourceLat:              src.Lat,
		SourceLng:              src.Lng,
		TargetLat:              tgt.Lat,
		TargetLng:              tgt.Lng,
		Cost:                   e.cost,
		S:                      s,
		OffsetM:                s * e.cost,
		PerpendicularDistanceM: bestDist,
	}
}

// buildEdgeGrid buckets every edge index into a uniform grid over the edge
// bounding boxes. Edge counts per axis follow ceil(sqrt(numEdges)).
func (g *Graph) buildEdgeGrid() {
	n := len(g.edges)
	if n == 0 {
		return
	}
	minLat, minLng := math.Inf(1), math.Inf(1)
	maxLat, maxLng := math.Inf(-1), math.Inf(-1)
	for _, e := range g.edges {
		minLat = min(minLat, e.minLat)
		maxLat = max(maxLat, e.maxLat)
		minLng = min(minLng, e.minLng)
		maxLng = max(maxLng, e.maxLng)
	}
	spanLat := max(maxLat-minLat, minGridSpan)
	spanLng := max(maxLng-minLng, minGridSpan)

	cols := int(math.Ceil(math.Sqrt(float64(n))))
	if cols < 1 {
		cols = 1
	}
	g.edgeGridRows, g.edgeGridCols = cols, cols
	g.edgeGridMinLat, g.edgeGridMinLng = minLat, minLng
	g.edgeGridCellLat = spanLat / float64(cols)
	g.edgeGridCellLng = spanLng / float64(cols)
	g.edgeCells = make([][]int, cols*cols)

	for i, e := range g.edges {
		rLo := g.edgeRowFor(e.minLat)
		rHi := g.edgeRowFor(e.maxLat)
		cLo := g.edgeColFor(e.minLng)
		cHi := g.edgeColFor(e.maxLng)
		for r := rLo; r <= rHi; r++ {
			for c := cLo; c <= cHi; c++ {
				idx := r*g.edgeGridCols + c
				g.edgeCells[idx] = append(g.edgeCells[idx], i)
			}
		}
	}
}

func (g *Graph) edgeRowFor(lat float64) int {
	f := (lat - g.edgeGridMinLat) / g.edgeGridCellLat
	if f <= 0 {
		return 0
	}
	if f >= float64(g.edgeGridRows-1) {
		return g.edgeGridRows - 1
	}
	return int(f)
}

func (g *Graph) edgeColFor(lng float64) int {
	f := (lng - g.edgeGridMinLng) / g.edgeGridCellLng
	if f <= 0 {
		return 0
	}
	if f >= float64(g.edgeGridCols-1) {
		return g.edgeGridCols - 1
	}
	return int(f)
}

// NearestEdge returns the nearest routable road edge projection to the given
// coordinates. Ties break deterministically on (distance, edge_id), with the
// stored graph edge order as the final tie-break for ID-less test edges.
func (g *Graph) NearestEdge(lat, lng float64) (EdgeSnapResult, bool) {
	return g.gridNearestEdge(lat, lng)
}

// scanNearestEdge is the linear reference implementation for the edge index;
// tests and benchmarks cross-check the grid against it.
func (g *Graph) scanNearestEdge(lat, lng float64) (EdgeSnapResult, bool) {
	var best EdgeSnapResult
	bestIdx := -1
	for i, e := range g.edges {
		cand := projectOntoEdge(e, lat, lng)
		if !best.Valid || edgeSnapLess(cand, i, best, bestIdx) {
			best = cand
			bestIdx = i
		}
	}
	return best, best.Valid
}

// edgeSnapTieToleranceM absorbs floating-point noise between geometrically
// identical candidate projections (e.g. the same chord stored in both
// orientations) so the documented (distance, edge_id) tie-break is stable.
const edgeSnapTieToleranceM = 1e-6

func edgeSnapLess(a EdgeSnapResult, aIdx int, b EdgeSnapResult, bIdx int) bool {
	if a.PerpendicularDistanceM < b.PerpendicularDistanceM-edgeSnapTieToleranceM {
		return true
	}
	if b.PerpendicularDistanceM < a.PerpendicularDistanceM-edgeSnapTieToleranceM {
		return false
	}
	if a.EdgeID != b.EdgeID {
		return a.EdgeID < b.EdgeID
	}
	if a.Source != b.Source {
		return a.Source < b.Source
	}
	if a.Target != b.Target {
		return a.Target < b.Target
	}
	return aIdx < bIdx
}

func (g *Graph) gridNearestEdge(lat, lng float64) (EdgeSnapResult, bool) {
	if len(g.edges) == 0 {
		return EdgeSnapResult{}, false
	}
	row := g.edgeRowFor(lat)
	col := g.edgeColFor(lng)

	var best EdgeSnapResult
	bestIdx := -1
	pick := func(i int) {
		cand := projectOntoEdge(g.edges[i], lat, lng)
		if !best.Valid || edgeSnapLess(cand, i, best, bestIdx) {
			best = cand
			bestIdx = i
		}
	}

	for _, i := range g.edgeCells[row*g.edgeGridCols+col] {
		pick(i)
	}

	// Seed the search when the query cell is empty by scanning expanding rings
	// of cells; this keeps correctness for pins outside the network bbox too.
	if !best.Valid {
		maxRing := max(g.edgeGridRows, g.edgeGridCols)
		for ring := 1; ring <= maxRing && !best.Valid; ring++ {
			rLo := max(0, row-ring)
			rHi := min(g.edgeGridRows-1, row+ring)
			cLo := max(0, col-ring)
			cHi := min(g.edgeGridCols-1, col+ring)
			for r := rLo; r <= rHi; r++ {
				for c := cLo; c <= cHi; c++ {
					if r > rLo && r < rHi && c > cLo && c < cHi {
						continue // interior already scanned in a previous ring
					}
					for _, i := range g.edgeCells[r*g.edgeGridCols+c] {
						pick(i)
					}
				}
			}
		}
	}
	if !best.Valid {
		return EdgeSnapResult{}, false
	}

	// Prune to the candidate rectangle that can still contain an edge closer
	// than the best found so far. Add a small margin so the local
	// equirectangular metric and candidateBounds' spherical bound cannot
	// disagree on a boundary cell.
	dLat, dLng := candidateBounds(lat, best.PerpendicularDistanceM*1.000001+2*edgeSnapTieToleranceM)
	rLo := g.edgeRowFor(lat - dLat)
	rHi := g.edgeRowFor(lat + dLat)
	cLo := g.edgeColFor(lng - dLng)
	cHi := g.edgeColFor(lng + dLng)
	for r := rLo; r <= rHi; r++ {
		for c := cLo; c <= cHi; c++ {
			for _, i := range g.edgeCells[r*g.edgeGridCols+c] {
				pick(i)
			}
		}
	}
	return best, true
}

// findSnapEdge resolves a snap to its stored edge via the graph's prebuilt
// (id, source, target) index. It returns the first stored index for duplicate
// triples, matching the previous linear scan's order.
func (g *Graph) findSnapEdge(s EdgeSnapResult) (edgeGeom, int, bool) {
	if !s.Valid {
		return edgeGeom{}, -1, false
	}
	if math.IsNaN(s.S) || s.S < 0 || s.S > 1 {
		return edgeGeom{}, -1, false
	}
	idx, ok := g.edgeByKey[edgeLookupKey{id: s.EdgeID, source: s.Source, target: s.Target}]
	if !ok {
		return edgeGeom{}, -1, false
	}
	return g.edges[idx], idx, true
}

type segMetrics struct {
	meters   float64
	cost     float64
	duration float64
	ascent   float64
	descent  float64
}

// edgeSegmentMetrics evaluates metrics for traversing edge e between
// normalized geometry arc-length fractions fromS and toS (any direction) with
// interpolated endpoint elevations.
//
// The deadband and MaxGrade clamp are evaluated ONCE on the full-edge profile
// (e.cost and the directional full-edge dz), never re-evaluated on the used
// sub-segment: splitting an edge into consecutive partial segments must not
// change whether the deadband suppresses a climb or the clamp bounds a grade.
// Cost and duration are the full-edge values prorated by the used arc-length
// fraction |toS - fromS|, while raw ascent/descent stay the used-segment
// elevation delta (direction-aware, pre-deadband/pre-clamp telemetry; the
// unused portion of the edge is never counted). A full edge (0->1) is
// bit-for-bit the pre-existing full-edge model.
func (g *Graph) edgeSegmentMetrics(e edgeGeom, fromS, toS float64, w CostWeights) segMetrics {
	frac := math.Abs(toS - fromS)
	if frac <= 0 || e.cost <= 0 {
		return segMetrics{}
	}
	zs := g.nodes[e.source].EleM
	zt := g.nodes[e.target].EleM
	fullDz := zt - zs
	// Directional full-edge profile: traversing forward (increasing S) uses
	// fullDz; traversing backward uses its negation.
	dirDz := fullDz
	if toS < fromS {
		dirDz = -fullDz
	}
	grade := edgeGrade(e.cost, dirDz, w)
	m := segMetrics{
		meters:   frac * e.cost,
		cost:     frac * weightedEdgeCostForClass(e.cost, dirDz, e.class, w),
		duration: frac * edgeDurationSeconds(e.cost, grade, defaultGradeDurationModel),
	}
	// Raw telemetry is the interpolation delta over the USED segment only,
	// unaffected by deadband/clamp.
	dzUsed := (toS - fromS) * fullDz
	if dzUsed > 0 {
		m.ascent = dzUsed
	} else if dzUsed < 0 {
		m.descent = -dzUsed
	}
	return m
}

func appendPolyPoint(points []Point, p Point) []Point {
	if len(points) > 0 {
		last := points[len(points)-1]
		if last.Lat == p.Lat && last.Lng == p.Lng {
			return points
		}
	}
	return append(points, p)
}

func addSeg(total *segMetrics, s segMetrics) {
	total.meters += s.meters
	total.cost += s.cost
	total.duration += s.duration
	total.ascent += s.ascent
	total.descent += s.descent
}

// edgeAllowsTravel reports whether moving along e from arc fraction fromS to
// toS respects e's stored direction constraint. A zero-length move (same S)
// traverses no road segment and is always allowed.
func edgeAllowsTravel(e edgeGeom, fromS, toS float64) bool {
	if toS > fromS {
		return allowsDirection(e.oneway, true)
	}
	if toS < fromS {
		return allowsDirection(e.oneway, false)
	}
	return true
}

// RouteEdgeSnapped runs partial-edge A* between two edge snap projections.
// The virtual start sits on from's geometry polyline at arc fraction S; it may
// traverse the partial start edge along the stored geometry toward an endpoint
// ONLY when that travel direction is legal on the edge's stored orientation (a
// forward-only edge seeds only its target endpoint, a reverse-only edge only
// its source endpoint). The virtual goal sits on to's geometry polyline at S
// and is reachable from an endpoint only when the approach direction can
// legally reach the snap along to's orientation. When start and goal are on the
// same stored edge, the direct partial geometry slice between the two S values
// is admitted only when that direction is allowed and is compared by weighted
// cost against the network detour. Snapping and coverage stay
// direction-agnostic. The polyline starts at the snapped start point, follows
// the stored geometry of every partial/full edge traversed, and ends at the
// snapped goal point; consecutive exact duplicates are removed. Invalid snaps
// or a disconnected/unreachable graph return ErrNoRoute.
func (g *Graph) RouteEdgeSnapped(from, to EdgeSnapResult, w CostWeights) (*Path, error) {
	if err := w.Validate(); err != nil {
		w = CostWeights{}
	}
	fromEdge, fromIdx, ok := g.findSnapEdge(from)
	if !ok {
		return nil, ErrNoRoute
	}
	toEdge, toIdx, ok := g.findSnapEdge(to)
	if !ok {
		return nil, ErrNoRoute
	}

	var direct *Path
	if fromIdx == toIdx {
		m := g.edgeSegmentMetrics(fromEdge, from.S, to.S, w)
		if m.cost == 0 && m.meters == 0 {
			// Same projection point: no edge traversal, always allowed.
			poly := appendPolyPoint(nil, Point{Lat: from.Lat, Lng: from.Lng})
			poly = appendPolyPoint(poly, Point{Lat: to.Lat, Lng: to.Lng})
			return &Path{Polyline: poly}, nil
		}
		if edgeAllowsTravel(fromEdge, from.S, to.S) {
			slice := fromEdge.slice(from.S, to.S)
			if len(slice) == 0 {
				slice = []Point{{Lat: from.Lat, Lng: from.Lng}}
			}
			slice[0] = Point{Lat: from.Lat, Lng: from.Lng}
			slice[len(slice)-1] = Point{Lat: to.Lat, Lng: to.Lng}
			var poly []Point
			for _, p := range slice {
				poly = appendPolyPoint(poly, p)
			}
			direct = &Path{
				Meters:    m.meters,
				Cost:      m.cost,
				DurationS: m.duration,
				AscentM:   m.ascent,
				DescentM:  m.descent,
				Polyline:  poly,
			}
		}
	}

	network, err := g.routeBetweenSnaps(fromEdge, toEdge, from, to, w)
	if err != nil {
		if direct != nil {
			return direct, nil
		}
		return nil, err
	}
	if direct != nil && direct.Cost <= network.Cost {
		return direct, nil
	}
	return network, nil
}

type snapLink struct {
	prev      int64
	edgeIndex int
	forward   bool
}

func (g *Graph) routeBetweenSnaps(fromEdge, toEdge edgeGeom, from, to EdgeSnapResult, w CostWeights) (*Path, error) {
	if g.hasTurnRestrictions() {
		return g.routeBetweenSnapsRestricted(fromEdge, toEdge, from, to, w)
	}
	scale := w.heuristicScale()
	goalPoint := Point{Lat: to.Lat, Lng: to.Lng}

	open := &nodeHeap{}
	heap.Init(open)
	gScore := map[int64]float64{}
	cameFrom := map[int64]snapLink{}
	closed := map[int64]bool{}

	// Multi-source A* seeded with the legal virtual-start endpoints (partial
	// start geometry slice from from.S to an endpoint only in a direction the
	// edge allows).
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
		if prev, seen := gScore[root.node]; !seen || m.cost < prev {
			gScore[root.node] = m.cost
			n := g.nodes[root.node]
			heur := scale * HaversineMeters(n.Lat, n.Lng, goalPoint.Lat, goalPoint.Lng)
			heap.Push(open, &item{node: root.node, g: m.cost, f: m.cost + heur})
		}
	}

	partialGoal := func(node int64) (segMetrics, bool) {
		switch node {
		case toEdge.source:
			if !edgeAllowsTravel(toEdge, 0, to.S) {
				return segMetrics{}, false
			}
			return g.edgeSegmentMetrics(toEdge, 0, to.S, w), true
		case toEdge.target:
			if !edgeAllowsTravel(toEdge, 1, to.S) {
				return segMetrics{}, false
			}
			return g.edgeSegmentMetrics(toEdge, 1, to.S, w), true
		default:
			return segMetrics{}, false
		}
	}

	bestTotal := math.Inf(1)
	var bestGoal int64
	found := false
	expanded := 0

	for open.Len() > 0 {
		cur := heap.Pop(open).(*item)
		if closed[cur.node] {
			continue
		}
		if found && cur.f >= bestTotal {
			break
		}
		closed[cur.node] = true
		expanded++

		if m, ok := partialGoal(cur.node); ok {
			if total := cur.g + m.cost; !found || total < bestTotal {
				bestTotal = total
				bestGoal = cur.node
				found = true
			}
		}

		fromNode := g.nodes[cur.node]
		for _, e := range g.adj[cur.node] {
			if closed[e.to] {
				continue
			}
			toNode := g.nodes[e.to]
			dz := toNode.EleM - fromNode.EleM
			c := weightedEdgeCostForClass(e.cost, dz, e.class, w)
			tent := gScore[cur.node] + c
			if prev, ok := gScore[e.to]; !ok || tent < prev {
				gScore[e.to] = tent
				cameFrom[e.to] = snapLink{prev: cur.node, edgeIndex: e.edgeIndex, forward: e.forward}
				heur := scale * HaversineMeters(toNode.Lat, toNode.Lng, goalPoint.Lat, goalPoint.Lng)
				heap.Push(open, &item{node: e.to, g: tent, f: tent + heur})
			}
		}
	}
	if !found {
		return nil, ErrNoRoute
	}

	// Reconstruct the vertex chain from the chosen root to the chosen goal
	// endpoint.
	revChain := []int64{bestGoal}
	for {
		link, ok := cameFrom[revChain[len(revChain)-1]]
		if !ok {
			break
		}
		revChain = append(revChain, link.prev)
	}
	chain := make([]int64, len(revChain))
	for i := range revChain {
		chain[i] = revChain[len(revChain)-1-i]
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
	for i := 1; i < len(chain); i++ {
		link, ok := cameFrom[chain[i]]
		if !ok || link.prev != chain[i-1] {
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
	if bestGoal == toEdge.target {
		goalBound = 1
	}
	addSeg(&total, g.edgeSegmentMetrics(toEdge, goalBound, to.S, w))

	// Stitch the exact stored geometry: snapped start -> partial fromEdge
	// slice to the chosen root endpoint -> every traversed full edge geometry
	// in its actual adjacency orientation -> partial toEdge slice from the
	// chosen goal endpoint -> snapped end. Consecutive exact duplicates are
	// removed; the endpoints are the exact snapped coordinates.
	poly := appendPolyPoint(nil, Point{Lat: from.Lat, Lng: from.Lng})
	startSlice := fromEdge.slice(from.S, startBound)
	if len(startSlice) > 0 {
		startSlice[0] = Point{Lat: from.Lat, Lng: from.Lng}
	}
	for _, p := range startSlice {
		poly = appendPolyPoint(poly, p)
	}
	for i := 1; i < len(chain); i++ {
		link, ok := cameFrom[chain[i]]
		if !ok || link.prev != chain[i-1] {
			return nil, ErrNoRoute
		}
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
