package routing

import (
	"errors"
	"math"
	"testing"
)

func approx(a, b, tol float64) bool { return math.Abs(a-b) <= tol }

// chainGraph is a two-edge chain east along lat 0:
//
//	1 (0,0) --id 10, 1000m--> 2 (0,0.01) --id 20, 1000m--> 3 (0,0.02)
func chainGraph() *Graph {
	return NewGraph(
		[]Node{
			{ID: 1, Lat: 0, Lng: 0},
			{ID: 2, Lat: 0, Lng: 0.01},
			{ID: 3, Lat: 0, Lng: 0.02},
		},
		[]Edge{
			{ID: 10, Source: 1, Target: 2, Cost: 1000},
			{ID: 20, Source: 2, Target: 3, Cost: 1000},
		},
	)
}

func TestNearestEdgeProjectsOntoChord(t *testing.T) {
	g := chainGraph()

	// Mid-edge: fraction 0.5, offset 500, zero perpendicular distance.
	snap, ok := g.NearestEdge(0, 0.005)
	if !ok || !snap.Valid {
		t.Fatal("expected a nearest edge snap")
	}
	if snap.EdgeID != 10 || snap.Source != 1 || snap.Target != 2 {
		t.Fatalf("snap edge = id %d %d->%d, want id 10 1->2", snap.EdgeID, snap.Source, snap.Target)
	}
	if !approx(snap.T, 0.5, 1e-9) {
		t.Errorf("T = %v, want 0.5", snap.T)
	}
	if !approx(snap.Lat, 0, 1e-12) || !approx(snap.Lng, 0.005, 1e-12) {
		t.Errorf("projected = (%v,%v), want (0,0.005)", snap.Lat, snap.Lng)
	}
	if !approx(snap.OffsetM, 500, 1e-6) {
		t.Errorf("OffsetM = %v, want 500", snap.OffsetM)
	}
	if snap.PerpendicularDistanceM > 1e-6 {
		t.Errorf("perpendicular distance = %v, want ~0 on the chord", snap.PerpendicularDistanceM)
	}

	// Off-edge north of the chord: still projects to the chord point; the
	// perpendicular distance is the local-equirectangular ~55.6 m.
	off, ok := g.NearestEdge(0.0005, 0.005)
	if !ok {
		t.Fatal("expected off-edge snap")
	}
	if off.EdgeID != 10 || !approx(off.Lat, 0, 1e-12) || !approx(off.Lng, 0.005, 1e-9) {
		t.Errorf("off-edge projected = id %d (%v,%v), want id 10 (0,0.005)", off.EdgeID, off.Lat, off.Lng)
	}
	if want := 0.0005 * earthRadiusM * math.Pi / 180; !approx(off.PerpendicularDistanceM, want, 0.01) {
		t.Errorf("perpendicular distance = %v, want ~%v", off.PerpendicularDistanceM, want)
	}

	// Beyond the end of the chain clamps to the final endpoint (t = 1 for edge 20).
	clamped, ok := g.NearestEdge(0, 0.021)
	if !ok {
		t.Fatal("expected clamped snap")
	}
	if clamped.EdgeID != 20 || !approx(clamped.T, 1, 1e-12) || !approx(clamped.Lat, 0, 1e-12) || !approx(clamped.Lng, 0.02, 1e-12) {
		t.Errorf("clamped snap = id %d t=%v (%v,%v), want id 20 t=1 at (0,0.02)", clamped.EdgeID, clamped.T, clamped.Lat, clamped.Lng)
	}
	if !approx(clamped.PerpendicularDistanceM, HaversineMeters(0, 0.021, 0, 0.02), 0.5) {
		t.Errorf("clamped distance = %v, want ~%v", clamped.PerpendicularDistanceM, HaversineMeters(0, 0.021, 0, 0.02))
	}

	if _, ok := NewGraph(nil, nil).NearestEdge(0, 0); ok {
		t.Fatal("empty graph must have no nearest edge")
	}
}

