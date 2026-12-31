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
// road edge. Geometry is the straight Source->Target chord (not road_edges.geom
// full curves). Valid reports whether a snap was found; the zero value is
// invalid.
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
	T                      float64
	OffsetM                float64
	PerpendicularDistanceM float64
}

const earthRadiusM = 6371000.0

// projectOntoEdge projects (lat, lng) onto the straight Source->Target chord
// of e using a local equirectangular metric in meters (R=6371000, cos-scaled
// longitude at the edge midpoint latitude). It returns the clamped chord
// fraction t in [0,1], the projected coordinate (exact endpoints for clamped
// t=0/1), and the point-to-segment distance in meters. Accuracy is well within
// a few centimetres over urban-scale chords; antimeridian crossing is out of
// scope. offset_m is defined as t * edge.Cost (Cost is the routed edge length
// and need not equal the chord length).
func projectOntoEdge(e edgeGeom, lat, lng float64) EdgeSnapResult {
	refLat := (e.srcLat + e.tgtLat) / 2
	mPerDegLat := earthRadiusM * math.Pi / 180
	mPerDegLng := mPerDegLat * math.Cos(refLat*math.Pi/180)

	vx := (e.tgtLng - e.srcLng) * mPerDegLng
	vy := (e.tgtLat - e.srcLat) * mPerDegLat
	wx := (lng - e.srcLng) * mPerDegLng
	wy := (lat - e.srcLat) * mPerDegLat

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

	var projLat, projLng, dist float64
	switch t {
	case 0:
		projLat, projLng = e.srcLat, e.srcLng
		dist = math.Hypot(wx, wy)
	case 1:
		projLat, projLng = e.tgtLat, e.tgtLng
		dist = math.Hypot(wx-vx, wy-vy)
	default:
		projLat = e.srcLat + t*(e.tgtLat-e.srcLat)
		projLng = e.srcLng + t*(e.tgtLng-e.srcLng)
		dist = math.Hypot(wx-t*vx, wy-t*vy)
	}

	return EdgeSnapResult{
		Valid:                  true,
		Lat:                    projLat,
		Lng:                    projLng,
		EdgeID:                 e.id,
		Source:                 e.source,
		Target:                 e.target,
		SourceLat:              e.srcLat,
		SourceLng:              e.srcLng,
		TargetLat:              e.tgtLat,
		TargetLng:              e.tgtLng,
		Cost:                   e.cost,
		T:                      t,
		OffsetM:                t * e.cost,
		PerpendicularDistanceM: dist,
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
		minLat = min(minLat, min(e.srcLat, e.tgtLat))
		maxLat = max(maxLat, max(e.srcLat, e.tgtLat))
		minLng = min(minLng, min(e.srcLng, e.tgtLng))
		maxLng = max(maxLng, max(e.srcLng, e.tgtLng))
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
		rLo := g.edgeRowFor(min(e.srcLat, e.tgtLat))
		rHi := g.edgeRowFor(max(e.srcLat, e.tgtLat))
		cLo := g.edgeColFor(min(e.srcLng, e.tgtLng))
		cHi := g.edgeColFor(max(e.srcLng, e.tgtLng))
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
	if math.IsNaN(s.T) || s.T < 0 || s.T > 1 {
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

// edgeSegmentMetrics evaluates metrics for traversing edge e from chord
// fraction fromT to toT (any direction) with interpolated endpoint elevations.
//
// The deadband and MaxGrade clamp are evaluated ONCE on the full-edge profile
// (e.cost and the directional full-edge dz), never re-evaluated on the used
// sub-segment: splitting an edge into consecutive partial segments must not
// change whether the deadband suppresses a climb or the clamp bounds a grade.
// Cost and duration are the full-edge values prorated by the used geometric
// fraction, while raw ascent/descent stay the used-segment elevation delta
// (direction-aware, pre-deadband/pre-clamp telemetry; the unused portion of the
// edge is never counted). A full edge (fromT=0, toT=1) is bit-for-bit the
// pre-existing full-edge model.
func (g *Graph) edgeSegmentMetrics(e edgeGeom, fromT, toT float64, w CostWeights) segMetrics {
	frac := math.Abs(toT - fromT)
	if frac <= 0 || e.cost <= 0 {
		return segMetrics{}
	}
	zs := g.nodes[e.source].EleM
	zt := g.nodes[e.target].EleM
	fullDz := zt - zs
	// Directional full-edge profile: traversing forward (increasing T) uses
	// fullDz; traversing backward uses its negation.
	dirDz := fullDz
	if toT < fromT {
		dirDz = -fullDz
	}
	grade := edgeGrade(e.cost, dirDz, w)
	m := segMetrics{
		meters:   frac * e.cost,
		cost:     frac * weightedEdgeCost(e.cost, dirDz, w),
		duration: frac * edgeDurationSeconds(e.cost, grade, defaultGradeDurationModel),
	}
	// Raw telemetry is the interpolation delta over the USED segment only,
	// unaffected by deadband/clamp.
	dzUsed := (toT - fromT) * fullDz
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

// RouteEdgeSnapped runs partial-edge A* between two edge snap projections.
// The virtual start sits on from's chord at T; it may traverse the partial
// start edge to either endpoint. The virtual goal sits on to's chord at T and
// is reachable from either endpoint. When start and goal are on the same
// stored edge, the direct partial chord |to.T-from.T| is admitted in both
// directions and compared by weighted cost against the network detour. The
// polyline starts at the snapped start point and ends at the snapped goal
// point; consecutive duplicates are removed. Invalid snaps or a disconnected
// graph return ErrNoRoute.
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
		m := g.edgeSegmentMetrics(fromEdge, from.T, to.T, w)
		poly := appendPolyPoint(nil, Point{Lat: from.Lat, Lng: from.Lng})
		poly = appendPolyPoint(poly, Point{Lat: to.Lat, Lng: to.Lng})
		direct = &Path{
			Meters:    m.meters,
			Cost:      m.cost,
			DurationS: m.duration,
			AscentM:   m.ascent,
			DescentM:  m.descent,
			Polyline:  poly,
		}
		if m.cost == 0 && m.meters == 0 {
			return direct, nil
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
	scale := w.heuristicScale()
	goalPoint := Point{Lat: to.Lat, Lng: to.Lng}

	open := &nodeHeap{}
	heap.Init(open)
	gScore := map[int64]float64{}
	cameFrom := map[int64]snapLink{}
	closed := map[int64]bool{}

	// Multi-source A* seeded with the two virtual-start edges (partial start
	// chord to either endpoint of fromEdge).
	roots := []struct {
		node  int64
		bound float64
	}{
		{node: fromEdge.source, bound: 0},
		{node: fromEdge.target, bound: 1},
	}
	for _, root := range roots {
		m := g.edgeSegmentMetrics(fromEdge, from.T, root.bound, w)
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
			return g.edgeSegmentMetrics(toEdge, 0, to.T, w), true
		case toEdge.target:
			return g.edgeSegmentMetrics(toEdge, 1, to.T, w), true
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
			c := weightedEdgeCost(e.cost, dz, w)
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
	addSeg(&total, g.edgeSegmentMetrics(fromEdge, from.T, startBound, w))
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
	addSeg(&total, g.edgeSegmentMetrics(toEdge, goalBound, to.T, w))

	poly := appendPolyPoint(nil, Point{Lat: from.Lat, Lng: from.Lng})
	for _, id := range chain {
		n := g.nodes[id]
		poly = appendPolyPoint(poly, Point{Lat: n.Lat, Lng: n.Lng})
	}
	poly = appendPolyPoint(poly, Point{Lat: to.Lat, Lng: to.Lng})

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
