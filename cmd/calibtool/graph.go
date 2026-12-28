package main

import (
	"math"
	"sort"

	"ride-hailing-api/internal/routing"
)

// applyDeadband mirrors routing.deadband/dz handling in weightedEdgeCost.
func applyDeadband(dz, deadbandM float64) float64 {
	if math.Abs(dz) <= deadbandM {
		return 0
	}
	return dz
}

// edgeGrade mirrors routing.weightedEdgeCost's grade: deadband first, then
// dz/meters clamped to [-maxGrade, maxGrade]. It is tested for parity against
// routing.RouteWithWeights in graph_test.go because weightedEdgeCost is not
// exported from internal/routing.
func edgeGrade(dz, meters, deadbandM, maxGrade float64) float64 {
	if meters <= 0 {
		return 0
	}
	g := applyDeadband(dz, deadbandM) / meters
	if g < -maxGrade {
		g = -maxGrade
	}
	if g > maxGrade {
		g = maxGrade
	}
	return g
}

// fillUnknownElevation mirrors the repository's native-graph NULL handling:
// a vertex with no DEM sample inherits the mean of its known neighbours so a
// NULL endpoint never becomes a fabricated cliff against sea level.
func fillUnknownElevation(nodes []routing.Node, edges []routing.Edge, known map[int64]bool) {
	ele := make(map[int64]float64, len(nodes))
	for _, n := range nodes {
		ele[n.ID] = n.EleM
	}
	adj := make(map[int64][]int64, len(edges)*2)
	for _, e := range edges {
		adj[e.Source] = append(adj[e.Source], e.Target)
		adj[e.Target] = append(adj[e.Target], e.Source)
	}
	for i := range nodes {
		if known[nodes[i].ID] {
			continue
		}
		var sum float64
		var n int
		for _, nbID := range adj[nodes[i].ID] {
			if known[nbID] {
				sum += ele[nbID]
				n++
			}
		}
		if n > 0 {
			nodes[i].EleM = sum / float64(n)
		}
	}
}

// buildRegionGraph builds the native routing graph from DB rows, applying the
// shipped elevation coverage gate. Regions below the gate are returned with
// ElevationLive=false and skipped by the loader.
func buildRegionGraph(regionID string, bbox [4]float64, ds string, nodes []routing.Node, edges []graphEdge, known map[int64]bool, minCoverage float64, tags []string) *RegionGraph {
	rg := &RegionGraph{
		RegionID:    regionID,
		BBox:        bbox,
		Datasource:  ds,
		Nodes:       make(map[int64]routing.Node, len(nodes)),
		Edges:       make(map[int64]graphEdge, len(edges)),
		Incident:    make(map[int64][]int64),
		PairEdges:   make(map[[2]int64][]int64),
		VertexCount: len(nodes),
		EdgeCount:   len(edges),
	}

	covered := 0
	for _, n := range nodes {
		if _, ok := rg.Nodes[n.ID]; ok {
			continue
		}
		rg.Nodes[n.ID] = n
		if known[n.ID] {
			covered++
		}
	}
	if len(nodes) > 0 {
		rg.ElevationCoverage = float64(covered) / float64(len(nodes))
	}
	rg.ElevationLive = covered > 0 && rg.ElevationCoverage >= minCoverage

	// Convert the full edge set for display/incidence and validate endpoints
	// exactly as routing.NewGraph does (drop self-loops and non-positive cost).
	validNodes := make(map[int64]bool, len(nodes))
	for _, n := range nodes {
		validNodes[n.ID] = true
	}
	routingEdges := make([]routing.Edge, 0, len(edges))
	validEdges := make([]graphEdge, 0, len(edges))
	for _, e := range edges {
		if !validNodes[e.Source] || !validNodes[e.Target] || e.Source == e.Target || e.Cost <= 0 {
			continue
		}
		routingEdges = append(routingEdges, routing.Edge{Source: e.Source, Target: e.Target, Cost: e.Cost})
		validEdges = append(validEdges, e)
	}
	rg.Edges = make(map[int64]graphEdge, len(validEdges))
	for _, e := range validEdges {
		rg.Edges[e.ID] = e
		rg.Incident[e.Source] = append(rg.Incident[e.Source], e.ID)
		rg.Incident[e.Target] = append(rg.Incident[e.Target], e.ID)
		key := pairKey(e.Source, e.Target)
		rg.PairEdges[key] = append(rg.PairEdges[key], e.ID)
	}
	for id := range rg.Incident {
		sort.Slice(rg.Incident[id], func(i, j int) bool { return rg.Incident[id][i] < rg.Incident[id][j] })
	}
	for key := range rg.PairEdges {
		ids := rg.PairEdges[key]
		sort.Slice(ids, func(i, j int) bool { return ids[i] < ids[j] })
		rg.PairEdges[key] = ids
	}

	// Apply the same unknown-elevation propagation as the native repo when
	// elevation is live, then construct the routing graph instance.
	if rg.ElevationLive {
		fillUnknownElevation(nodes, routingEdges, known)
		for _, n := range nodes {
			rg.Nodes[n.ID] = n
		}
	}
	rg.Graph = routing.NewGraph(nodes, routingEdges)
	rg.ElevationTags = append([]string(nil), tags...)
	sort.Strings(rg.ElevationTags)
	return rg
}