func TestNearestEdgeDeterministicTieBreakDistanceThenEdgeID(t *testing.T) {
	// Three duplicate directed edges over the same chord. All tie on distance;
	// the lowest edge_id (3) must win regardless of insertion order.
	nodes := []Node{{ID: 1, Lat: 0, Lng: 0}, {ID: 2, Lat: 0, Lng: 0.01}}
	g := NewGraph(nodes, []Edge{
		{ID: 5, Source: 1, Target: 2, Cost: 1000},
		{ID: 3, Source: 1, Target: 2, Cost: 1000},
		{ID: 7, Source: 2, Target: 1, Cost: 1000},
	})
	for _, lng := range []float64{0.002, 0.005, 0.008} {
		snap, ok := g.NearestEdge(0, lng)
		if !ok {
			t.Fatalf("lng=%v: expected snap", lng)
		}
		if snap.EdgeID != 3 || snap.Source != 1 || snap.Target != 2 {
			t.Fatalf("lng=%v: snap = id %d %d->%d, want id 3 1->2 (distance, edge_id tie-break)",
				lng, snap.EdgeID, snap.Source, snap.Target)
		}
		if !approx(snap.T, lng/0.01, 1e-6) {
			t.Errorf("lng=%v: T=%v, want orientation from source 1", lng, snap.T)
		}
	}
}

func TestNearestEdgeGridMatchesLinearScan(t *testing.T) {
	g := chainGraph()
	// Add a grid graph too (ID-less: deterministic fallback still matches).
	grids := map[string]*Graph{"chain": g, "grid3x3": grid3x3()}
	for name, gr := range grids {
		points := []struct{ lat, lng float64 }{
			{0, 0.005}, {0.0005, 0.005}, {10.05, 10.01}, {10.0, 10.0},
			{-5, -5}, {20, 20}, {0, -1}, {0, 1},
		}
		for i := 0; i < 300; i++ {
			points = append(points, struct{ lat, lng float64 }{
				lat: -0.5 + float64(i%23)*0.05,
				lng: -0.5 + float64(i%29)*0.03,
			})
		}
		for _, p := range points {
			want, wantOK := gr.scanNearestEdge(p.lat, p.lng)
			got, gotOK := gr.gridNearestEdge(p.lat, p.lng)
			if wantOK != gotOK {
				t.Fatalf("%s (%v,%v): ok scan=%v grid=%v", name, p.lat, p.lng, wantOK, gotOK)
			}
			if !wantOK {
				continue
			}
			if want.EdgeID != got.EdgeID || want.Source != got.Source || want.Target != got.Target ||
				!approx(want.T, got.T, 1e-9) || !approx(want.PerpendicularDistanceM, got.PerpendicularDistanceM, 1e-6) ||
				!approx(want.Lat, got.Lat, 1e-12) || !approx(want.Lng, got.Lng, 1e-12) {
				t.Fatalf("%s (%v,%v):\n scan=%+v\n grid=%+v", name, p.lat, p.lng, want, got)
			}
		}
	}
}

