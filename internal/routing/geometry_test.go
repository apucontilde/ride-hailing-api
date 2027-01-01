package routing

import (
	"math"
	"testing"
)

func curvedTestGraph() *Graph {
	return NewGraph(
		[]Node{
			{ID: 1, Lat: 0, Lng: 0},
			{ID: 2, Lat: 0, Lng: 0.03},
		},
		[]Edge{{
			ID:     7,
			Source: 1,
			Target: 2,
			Cost:   5000,
			Geometry: []Point{
				{Lat: 0, Lng: 0},
				{Lat: 0.01, Lng: 0.01},
				{Lat: 0, Lng: 0.03},
			},
		}},
	)
}

func TestCurvedEdgeProjectsOntoStoredGeometryNotChord(t *testing.T) {
	g := curvedTestGraph()
	e := g.edges[0]
	if e.geomLen <= 0 {
		t.Fatal("curved fixture must have positive geometry length")
	}

	// Pin on the first curved segment (the diagonal 0,0 -> 0.01,0.01). The
	// retired chord would project it onto lng=0 at lat 0.005 (~556 m away).
	snap, ok := g.NearestEdge(0.005, 0.005)
	if !ok || !snap.Valid {
		t.Fatal("expected a curved-edge snap")
	}
	if snap.EdgeID != 7 || snap.Source != 1 || snap.Target != 2 {
		t.Fatalf("snap edge = id %d %d->%d, want id 7 1->2", snap.EdgeID, snap.Source, snap.Target)
	}
	if !approx(snap.Lat, 0.005, 1e-9) || !approx(snap.Lng, 0.005, 1e-9) {
		t.Errorf("projected = (%v,%v), want geometry foot (0.005,0.005)", snap.Lat, snap.Lng)
	}
	if snap.PerpendicularDistanceM > 0.01 {
		t.Errorf("perpendicular distance = %v m, want ~0 on stored geometry", snap.PerpendicularDistanceM)
	}
	wantS := (0.5 * e.geometry[1].cum) / e.geomLen
	if !approx(snap.S, wantS, 1e-9) {
		t.Errorf("S = %v, want arc-length fraction %v", snap.S, wantS)
	}
	chordFraction := 0.005 / 0.03
	if math.Abs(snap.S-chordFraction) < 0.02 {
		t.Errorf("S = %v unexpectedly close to retired chord fraction %v", snap.S, chordFraction)
	}
	if !approx(snap.OffsetM, snap.S*5000, 1e-6) {
		t.Errorf("OffsetM = %v, want S*cost %v", snap.OffsetM, snap.S*5000)
	}

	// Pin at the bend vertex projects exactly to that stored vertex.
	bend, ok := g.NearestEdge(0.01, 0.01)
	if !ok {
		t.Fatal("expected bend snap")
	}
	if !approx(bend.Lat, 0.01, 1e-12) || !approx(bend.Lng, 0.01, 1e-12) {
		t.Errorf("bend projected = (%v,%v), want (0.01,0.01)", bend.Lat, bend.Lng)
	}
	wantBendS := e.geometry[1].cum / e.geomLen
	if !approx(bend.S, wantBendS, 1e-9) {
		t.Errorf("bend S = %v, want %v", bend.S, wantBendS)
	}
	if bend.PerpendicularDistanceM > 1e-6 {
		t.Errorf("bend distance = %v, want 0", bend.PerpendicularDistanceM)
	}

	// Clamped endpoint projections: beyond the start and beyond the end.
	start, ok := g.NearestEdge(-0.01, -0.01)
	if !ok {
		t.Fatal("expected start-clamped snap")
	}
	if start.S != 0 || start.Lat != 0 || start.Lng != 0 {
		t.Errorf("start-clamped snap = S %v (%v,%v), want S=0 at source (0,0)", start.S, start.Lat, start.Lng)
	}
	end, ok := g.NearestEdge(0, 0.04)
	if !ok {
		t.Fatal("expected end-clamped snap")
	}
	if end.S != 1 || end.Lat != 0 || end.Lng != 0.03 {
		t.Errorf("end-clamped snap = S %v (%v,%v), want S=1 at target (0,0.03)", end.S, end.Lat, end.Lng)
	}
}