func pairKey(a, b int64) [2]int64 {
	if a < b {
		return [2]int64{a, b}
	}
	return [2]int64{b, a}
}

// SnapResult is the nearest-node result for one fix in one region.
type SnapResult struct {
	RegionID string
	NodeID   int64
	Node     routing.Node
	Distance float64
	OK       bool
}

// snapInRegion snaps one point to a region's graph using the graph grid index.
func (rg *RegionGraph) snapInRegion(lat, lng, toleranceM float64) SnapResult {
	if rg == nil || rg.Graph == nil {
		return SnapResult{}
	}
	n, ok := rg.Graph.NearestNode(lat, lng)
	if !ok {
		return SnapResult{}
	}
	d := routing.HaversineMeters(lat, lng, n.Lat, n.Lng)
	if d > toleranceM {
		return SnapResult{RegionID: rg.RegionID, NodeID: n.ID, Node: n, Distance: d, OK: false}
	}
	return SnapResult{RegionID: rg.RegionID, NodeID: n.ID, Node: n, Distance: d, OK: true}
}

// bestSnap resolves a point across all loaded regions: whichever region yields
// the nearest vertex within the fixed snap tolerance wins; ties break on
// region_id lexical order for determinism.
func bestSnap(regions []*RegionGraph, lat, lng, toleranceM float64) SnapResult {
	var best SnapResult
	for _, rg := range regions {
		s := rg.snapInRegion(lat, lng, toleranceM)
		if !s.OK {
			continue
		}
		if !best.OK || s.Distance < best.Distance ||
			(s.Distance == best.Distance && s.RegionID < best.RegionID) {
			best = s
			best.OK = true
		}
	}
	return best
}

// MatchResult is the edge/grade result for one accepted segment.
type MatchResult struct {
	Status          string // matched, ambiguous, unmatched
	Edge            graphEdge
	AlternateEdgeID *int64
	RawDZ           float64
	EffectiveDZ     float64
	Grade           float64
}

// matchSegment joins one gate-passing segment to the region graph.
//
// Both endpoint fixes are first snapped by the graph's own grid index
// (Graph.NearestNode via the caller's SnapResult). If a stored edge connects the
// two snapped nodes, that edge wins (lowest edge id on parallel edges) and
// match_status is matched. Otherwise each endpoint selects its nearest incident
// edge by point-to-chord distance; if both pick the same edge it is matched,
// and if they pick different edges the segment is ambiguous: it is attributed
// to the edge with the higher chord-coverage share over a fixed 21-point sample
// along the segment (ties go to the lower edge id), and the other edge id is
// recorded as the alternate.
func (rg *RegionGraph) matchSegment(lat1, lng1, lat2, lng2 float64, n1, n2 routing.Node, deadbandM, maxGrade float64) MatchResult {
	if rg == nil || rg.Graph == nil {
		return MatchResult{Status: "unmatched"}
	}
	if n1.ID != n2.ID {
		if ids := rg.PairEdges[pairKey(n1.ID, n2.ID)]; len(ids) > 0 {
			e := rg.Edges[ids[0]]
			raw := n2.EleM - n1.EleM
			eff := applyDeadband(raw, deadbandM)
			return MatchResult{
				Status:      "matched",
				Edge:        e,
				RawDZ:       raw,
				EffectiveDZ: eff,
				Grade:       edgeGrade(raw, e.Cost, deadbandM, maxGrade),
			}
		}
	}

	e1, ok1 := rg.nearestIncidentEdge(n1.ID, lat1, lng1)
	e2, ok2 := rg.nearestIncidentEdge(n2.ID, lat2, lng2)
	if !ok1 || !ok2 {
		return MatchResult{Status: "unmatched"}
	}
	if e1.ID == e2.ID {
		return rg.edgeResult(e1, lat1, lng1, lat2, lng2, "matched", nil, deadbandM, maxGrade)
	}

	// Ambiguous: measure coverage share of each candidate edge over a fixed
	// sample of points along the segment chord.
	share1 := 0
	for i := 0; i < ambiguousSamplePts; i++ {
		t := float64(i) / float64(ambiguousSamplePts-1)
		lat := lat1 + (lat2-lat1)*t
		lng := lng1 + (lng2-lng1)*t
		d1 := rg.distToEdgeM(lat, lng, e1)
		d2 := rg.distToEdgeM(lat, lng, e2)
		switch {
		case d1 < d2:
			share1++
		case d1 > d2:
		case e1.ID < e2.ID:
			share1++
		}
	}
	winner, loser := e1, e2
	if share1*2 < ambiguousSamplePts || (share1*2 == ambiguousSamplePts && e2.ID < e1.ID) {
		winner, loser = e2, e1
	}
	alt := loser.ID
	return rg.edgeResult(winner, lat1, lng1, lat2, lng2, "ambiguous", &alt, deadbandM, maxGrade)
}