func TestFindSnapEdgeIndexMatchesTripleAndFirstDuplicate(t *testing.T) {
	// Duplicate (id, source, target) triples are kept in stored order by
	// NewGraph; the index must resolve to the first occurrence, matching the
	// old linear scan that returned on the first match.
	g := NewGraph(
		[]Node{{ID: 1, Lat: 0, Lng: 0}, {ID: 2, Lat: 0, Lng: 0.01}},
		[]Edge{
			{ID: 7, Source: 1, Target: 2, Cost: 100},
			{ID: 7, Source: 1, Target: 2, Cost: 200},
		},
	)
	snap := EdgeSnapResult{Valid: true, EdgeID: 7, Source: 1, Target: 2, T: 0.5}
	e, idx, ok := g.findSnapEdge(snap)
	if !ok || idx != 0 || e.cost != 100 {
		t.Fatalf("findSnapEdge = (cost %v, idx %d, ok %v), want first duplicate (100, 0, true)", e.cost, idx, ok)
	}

	// Every stored edge resolves by its full triple to the first occurrence.
	firstIdx := map[edgeLookupKey]int{}
	for i, stored := range g.edges {
		key := edgeLookupKey{id: stored.id, source: stored.source, target: stored.target}
		if _, exists := firstIdx[key]; !exists {
			firstIdx[key] = i
		}
	}
	for i, stored := range g.edges {
		got, gotIdx, ok := g.findSnapEdge(EdgeSnapResult{
			Valid: true, EdgeID: stored.id, Source: stored.source, Target: stored.target, T: 0.5,
		})
		wantIdx := firstIdx[edgeLookupKey{id: stored.id, source: stored.source, target: stored.target}]
		if !ok || gotIdx != wantIdx || got.id != stored.id || got.cost != g.edges[wantIdx].cost {
			t.Fatalf("edge %d: findSnapEdge = (cost %v, idx %d, ok %v), want first match at %d", i, got.cost, gotIdx, ok, wantIdx)
		}
	}

	// A snap whose target does not match the stored triple is rejected.
	wrongTarget := snap
	wrongTarget.Target = 99
	if _, _, ok := g.findSnapEdge(wrongTarget); ok {
		t.Fatal("findSnapEdge accepted a mismatched target")
	}
	// Invalid T values stay rejected before lookup.
	badT := snap
	badT.T = math.NaN()
	if _, _, ok := g.findSnapEdge(badT); ok {
		t.Fatal("findSnapEdge accepted NaN T")
	}
}

func TestRouteEdgeSnappedSameEdgeDirectBothDirectionsAndZeroLength(t *testing.T) {
	g := chainGraph()
	from, ok := g.NearestEdge(0, 0.002) // edge 10 t=0.2
	if !ok {
		t.Fatal("no from snap")
	}
	to, ok := g.NearestEdge(0, 0.008) // edge 10 t=0.8
	if !ok {
		t.Fatal("no to snap")
	}

	fwd, err := g.RouteEdgeSnapped(from, to, CostWeights{})
	if err != nil {
		t.Fatalf("forward direct: %v", err)
	}
	if !approx(fwd.Meters, 600, 1e-6) || !approx(fwd.Cost, 600, 1e-6) {
		t.Errorf("forward meters/cost = %v/%v, want 600/600", fwd.Meters, fwd.Cost)
	}
	if !approx(fwd.DurationS, 600.0/11.0, 1e-9) {
		t.Errorf("forward duration = %v, want flat 600/11", fwd.DurationS)
	}
	if len(fwd.Nodes) != 0 {
		t.Errorf("same-edge direct traverses no vertices, got Nodes=%v", fwd.Nodes)
	}
	if len(fwd.Polyline) != 2 || !approx(fwd.Polyline[0].Lng, 0.002, 1e-9) || !approx(fwd.Polyline[1].Lng, 0.008, 1e-9) {
		t.Errorf("forward polyline = %+v, want [snappedStart, snappedEnd]", fwd.Polyline)
	}

	// Reverse direction: same length, oriented geometry.
	rev, err := g.RouteEdgeSnapped(to, from, CostWeights{})
	if err != nil {
		t.Fatalf("reverse direct: %v", err)
	}
	if !approx(rev.Meters, 600, 1e-6) {
		t.Errorf("reverse meters = %v, want 600", rev.Meters)
	}
	if len(rev.Polyline) != 2 || !approx(rev.Polyline[0].Lng, 0.008, 1e-9) || !approx(rev.Polyline[1].Lng, 0.002, 1e-9) {
		t.Errorf("reverse polyline = %+v, want reversed snapped endpoints", rev.Polyline)
	}

	// Same projection point: zero length, one deduped point, no duplicate points.
	zero, err := g.RouteEdgeSnapped(from, from, CostWeights{})
	if err != nil {
		t.Fatalf("zero-length: %v", err)
	}
	if zero.Meters != 0 || zero.Cost != 0 || zero.DurationS != 0 {
		t.Errorf("zero-length metrics = %+v, want all zero", zero)
	}
	if len(zero.Polyline) != 1 {
		t.Errorf("zero-length polyline = %+v, want one deduped point", zero.Polyline)
	}
}