func TestCurvedEdgePerpendicularDistanceMatchesSegmentMetric(t *testing.T) {
	g := curvedTestGraph()
	e := g.edges[0]
	pinLat, pinLng := 0.006, 0.004

	// Independent local-metric distance from the pin to the first segment
	// using the same R=6371000 / reference-latitude convention.
	refLat := (e.minLat + e.maxLat) / 2
	mPerDegLat := earthRadiusM * math.Pi / 180
	mPerDegLng := mPerDegLat * math.Cos(refLat*math.Pi/180)
	ox, oy := 0.0, 0.0
	ax, ay := (0.0-ox)*mPerDegLng, (0.0-oy)*mPerDegLat
	bx, by := (0.01-ox)*mPerDegLng, (0.01-oy)*mPerDegLat
	px, py := (pinLng-ox)*mPerDegLng, (pinLat-oy)*mPerDegLat
	vx, vy := bx-ax, by-ay
	wx, wy := px-ax, py-ay
	tt := (wx*vx + wy*vy) / (vx*vx + vy*vy)
	wantDist := math.Hypot(wx-tt*vx, wy-tt*vy)

	snap, ok := g.NearestEdge(pinLat, pinLng)
	if !ok {
		t.Fatal("expected snap")
	}
	if !approx(snap.PerpendicularDistanceM, wantDist, 1e-6) {
		t.Errorf("PerpendicularDistanceM = %v, want local segment distance %v", snap.PerpendicularDistanceM, wantDist)
	}
	// The pin is symmetric about the 45-degree first segment, so its clipped
	// foot is (0.005, 0.005) and its local distance is the segment distance.
	if !approx(snap.Lat, 0.005, 1e-9) || !approx(snap.Lng, 0.005, 1e-9) {
		t.Errorf("projected = (%v,%v), want foot (0.005,0.005)", snap.Lat, snap.Lng)
	}
}

func TestNewGraphNormalizesReverseGeometryAndDuplicates(t *testing.T) {
	src := Node{ID: 1, Lat: 0, Lng: 0}
	tgt := Node{ID: 2, Lat: 0, Lng: 0.03}
	p0 := Point{Lat: src.Lat, Lng: src.Lng}
	p1 := Point{Lat: 0.01, Lng: 0.01}
	p2 := Point{Lat: tgt.Lat, Lng: tgt.Lng}

	// Consecutive duplicates and an unusable non-finite interior point are
	// dropped; reverse orientation is normalized to source->target.
	g := NewGraph(
		[]Node{src, tgt},
		[]Edge{{
			ID: 9, Source: 1, Target: 2, Cost: 5000,
			Geometry: []Point{p2, p2, {Lat: math.NaN(), Lng: 0}, p1, p1, p0},
		}},
	)
	e := g.edges[0]
	if len(e.geometry) != 3 {
		t.Fatalf("normalized geometry has %d points, want 3: %+v", len(e.geometry), e.geometry)
	}
	if e.sourcePoint() != p0 || e.targetPoint() != p2 {
		t.Errorf("normalized endpoints = %+v -> %+v, want source %+v -> target %+v", e.sourcePoint(), e.targetPoint(), p0, p2)
	}
	if !approx(e.geometry[1].lat, p1.Lat, 1e-12) || !approx(e.geometry[1].lng, p1.Lng, 1e-12) {
		t.Errorf("middle point = (%v,%v), want (%v,%v)", e.geometry[1].lat, e.geometry[1].lng, p1.Lat, p1.Lng)
	}

	// The reversed input produces the same snap as the forward fixture.
	fwd := curvedTestGraph()
	want, _ := fwd.NearestEdge(0.005, 0.005)
	got, _ := g.NearestEdge(0.005, 0.005)
	if !approx(got.S, want.S, 1e-9) || !approx(got.Lat, want.Lat, 1e-12) || !approx(got.Lng, want.Lng, 1e-12) {
		t.Errorf("reverse-normalized snap = %+v, want %+v", got, want)
	}
}