func (rg *RegionGraph) edgeResult(e graphEdge, lat1, lng1, lat2, lng2 float64, status string, alt *int64, deadbandM, maxGrade float64) MatchResult {
	src := rg.Nodes[e.Source]
	tgt := rg.Nodes[e.Target]
	// Direction of travel along the edge chord decides the sign of dz. Use the
	// segment vector dot the source->target chord vector in local metres.
	segDx, segDy := localVector(lat1, lng1, lat2, lng2)
	chDx, chDy := localVector(src.Lat, src.Lng, tgt.Lat, tgt.Lng)
	raw := tgt.EleM - src.EleM
	if segDx*chDx+segDy*chDy < 0 {
		raw = src.EleM - tgt.EleM
	}
	eff := applyDeadband(raw, deadbandM)
	return MatchResult{
		Status:          status,
		Edge:            e,
		AlternateEdgeID: alt,
		RawDZ:           raw,
		EffectiveDZ:     eff,
		Grade:           edgeGrade(raw, e.Cost, deadbandM, maxGrade),
	}
}

func (rg *RegionGraph) nearestIncidentEdge(nodeID int64, lat, lng float64) (graphEdge, bool) {
	ids := rg.Incident[nodeID]
	if len(ids) == 0 {
		return graphEdge{}, false
	}
	bestID := ids[0]
	bestD := math.MaxFloat64
	for _, id := range ids {
		e := rg.Edges[id]
		d := rg.distToEdgeM(lat, lng, e)
		if d < bestD || (d == bestD && id < bestID) {
			bestD = d
			bestID = id
		}
	}
	return rg.Edges[bestID], true
}

func (rg *RegionGraph) distToEdgeM(lat, lng float64, e graphEdge) float64 {
	a := rg.Nodes[e.Source]
	b := rg.Nodes[e.Target]
	return pointToSegmentM(lat, lng, a.Lat, a.Lng, b.Lat, b.Lng)
}

// localVector returns east/north metres from (lat1,lng1) to (lat2,lng2) in a
// local equirectangular approximation. It is used only for chord geometry and
// direction tests, never for trip distance.
func localVector(lat1, lng1, lat2, lng2 float64) (dx, dy float64) {
	const r = 6371000.0
	const rad = math.Pi / 180
	cosLat := math.Cos(lat1 * rad)
	dx = (lng2 - lng1) * rad * r * cosLat
	dy = (lat2 - lat1) * rad * r
	return dx, dy
}

// pointToSegmentM returns the distance in metres from p to the chord a-b.
func pointToSegmentM(latP, lngP, latA, lngA, latB, lngB float64) float64 {
	ax, ay := localVector(latP, lngP, latA, lngA)
	bx, by := localVector(latP, lngP, latB, lngB)
	dx, dy := bx-ax, by-ay
	len2 := dx*dx + dy*dy
	if len2 == 0 {
		return math.Hypot(ax, ay)
	}
	t := -(ax*dx + ay*dy) / len2
	if t < 0 {
		t = 0
	}
	if t > 1 {
		t = 1
	}
	px := ax + t*dx
	py := ay + t*dy
	return math.Hypot(px, py)
}