func TestRouteEdgeSnappedSameEdgeDirectComparesAgainstDetour(t *testing.T) {
	// Two parallel edges over the same chord, both routes connect the same
	// vertices 1->2. id 1 is a winding road whose edge cost (2000) is much
	// longer than its straight chord; id 2 is a straighter 1200 m edge. id 1 is
	// chosen by the distance/edge_id snap tie-break; its direct partial cost for
	// t=0.01..0.99 is 1960. The network detour via id 2 + the tiny partial stubs
	// (20+20) = 1240 and must win. Costs stay >= the chord haversine so the
	// straight-line heuristic remains admissible.
	g := NewGraph(
		[]Node{{ID: 1, Lat: 0, Lng: 0}, {ID: 2, Lat: 0, Lng: 0.01}},
		[]Edge{
			{ID: 1, Source: 1, Target: 2, Cost: 2000},
			{ID: 2, Source: 1, Target: 2, Cost: 1200},
		},
	)
	from, _ := g.NearestEdge(0, 0.0001) // edge 1 t=0.01
	to, _ := g.NearestEdge(0, 0.0099)   // edge 1 t=0.99
	if from.EdgeID != 1 || to.EdgeID != 1 {
		t.Fatalf("snap tie-break chose %d/%d, want edge 1", from.EdgeID, to.EdgeID)
	}
	p, err := g.RouteEdgeSnapped(from, to, CostWeights{})
	if err != nil {
		t.Fatalf("detour route: %v", err)
	}
	if !approx(p.Meters, 1240, 1e-6) || !approx(p.Cost, 1240, 1e-6) {
		t.Errorf("meters/cost = %v/%v, want detour 1240", p.Meters, p.Cost)
	}
	if len(p.Nodes) != 2 || p.Nodes[0] != 1 || p.Nodes[1] != 2 {
		t.Errorf("detour nodes = %v, want [1 2]", p.Nodes)
	}
	if len(p.Polyline) < 3 || !approx(p.Polyline[0].Lng, 0.0001, 1e-9) || !approx(p.Polyline[len(p.Polyline)-1].Lng, 0.0099, 1e-9) {
		t.Errorf("detour polyline = %+v, want snapped endpoints through 1,2", p.Polyline)
	}
}

func TestRouteEdgeSnappedMultiEdgeVirtualEndpoints(t *testing.T) {
	g := chainGraph()
	from, _ := g.NearestEdge(0, 0.005) // edge 10 t=0.5
	to, _ := g.NearestEdge(0, 0.015)   // edge 20 t=0.5
	p, err := g.RouteEdgeSnapped(from, to, CostWeights{})
	if err != nil {
		t.Fatalf("multi-edge route: %v", err)
	}
	if !approx(p.Meters, 1000, 1e-6) || !approx(p.Cost, 1000, 1e-6) {
		t.Errorf("meters/cost = %v/%v, want 500 partial + 500 partial = 1000", p.Meters, p.Cost)
	}
	if len(p.Nodes) != 1 || p.Nodes[0] != 2 {
		t.Errorf("nodes = %v, want intermediate vertex [2]", p.Nodes)
	}
	wantPoly := []Point{{0, 0.005}, {0, 0.01}, {0, 0.015}}
	if len(p.Polyline) != len(wantPoly) {
		t.Fatalf("polyline = %+v, want %+v", p.Polyline, wantPoly)
	}
	for i := range wantPoly {
		if !approx(p.Polyline[i].Lat, wantPoly[i].Lat, 1e-12) || !approx(p.Polyline[i].Lng, wantPoly[i].Lng, 1e-9) {
			t.Errorf("polyline[%d] = %+v, want %+v", i, p.Polyline[i], wantPoly[i])
		}
	}
	// Snapped endpoints are never the raw pin connectors (verified by geometry
	// above: first/last points are projections onto the edges).
}