func TestGridMatchesLinearScanOnCurvedAndConcaveGraph(t *testing.T) {
	// Edge 1 is a concave U from node 1 to node 2; edge 2 is a bent edge from
	// node 2 to node 3. The U bbox spans the whole cavity, which must not
	// disturb grid/linear parity or projection onto the stored geometry.
	g := NewGraph(
		[]Node{
			{ID: 1, Lat: 9.93, Lng: -84.08},
			{ID: 2, Lat: 9.93, Lng: -84.07},
			{ID: 3, Lat: 9.93, Lng: -84.06},
		},
		[]Edge{
			{
				ID: 1, Source: 1, Target: 2, Cost: 4000,
				Geometry: []Point{
					{Lat: 9.93, Lng: -84.08},
					{Lat: 9.94, Lng: -84.08},
					{Lat: 9.94, Lng: -84.07},
					{Lat: 9.93, Lng: -84.07},
				},
			},
			{
				ID: 2, Source: 2, Target: 3, Cost: 2000,
				Geometry: []Point{
					{Lat: 9.93, Lng: -84.07},
					{Lat: 9.935, Lng: -84.065},
					{Lat: 9.93, Lng: -84.06},
				},
			},
		},
	)

	// A pin near the top-left U arm snaps to that arm (~55 m), not the retired
	// bottom chord (~1 km away).
	arm, ok := g.NearestEdge(9.9395, -84.0795)
	if !ok || arm.EdgeID != 1 {
		t.Fatalf("U-arm snap = %+v ok=%v, want edge 1", arm, ok)
	}
	if arm.PerpendicularDistanceM > 150 {
		t.Errorf("U-arm distance = %v m, want the nearby stored arm (~55 m), not the chord", arm.PerpendicularDistanceM)
	}

	points := []struct{ lat, lng float64 }{
		{9.935, -84.075}, // inside the U cavity
		{9.9395, -84.0795},
		{9.93, -84.07}, // shared vertex
		{9.9325, -84.065},
		{9.95, -84.07}, // above the bbox
		{8.0, -84.0},   // far outside / clamped cell
		{10.1, -83.9},
	}
	for i := 0; i < 400; i++ {
		points = append(points, struct{ lat, lng float64 }{
			lat: 9.925 + float64(i%31)*0.001,
			lng: -84.085 + float64(i%37)*0.0008,
		})
	}
	for _, p := range points {
		want, wantOK := g.scanNearestEdge(p.lat, p.lng)
		got, gotOK := g.gridNearestEdge(p.lat, p.lng)
		if wantOK != gotOK {
			t.Fatalf("(%v,%v): ok scan=%v grid=%v", p.lat, p.lng, wantOK, gotOK)
		}
		if !wantOK {
			continue
		}
		if want.EdgeID != got.EdgeID || want.Source != got.Source || want.Target != got.Target ||
			!approx(want.S, got.S, 1e-9) ||
			!approx(want.PerpendicularDistanceM, got.PerpendicularDistanceM, 1e-6) ||
			!approx(want.Lat, got.Lat, 1e-12) || !approx(want.Lng, got.Lng, 1e-12) {
			t.Fatalf("(%v,%v):\n scan=%+v\n grid=%+v", p.lat, p.lng, want, got)
		}
	}
}

func TestCurvedEdgeWithinEdgeTiePicksLowerSegmentIndex(t *testing.T) {
	// Symmetric V: both arms are equidistant from the pin inside the V, with
	// different feet. The lower segment index (first arm, lower arc fraction)
	// must win deterministically.
	p0 := Point{Lat: 1.0, Lng: 0.0}
	p1 := Point{Lat: 0.0, Lng: 0.01}
	p2 := Point{Lat: 1.0, Lng: 0.02}
	g := NewGraph(
		[]Node{{ID: 1, Lat: p0.Lat, Lng: p0.Lng}, {ID: 2, Lat: p2.Lat, Lng: p2.Lng}},
		[]Edge{{ID: 5, Source: 1, Target: 2, Cost: 5000, Geometry: []Point{p0, p1, p2}}},
	)
	snap, ok := g.NearestEdge(0.5, 0.01)
	if !ok {
		t.Fatal("expected V snap")
	}
	if snap.Lng >= 0.01 {
		t.Errorf("tie chose lng=%v; want the lower segment index foot on the first arm (lng<0.01)", snap.Lng)
	}
	if snap.S >= 0.5 {
		t.Errorf("tie chose S=%v; want the lower arc fraction of the first arm", snap.S)
	}
}

func TestEdgeSliceExactInteriorVerticesAndReverse(t *testing.T) {
	g := curvedTestGraph()
	e := g.edges[0]
	pts := []Point{{Lat: 0, Lng: 0}, {Lat: 0.01, Lng: 0.01}, {Lat: 0, Lng: 0.03}}

	full := e.slice(0, 1)
	if len(full) != len(pts) {
		t.Fatalf("full slice = %+v, want stored polyline %+v", full, pts)
	}
	for i := range pts {
		if full[i] != pts[i] {
			t.Errorf("full slice[%d] = %+v, want %+v", i, full[i], pts[i])
		}
	}
	revFull := e.slice(1, 0)
	if len(revFull) != len(pts) {
		t.Fatalf("reverse full slice = %+v, want reversed stored polyline", revFull)
	}
	for i := range pts {
		if revFull[i] != pts[len(pts)-1-i] {
			t.Errorf("reverse full slice[%d] = %+v, want %+v", i, revFull[i], pts[len(pts)-1-i])
		}
	}

	bendS := e.geometry[1].cum / e.geomLen
	toBend := e.slice(0.1, bendS)
	wantStart := e.pointAtS(0.1)
	if toBend[0] != wantStart {
		t.Errorf("slice start = %+v, want exact interpolated start %+v", toBend[0], wantStart)
	}
	if toBend[len(toBend)-1] != pts[1] {
		t.Errorf("slice end at bend S = %+v, want exact stored bend %+v", toBend[len(toBend)-1], pts[1])
	}
	for _, p := range toBend {
		if p == pts[2] {
			t.Errorf("slice 0.1->bend unexpectedly included the endpoint beyond it: %+v", toBend)
		}
	}

	start, end := e.pointAtS(0.1), e.pointAtS(0.9)
	mid := e.slice(0.1, 0.9)
	if mid[0] != start || mid[len(mid)-1] != end {
		t.Errorf("partial slice endpoints = %+v/%+v, want %+v/%+v", mid[0], mid[len(mid)-1], start, end)
	}
	if len(mid) != 3 || mid[1] != pts[1] {
		t.Errorf("partial slice 0.1->0.9 = %+v, want interpolated ends with stored bend between", mid)
	}
	back := e.slice(0.9, 0.1)
	if len(back) != len(mid) {
		t.Fatalf("reverse partial slice = %+v, want reverse of %+v", back, mid)
	}
	for i := range mid {
		if back[i] != mid[len(mid)-1-i] {
			t.Errorf("reverse slice[%d] = %+v, want %+v", i, back[i], mid[len(mid)-1-i])
		}
	}
	if same := e.slice(0.5, 0.5); len(same) != 1 || same[0] != e.pointAtS(0.5) {
		t.Errorf("zero-width slice = %+v, want one exact point", same)
	}
}