func TestRouteEdgeSnappedFullEdgeMatchesVertexRoute(t *testing.T) {
	nodes := []Node{
		{ID: 1, Lat: 0, Lng: 0, EleM: 10},
		{ID: 2, Lat: 0, Lng: 0.01, EleM: 25},
	}
	edges := []Edge{{ID: 1, Source: 1, Target: 2, Cost: 1000}}
	g := NewGraph(nodes, edges)
	weightsCases := map[string]CostWeights{
		"flat":      {},
		"elevation": {AscentW: 1.5, DescentW: 0.3, MaxGrade: 0.15, DeadbandM: 3},
	}
	for name, w := range weightsCases {
		t.Run(name, func(t *testing.T) {
			start, ok := g.NearestEdge(0, 0)
			if !ok || !approx(start.T, 0, 1e-12) {
				t.Fatalf("start snap = %+v", start)
			}
			end, ok := g.NearestEdge(0, 0.01)
			if !ok || !approx(end.T, 1, 1e-12) {
				t.Fatalf("end snap = %+v", end)
			}
			got, err := g.RouteEdgeSnapped(start, end, w)
			if err != nil {
				t.Fatalf("RouteEdgeSnapped: %v", err)
			}
			want, err := g.RouteWithWeightsIDs(1, 2, w)
			if err != nil {
				t.Fatalf("vertex route: %v", err)
			}
			if !approx(got.Meters, want.Meters, 1e-9) || !approx(got.Cost, want.Cost, 1e-9) ||
				!approx(got.DurationS, want.DurationS, 1e-9) || !approx(got.AscentM, want.AscentM, 1e-9) ||
				!approx(got.DescentM, want.DescentM, 1e-9) {
				t.Errorf("full-edge partial route = %+v, want vertex route %+v", got, want)
			}
		})
	}
}