func TestRouteEdgeSnappedCurvedSameEdgeSlicesAndReverse(t *testing.T) {
	g := NewGraph(
		[]Node{
			{ID: 1, Lat: 9.93, Lng: -84.08},
			{ID: 2, Lat: 9.93, Lng: -84.07},
		},
		[]Edge{{
			ID: 1, Source: 1, Target: 2, Cost: 2000,
			Geometry: []Point{
				{Lat: 9.93, Lng: -84.08},
				{Lat: 9.935, Lng: -84.075},
				{Lat: 9.93, Lng: -84.07},
			},
		}},
	)
	e := g.edges[0]
	// Segment midpoints: first segment is from -> ... and second ... -> to.
	fromPinLat, fromPinLng := (9.93+9.935)/2, (-84.08+-84.075)/2
	toPinLat, toPinLng := (9.935+9.93)/2, (-84.075+-84.07)/2
	fromSnap := projectOntoEdge(e, fromPinLat, fromPinLng)
	toSnap := projectOntoEdge(e, toPinLat, toPinLng)
	if fromSnap.EdgeID != 1 || toSnap.EdgeID != 1 {
		t.Fatalf("snaps = %+v / %+v, want edge 1", fromSnap, toSnap)
	}
	wantFromS := 0.5 * e.geometry[1].cum / e.geomLen
	wantToS := (e.geometry[1].cum + 0.5*(e.geomLen-e.geometry[1].cum)) / e.geomLen
	if !approx(fromSnap.S, wantFromS, 1e-9) || !approx(toSnap.S, wantToS, 1e-9) {
		t.Fatalf("S from/to = %v/%v, want %v/%v", fromSnap.S, toSnap.S, wantFromS, wantToS)
	}

	fwd, err := g.RouteEdgeSnapped(fromSnap, toSnap, CostWeights{})
	if err != nil {
		t.Fatalf("forward curved direct: %v", err)
	}
	if !approx(fwd.Meters, (toSnap.S-fromSnap.S)*2000, 1e-6) ||
		!approx(fwd.Cost, (toSnap.S-fromSnap.S)*2000, 1e-6) {
		t.Errorf("meters/cost = %v/%v, want arc-length prorated %v", fwd.Meters, fwd.Cost, (toSnap.S-fromSnap.S)*2000)
	}
	if !approx(fwd.DurationS, (toSnap.S-fromSnap.S)*2000/11.0, 1e-9) {
		t.Errorf("duration = %v, want flat arc prorated", fwd.DurationS)
	}
	wantPoly := []Point{
		{Lat: fromSnap.Lat, Lng: fromSnap.Lng},
		{Lat: 9.935, Lng: -84.075},
		{Lat: toSnap.Lat, Lng: toSnap.Lng},
	}
	if len(fwd.Polyline) != len(wantPoly) {
		t.Fatalf("forward polyline = %+v, want %+v", fwd.Polyline, wantPoly)
	}
	for i := range wantPoly {
		if !approx(fwd.Polyline[i].Lat, wantPoly[i].Lat, 1e-9) || !approx(fwd.Polyline[i].Lng, wantPoly[i].Lng, 1e-9) {
			t.Errorf("forward polyline[%d] = %+v, want %+v", i, fwd.Polyline[i], wantPoly[i])
		}
	}

	rev, err := g.RouteEdgeSnapped(toSnap, fromSnap, CostWeights{})
	if err != nil {
		t.Fatalf("reverse curved direct: %v", err)
	}
	if !approx(rev.Meters, fwd.Meters, 1e-6) {
		t.Errorf("reverse meters = %v, want %v", rev.Meters, fwd.Meters)
	}
	if len(rev.Polyline) != len(fwd.Polyline) {
		t.Fatalf("reverse polyline = %+v, want reverse of forward", rev.Polyline)
	}
	for i := range fwd.Polyline {
		want := fwd.Polyline[len(fwd.Polyline)-1-i]
		if !approx(rev.Polyline[i].Lat, want.Lat, 1e-9) || !approx(rev.Polyline[i].Lng, want.Lng, 1e-9) {
			t.Errorf("reverse polyline[%d] = %+v, want %+v", i, rev.Polyline[i], want)
		}
	}
}

func TestRouteEdgeSnappedCurvedPartialMetricsProrateArcFraction(t *testing.T) {
	nodes := []Node{
		{ID: 1, Lat: 0, Lng: 0, EleM: 0},
		{ID: 2, Lat: 0, Lng: 0.03, EleM: 20},
	}
	g := NewGraph(nodes, []Edge{{
		ID: 1, Source: 1, Target: 2, Cost: 1000,
		Geometry: []Point{{Lat: 0, Lng: 0}, {Lat: 0.01, Lng: 0.01}, {Lat: 0, Lng: 0.03}},
	}})
	e := g.edges[0]
	weights := CostWeights{AscentW: 1.5, DescentW: 0.3, MaxGrade: 0.15, DeadbandM: 3}
	fromSnap := projectOntoEdge(e, 0.005, 0.005) // mid of first segment
	toSnap := projectOntoEdge(e, 0.005, 0.02)    // point on the second segment
	if fromSnap.S <= 0 || toSnap.S <= fromSnap.S || toSnap.S >= 1 {
		t.Fatalf("fixture snaps S from/to = %v/%v, want 0 < from < to < 1", fromSnap.S, toSnap.S)
	}
	fwd, err := g.RouteEdgeSnapped(fromSnap, toSnap, weights)
	if err != nil {
		t.Fatalf("curve partial forward: %v", err)
	}
	frac := toSnap.S - fromSnap.S
	wantGrade := 20.0 / 1000.0 // full-edge profile evaluated once
	wantCost := frac * 1000 * (1 + 1.5*wantGrade)
	wantDuration := frac * 1000 / (11.0 / (1 + DurationModelKUp*wantGrade))
	if !approx(fwd.Meters, frac*1000, 1e-6) {
		t.Errorf("meters = %v, want frac*cost %v", fwd.Meters, frac*1000)
	}
	if !approx(fwd.Cost, wantCost, 1e-6) {
		t.Errorf("cost = %v, want full-profile prorated %v", fwd.Cost, wantCost)
	}
	if !approx(fwd.DurationS, wantDuration, 1e-9) {
		t.Errorf("duration = %v, want %v", fwd.DurationS, wantDuration)
	}
	if !approx(fwd.AscentM, frac*20, 1e-9) || fwd.DescentM != 0 {
		t.Errorf("ascent/descent = %v/%v, want raw S delta %v/0", fwd.AscentM, fwd.DescentM, frac*20)
	}

	rev, err := g.RouteEdgeSnapped(toSnap, fromSnap, weights)
	if err != nil {
		t.Fatalf("curve partial reverse: %v", err)
	}
	wantRevCost := frac * 1000 * (1 + 0.3*(-wantGrade))
	if !approx(rev.Cost, wantRevCost, 1e-6) || !approx(rev.DescentM, frac*20, 1e-9) || rev.AscentM != 0 {
		t.Errorf("reverse cost/descent/ascent = %v/%v/%v, want %v/%v/0", rev.Cost, rev.DescentM, rev.AscentM, wantRevCost, frac*20)
	}
}