func TestRouteEdgeSnappedPartialElevationGradeDeadbandAndDuration(t *testing.T) {
	nodes := []Node{
		{ID: 1, Lat: 0, Lng: 0, EleM: 0},
		{ID: 2, Lat: 0, Lng: 0.01, EleM: 20},
	}
	g := NewGraph(nodes, []Edge{{ID: 1, Source: 1, Target: 2, Cost: 1000}})
	from, _ := g.NearestEdge(0, 0.002) // t=0.2
	to, _ := g.NearestEdge(0, 0.008)   // t=0.8
	weights := CostWeights{AscentW: 1.5, DescentW: 0.3, MaxGrade: 0.15, DeadbandM: 3}

	fwd, err := g.RouteEdgeSnapped(from, to, weights)
	if err != nil {
		t.Fatalf("forward: %v", err)
	}
	// Used length 600 m, used dz = 0.6 * 20 = 12 m, grade = 0.02.
	if !approx(fwd.Meters, 600, 1e-6) {
		t.Fatalf("meters=%v want 600", fwd.Meters)
	}
	wantGrade := 0.02
	wantCost := 600 * (1 + 1.5*wantGrade)
	if !approx(fwd.Cost, wantCost, 1e-6) {
		t.Errorf("cost=%v want %v", fwd.Cost, wantCost)
	}
	wantSpeed := 11.0 / (1 + DurationModelKUp*wantGrade)
	if !approx(fwd.DurationS, 600/wantSpeed, 1e-9) {
		t.Errorf("duration=%v want %v", fwd.DurationS, 600/wantSpeed)
	}
	if !approx(fwd.AscentM, 12, 1e-9) || fwd.DescentM != 0 {
		t.Errorf("ascent/descent=%v/%v want 12/0 (raw used-segment delta)", fwd.AscentM, fwd.DescentM)
	}

	rev, err := g.RouteEdgeSnapped(to, from, weights)
	if err != nil {
		t.Fatalf("reverse: %v", err)
	}
	wantRevCost := 600 * (1 + 0.3*(-0.02))
	if !approx(rev.Meters, 600, 1e-6) || !approx(rev.Cost, wantRevCost, 1e-6) {
		t.Errorf("reverse meters/cost=%v/%v want 600/%v", rev.Meters, rev.Cost, wantRevCost)
	}
	if rev.AscentM != 0 || !approx(rev.DescentM, 12, 1e-9) {
		t.Errorf("reverse ascent/descent=%v/%v want 0/12", rev.AscentM, rev.DescentM)
	}
	if !approx(rev.DurationS, 600/11.0, 1e-9) {
		t.Errorf("reverse duration=%v want flat 600/11 (kDown=0 boundary)", rev.DurationS)
	}

	// Elevation OFF (zero weights): flat duration and pure distance cost.
	off, err := g.RouteEdgeSnapped(from, to, CostWeights{})
	if err != nil {
		t.Fatalf("elevation off: %v", err)
	}
	if !approx(off.Cost, 600, 1e-9) || !approx(off.DurationS, 600/11.0, 1e-12) {
		t.Errorf("off cost/duration=%v/%v want 600/%v", off.Cost, off.DurationS, 600/11.0)
	}

	// Deadband is evaluated on the FULL-edge profile, then prorated by the
	// used fraction. The full edge climbs 10 m over 1000 m (above the 3.8 m
	// deadband, grade 0.01), so the 100 m partial segment keeps that grade
	// (cost 100*(1+12*0.01)=112) even though its own 1 m delta alone would be
	// below the deadband. Re-evaluating deadband per partial segment would make
	// a split route cheaper than the full edge.
	smallNodes := []Node{
		{ID: 1, Lat: 0, Lng: 0, EleM: 0},
		{ID: 2, Lat: 0, Lng: 0.01, EleM: 10},
	}
	small := NewGraph(smallNodes, []Edge{{ID: 1, Source: 1, Target: 2, Cost: 1000}})
	sFrom, _ := small.NearestEdge(0, 0.001) // t=0.1
	sTo, _ := small.NearestEdge(0, 0.002)   // t=0.2 (100 m, dz=1)
	dead, err := small.RouteEdgeSnapped(sFrom, sTo, CostWeights{AscentW: 12, DescentW: 0.3, MaxGrade: 0.15, DeadbandM: 3.8})
	if err != nil {
		t.Fatalf("deadband route: %v", err)
	}
	if want := 100 * (1 + 12*(10.0/1000.0)); !approx(dead.Cost, want, 1e-9) {
		t.Errorf("deadband partial cost=%v want %v (full-edge grade 0.01 prorated over 100 m)", dead.Cost, want)
	}
	if !approx(dead.AscentM, 1, 1e-9) || dead.DescentM != 0 {
		t.Errorf("deadband partial ascent/descent=%v/%v want raw used-segment delta 1/0", dead.AscentM, dead.DescentM)
	}

	// MaxGrade clamp uses the same full-edge profile, then prorates.
	steepNodes := []Node{
		{ID: 1, Lat: 0, Lng: 0, EleM: 0},
		{ID: 2, Lat: 0, Lng: 0.01, EleM: 300},
	}
	steep := NewGraph(steepNodes, []Edge{{ID: 1, Source: 1, Target: 2, Cost: 1000}})
	stFrom, _ := steep.NearestEdge(0, 0.001)
	stTo, _ := steep.NearestEdge(0, 0.002)
	clamped, err := steep.RouteEdgeSnapped(stFrom, stTo, CostWeights{AscentW: 2, DescentW: 0, MaxGrade: 0.15, DeadbandM: 0})
	if err != nil {
		t.Fatalf("max-grade route: %v", err)
	}
	if want := 100 * (1 + 2*0.15); !approx(clamped.Cost, want, 1e-9) {
		t.Errorf("max-grade cost=%v want %v", clamped.Cost, want)
	}
}