func TestRouteEdgeSnappedCurvedNetworkStitchesStoredGeometryAndReverses(t *testing.T) {
	g := NewGraph(
		[]Node{
			{ID: 1, Lat: 9.93, Lng: -84.08},
			{ID: 2, Lat: 9.93, Lng: -84.07},
			{ID: 3, Lat: 9.93, Lng: -84.06},
			{ID: 4, Lat: 9.93, Lng: -84.05},
		},
		[]Edge{
			{
				ID: 1, Source: 1, Target: 2, Cost: 1000,
				Geometry: []Point{
					{Lat: 9.93, Lng: -84.08},
					{Lat: 9.932, Lng: -84.075},
					{Lat: 9.93, Lng: -84.07},
				},
			},
			{
				ID: 2, Source: 2, Target: 3, Cost: 1200,
				Geometry: []Point{
					{Lat: 9.93, Lng: -84.07},
					{Lat: 9.932, Lng: -84.065},
					{Lat: 9.9325, Lng: -84.061},
					{Lat: 9.93, Lng: -84.06},
				},
			},
			{
				ID: 3, Source: 3, Target: 4, Cost: 1000,
				Geometry: []Point{
					{Lat: 9.93, Lng: -84.06},
					{Lat: 9.928, Lng: -84.055},
					{Lat: 9.93, Lng: -84.05},
				},
			},
		},
	)

	fromSnap, ok := g.NearestEdge(9.931, -84.0725) // on edge 1 second segment
	if !ok || fromSnap.EdgeID != 1 {
		t.Fatalf("from snap = %+v ok=%v, want edge 1", fromSnap, ok)
	}
	toSnap, ok := g.NearestEdge(9.928, -84.055) // stored bend vertex of edge 3
	if !ok || toSnap.EdgeID != 3 {
		t.Fatalf("to snap = %+v ok=%v, want edge 3", toSnap, ok)
	}

	fwd, err := g.RouteEdgeSnapped(fromSnap, toSnap, CostWeights{})
	if err != nil {
		t.Fatalf("curved network route: %v", err)
	}
	if len(fwd.Nodes) != 2 || fwd.Nodes[0] != 2 || fwd.Nodes[1] != 3 {
		t.Errorf("chain nodes = %v, want boundary vertices [2 3] around the full curved middle edge", fwd.Nodes)
	}
	wantMeters := (1-fromSnap.S)*1000 + 1200 + toSnap.S*1000
	if !approx(fwd.Meters, wantMeters, 1e-6) || !approx(fwd.Cost, wantMeters, 1e-6) {
		t.Errorf("meters/cost = %v/%v, want %v", fwd.Meters, fwd.Cost, wantMeters)
	}

	first, last := fwd.Polyline[0], fwd.Polyline[len(fwd.Polyline)-1]
	if first.Lat != fromSnap.Lat || first.Lng != fromSnap.Lng {
		t.Errorf("polyline start = %+v, want exact snap %+v", first, fromSnap)
	}
	if last.Lat != toSnap.Lat || last.Lng != toSnap.Lng {
		t.Errorf("polyline end = %+v, want exact snap %+v", last, toSnap)
	}
	for i := 1; i < len(fwd.Polyline); i++ {
		if fwd.Polyline[i] == fwd.Polyline[i-1] {
			t.Errorf("polyline has consecutive duplicate at %d: %+v", i, fwd.Polyline)
		}
	}
	// The full middle edge must contribute its stored intermediate vertices in
	// forward source->target order.
	wantStored := []Point{
		{Lat: 9.93, Lng: -84.07},    // vertex 2 / edge 2 source
		{Lat: 9.932, Lng: -84.065},  // edge 2 interior 1
		{Lat: 9.9325, Lng: -84.061}, // edge 2 interior 2
		{Lat: 9.93, Lng: -84.06},    // vertex 3 / edge 2 target
	}
	for _, want := range wantStored {
		idx := pointIndex(fwd.Polyline, want)
		if idx < 0 {
			t.Errorf("forward polyline %+v missing stored geometry point %+v", fwd.Polyline, want)
		}
	}
	// Edge 2's interior vertices must appear in stored forward order.
	i1 := pointIndex(fwd.Polyline, wantStored[1])
	i2 := pointIndex(fwd.Polyline, wantStored[2])
	if i1 < 0 || i2 < 0 || i1 >= i2 {
		t.Errorf("edge 2 interior order = %d,%d, want stored forward order", i1, i2)
	}

	rev, err := g.RouteEdgeSnapped(toSnap, fromSnap, CostWeights{})
	if err != nil {
		t.Fatalf("reverse curved network route: %v", err)
	}
	if !approx(rev.Meters, fwd.Meters, 1e-6) {
		t.Errorf("reverse meters = %v, want %v", rev.Meters, fwd.Meters)
	}
	if len(rev.Polyline) != len(fwd.Polyline) {
		t.Fatalf("reverse polyline = %+v, want reverse of forward %+v", rev.Polyline, fwd.Polyline)
	}
	for i := range fwd.Polyline {
		want := fwd.Polyline[len(fwd.Polyline)-1-i]
		if !approx(rev.Polyline[i].Lat, want.Lat, 1e-9) || !approx(rev.Polyline[i].Lng, want.Lng, 1e-9) {
			t.Errorf("reverse polyline[%d] = %+v, want %+v", i, rev.Polyline[i], want)
		}
	}
	i2r := pointIndex(rev.Polyline, wantStored[2])
	i1r := pointIndex(rev.Polyline, wantStored[1])
	if i2r < 0 || i1r < 0 || i2r >= i1r {
		t.Errorf("reverse edge 2 interior order = %d,%d, want stored order reversed", i2r, i1r)
	}
}