func TestRouteEdgeSnappedPartialElevationSplitParityWithFullEdge(t *testing.T) {
	cases := []struct {
		name     string
		eleStart float64
		eleEnd   float64
		fromT    float64
		midT     float64
		toT      float64
		weights  CostWeights
		wantCost float64
		hasWant  bool
		wantDur  float64
		hasWantD bool
		wantAsc  float64
		wantDesc float64
	}{
		{
			name: "uphill_above_deadband", eleStart: 0, eleEnd: 20,
			fromT: 0, midT: 0.4, toT: 1,
			weights:  CostWeights{AscentW: 1.5, DescentW: 0.3, MaxGrade: 0.15, DeadbandM: 3},
			wantCost: 1000 * (1 + 1.5*0.02), hasWant: true,
			wantAsc: 20,
		},
		{
			// Full-edge dz=5 m is above the 3.8 m deadband (grade 0.005);
			// each half is only 2.5 m. Per-segment deadband would suppress both
			// halves and make the split 1000 instead of the full 1060.
			name: "deadband_split_trap", eleStart: 0, eleEnd: 5,
			fromT: 0, midT: 0.5, toT: 1,
			weights:  CostWeights{AscentW: 12, DescentW: 0.3, MaxGrade: 0.15, DeadbandM: 3.8},
			wantCost: 1000 * (1 + 12*0.005), hasWant: true,
			wantAsc: 5,
		},
		{
			name: "downhill_reverse", eleStart: 0, eleEnd: 20,
			fromT: 1, midT: 0.4, toT: 0,
			weights:  CostWeights{AscentW: 1.5, DescentW: 0.3, MaxGrade: 0.15, DeadbandM: 3},
			wantCost: 1000 * (1 + 0.3*(-0.02)), hasWant: true,
			wantDur: 1000 / 11.0, hasWantD: true,
			wantDesc: 20,
		},
		{
			name: "max_grade_clamp", eleStart: 0, eleEnd: 300,
			fromT: 0, midT: 0.25, toT: 1,
			weights:  CostWeights{AscentW: 2, DescentW: 0.3, MaxGrade: 0.15, DeadbandM: 0},
			wantCost: 1000 * (1 + 2*0.15), hasWant: true,
			wantAsc: 300,
		},
		{
			name: "below_deadband_full_edge", eleStart: 0, eleEnd: 3,
			fromT: 0, midT: 0.5, toT: 1,
			weights:  CostWeights{AscentW: 12, DescentW: 0.3, MaxGrade: 0.15, DeadbandM: 3.8},
			wantCost: 1000, hasWant: true,
			wantDur: 1000 / 11.0, hasWantD: true,
			wantAsc: 3,
		},
		{
			name: "elevation_off", eleStart: 0, eleEnd: 20,
			fromT: 0, midT: 0.3, toT: 1,
			weights:  CostWeights{},
			wantCost: 1000, hasWant: true,
			wantDur: 1000 / 11.0, hasWantD: true,
			wantAsc: 20,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			g := NewGraph(
				[]Node{
					{ID: 1, Lat: 0, Lng: 0, EleM: tc.eleStart},
					{ID: 2, Lat: 0, Lng: 0.01, EleM: tc.eleEnd},
				},
				[]Edge{{ID: 1, Source: 1, Target: 2, Cost: 1000}},
			)
			snapAt := func(frac float64) EdgeSnapResult {
				return projectOntoEdge(g.edges[0], 0, frac*0.01)
			}
			start, mid, end := snapAt(tc.fromT), snapAt(tc.midT), snapAt(tc.toT)

			full, err := g.RouteEdgeSnapped(start, end, tc.weights)
			if err != nil {
				t.Fatalf("full route: %v", err)
			}
			legA, err := g.RouteEdgeSnapped(start, mid, tc.weights)
			if err != nil {
				t.Fatalf("leg A: %v", err)
			}
			legB, err := g.RouteEdgeSnapped(mid, end, tc.weights)
			if err != nil {
				t.Fatalf("leg B: %v", err)
			}

			if tc.hasWant && !approx(full.Cost, tc.wantCost, 1e-9) {
				t.Errorf("full cost=%v want %v", full.Cost, tc.wantCost)
			}
			if tc.hasWantD && !approx(full.DurationS, tc.wantDur, 1e-9) {
				t.Errorf("full duration=%v want %v", full.DurationS, tc.wantDur)
			}
			if !approx(full.AscentM, tc.wantAsc, 1e-9) || !approx(full.DescentM, tc.wantDesc, 1e-9) {
				t.Errorf("full ascent/descent=%v/%v want %v/%v", full.AscentM, full.DescentM, tc.wantAsc, tc.wantDesc)
			}

			splitMeters := legA.Meters + legB.Meters
			splitCost := legA.Cost + legB.Cost
			splitDur := legA.DurationS + legB.DurationS
			splitAsc := legA.AscentM + legB.AscentM
			splitDesc := legA.DescentM + legB.DescentM
			if !approx(splitMeters, full.Meters, 1e-9) {
				t.Errorf("split meters=%v want full %v", splitMeters, full.Meters)
			}
			if !approx(splitCost, full.Cost, 1e-9) {
				t.Errorf("split cost=%v want full %v (partial segments must use the full-edge profile)", splitCost, full.Cost)
			}
			if !approx(splitDur, full.DurationS, 1e-9) {
				t.Errorf("split duration=%v want full %v", splitDur, full.DurationS)
			}
			if !approx(splitAsc, full.AscentM, 1e-9) || !approx(splitDesc, full.DescentM, 1e-9) {
				t.Errorf("split ascent/descent=%v/%v want full %v/%v", splitAsc, splitDesc, full.AscentM, full.DescentM)
			}
		})
	}
}