func TestRouteEdgeSnappedCurvedFullEdgeMetricsEqualFullEdgeModel(t *testing.T) {
	nodes := []Node{
		{ID: 1, Lat: 0, Lng: 0, EleM: 10},
		{ID: 2, Lat: 0, Lng: 0.03, EleM: 28},
	}
	g := NewGraph(nodes, []Edge{{
		ID: 1, Source: 1, Target: 2, Cost: 2000,
		Geometry: []Point{{Lat: 0, Lng: 0}, {Lat: 0.01, Lng: 0.01}, {Lat: 0, Lng: 0.03}},
	}})
	w := CostWeights{AscentW: 1.5, DescentW: 0.3, MaxGrade: 0.15, DeadbandM: 3}
	e := g.edges[0]
	start := projectOntoEdge(e, 0, 0)
	end := projectOntoEdge(e, 0, 0.03)
	if start.S != 0 || end.S != 1 {
		t.Fatalf("endpoint S = %v/%v, want 0/1", start.S, end.S)
	}
	got, err := g.RouteEdgeSnapped(start, end, w)
	if err != nil {
		t.Fatalf("full curved edge: %v", err)
	}
	want, err := g.RouteWithWeightsIDs(1, 2, w)
	if err != nil {
		t.Fatalf("vertex route: %v", err)
	}
	if !approx(got.Meters, want.Meters, 1e-9) || !approx(got.Cost, want.Cost, 1e-9) ||
		!approx(got.DurationS, want.DurationS, 1e-9) || !approx(got.AscentM, want.AscentM, 1e-9) ||
		!approx(got.DescentM, want.DescentM, 1e-9) {
		t.Errorf("full curved edge metrics = %+v, want full-edge vertex route %+v", got, want)
	}
	if len(got.Polyline) != 3 || got.Polyline[1] != (Point{Lat: 0.01, Lng: 0.01}) {
		t.Errorf("full curved edge polyline = %+v, want stored geometry", got.Polyline)
	}
}

func pointIndex(points []Point, want Point) int {
	for i, p := range points {
		if p == want {
			return i
		}
	}
	return -1
}