func TestRouteEdgeSnappedNoRouteAndInvalidSnap(t *testing.T) {
	g := NewGraph(
		[]Node{
			{ID: 1, Lat: 0, Lng: 0},
			{ID: 2, Lat: 0, Lng: 0.01},
			{ID: 3, Lat: 1, Lng: 0},
			{ID: 4, Lat: 1, Lng: 0.01},
		},
		[]Edge{
			{ID: 1, Source: 1, Target: 2, Cost: 1000},
			{ID: 2, Source: 3, Target: 4, Cost: 1000},
		},
	)
	from, _ := g.NearestEdge(0, 0.005)
	to, _ := g.NearestEdge(1, 0.005)
	if _, err := g.RouteEdgeSnapped(from, to, CostWeights{}); !errors.Is(err, ErrNoRoute) {
		t.Fatalf("disconnected snapped edges err=%v, want ErrNoRoute", err)
	}
	if _, err := g.RouteEdgeSnapped(EdgeSnapResult{}, from, CostWeights{}); !errors.Is(err, ErrNoRoute) {
		t.Fatalf("invalid snap err=%v, want ErrNoRoute", err)
	}
	bad := from
	bad.T = 1.5
	if _, err := g.RouteEdgeSnapped(bad, to, CostWeights{}); !errors.Is(err, ErrNoRoute) {
		t.Fatalf("out-of-range T err=%v, want ErrNoRoute", err)
	}

	// Invalid weights fall back to flat routing (no error/panic).
	valid, _ := g.NearestEdge(0, 0.002)
	validTo, _ := g.NearestEdge(0, 0.008)
	flat, err := g.RouteEdgeSnapped(valid, validTo, CostWeights{DescentW: 10, MaxGrade: 0.15})
	if err != nil {
		t.Fatalf("invalid weights: %v", err)
	}
	if !approx(flat.Meters, 600, 1e-6) || !approx(flat.Cost, 600, 1e-6) {
		t.Errorf("invalid-weight route meters/cost=%v/%v, want flat 600", flat.Meters, flat.Cost)
	}
}
