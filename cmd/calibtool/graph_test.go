package main

import (
	"math"
	"testing"

	"ride-hailing-api/internal/routing"
)

func TestEdgeGradeMatchesRoutingWeightedEdgeCost(t *testing.T) {
	// Build the same single-edge graph the router would see and recover the
	// router's effective grade from Path.Cost for both travel directions.
	nodes := []routing.Node{
		{ID: 1, Lat: 0, Lng: 0, EleM: 10},
		{ID: 2, Lat: 0.0001, Lng: 0, EleM: 15}, // +5m over 20m edge
	}
	edges := []routing.Edge{{Source: 1, Target: 2, Cost: 20}}
	g := routing.NewGraph(nodes, edges)

	const deadband, maxGrade = 3.0, 0.15
	up, err := g.RouteWithWeights(0, 0, 0.0001, 0, routing.CostWeights{
		AscentW: 1, DescentW: 0, MaxGrade: maxGrade, DeadbandM: deadband,
	})
	if err != nil {
		t.Fatalf("route up: %v", err)
	}
	routerUpGrade := (up.Cost/up.Meters - 1) / 1
	if math.Abs(routerUpGrade-edgeGrade(5, 20, deadband, maxGrade)) > 1e-9 {
		t.Fatalf("uphill parity: router=%v tool=%v", routerUpGrade, edgeGrade(5, 20, deadband, maxGrade))
	}
	if math.Abs(routerUpGrade-maxGrade) > 1e-9 {
		t.Fatalf("expected clamp to max grade .15, got %v", routerUpGrade)
	}

	down, err := g.RouteWithWeights(0.0001, 0, 0, 0, routing.CostWeights{
		AscentW: 0, DescentW: 1, MaxGrade: maxGrade, DeadbandM: deadband,
	})
	if err != nil {
		t.Fatalf("route down: %v", err)
	}
	routerDownGrade := (down.Cost/down.Meters - 1) / 1
	if math.Abs(routerDownGrade-edgeGrade(-5, 20, deadband, maxGrade)) > 1e-9 {
		t.Fatalf("downhill parity: router=%v tool=%v", routerDownGrade, edgeGrade(-5, 20, deadband, maxGrade))
	}

	// Deadband suppresses |dz| <= deadband to exactly zero.
	if got := edgeGrade(2.5, 10, 3.0, maxGrade); got != 0 {
		t.Fatalf("deadband grade=%v want 0", got)
	}
}

func TestMatchSegmentDirectAmbiguousAndDirection(t *testing.T) {
	rg := testRegionGraph()
	deadband, maxGrade := defaultDeadbandM, defaultMaxGrade

	// Direct edge 1->2: dz=+10, grade=+0.10.
	m := rg.matchSegment(n1Lat, n1Lng, n2Lat, n2Lng, rg.Nodes[1], rg.Nodes[2], deadband, maxGrade)
	if m.Status != "matched" || m.Edge.ID != 101 {
		t.Fatalf("direct match status=%q edge=%d", m.Status, m.Edge.ID)
	}
	if math.Abs(m.Grade-0.10) > 1e-9 {
		t.Fatalf("direct grade=%v want 0.10", m.Grade)
	}

	// Reverse travel on the same undirected edge flips the sign.
	rev := rg.matchSegment(n2Lat, n2Lng, n1Lat, n1Lng, rg.Nodes[2], rg.Nodes[1], deadband, maxGrade)
	if rev.Status != "matched" || rev.Edge.ID != 101 {
		t.Fatalf("reverse match status=%q edge=%d", rev.Status, rev.Edge.ID)
	}
	if math.Abs(rev.Grade+0.10) > 1e-9 {
		t.Fatalf("reverse grade=%v want -0.10", rev.Grade)
	}

	// Clamp on edge 2->3: dz=-20 over 100m -> raw -0.20 clamped to -0.15.
	clamp := rg.matchSegment(n2Lat, n2Lng, n3Lat, n3Lng, rg.Nodes[2], rg.Nodes[3], deadband, maxGrade)
	if math.Abs(clamp.Grade+maxGrade) > 1e-9 {
		t.Fatalf("clamp grade=%v want -%v", clamp.Grade, maxGrade)
	}
}

func TestMatchSegmentAmbiguousCoverageShare(t *testing.T) {
	// Two disconnected parallel north-south edges; a diagonal segment snaps its
	// endpoints to nodes on different edges, exercising the ambiguous branch.
	nodes := []routing.Node{
		{ID: 1, Lat: n1Lat, Lng: n1Lng, EleM: 100},
		{ID: 2, Lat: n2Lat, Lng: n1Lng, EleM: 110}, // edge 201: id 1-2
		{ID: 3, Lat: n1Lat, Lng: n1Lng + 0.0005, EleM: 100},
		{ID: 4, Lat: n2Lat, Lng: n1Lng + 0.0005, EleM: 90}, // edge 202: id 3-4
	}
	edges := []graphEdge{
		{ID: 201, Source: 1, Target: 2, Cost: 100},
		{ID: 202, Source: 3, Target: 4, Cost: 100},
	}
	known := map[int64]bool{1: true, 2: true, 3: true, 4: true}
	rg := buildRegionGraph("amb", [4]float64{-84.5, 9.0, -83.5, 10.2}, "", nodes, edges, known, 0.99, nil)

	lat2, lng2 := n2Lat+0.00005, n1Lng+0.0005
	m := rg.matchSegment(n1Lat, n1Lng, lat2, lng2, rg.Nodes[1], rg.Nodes[4], defaultDeadbandM, defaultMaxGrade)
	if m.Status != "ambiguous" {
		t.Fatalf("status=%q want ambiguous", m.Status)
	}
	if m.Edge.ID != 202 || m.AlternateEdgeID == nil || *m.AlternateEdgeID != 201 {
		t.Fatalf("winner=%d alt=%v want winner 202 alt 201", m.Edge.ID, m.AlternateEdgeID)
	}
	if m.Grade >= 0 {
		t.Fatalf("winner edge 202 travelled north (target elevation lower) should have negative grade, got %v", m.Grade)
	}
}

func TestMatchSegmentUnmatchedIsolatedNode(t *testing.T) {
	nodes := []routing.Node{
		{ID: 1, Lat: n1Lat, Lng: n1Lng, EleM: 100},
		{ID: 2, Lat: n2Lat, Lng: n1Lng, EleM: 110},
		{ID: 3, Lat: n1Lat, Lng: n1Lng + 0.01, EleM: 100}, // isolated
	}
	edges := []graphEdge{{ID: 301, Source: 1, Target: 2, Cost: 100}}
	known := map[int64]bool{1: true, 2: true, 3: true}
	rg := buildRegionGraph("u", [4]float64{-84.5, 9.0, -83.5, 10.2}, "", nodes, edges, known, 0.99, nil)
	m := rg.matchSegment(n1Lat, n1Lng, n1Lat, n1Lng+0.01, rg.Nodes[1], rg.Nodes[3], defaultDeadbandM, defaultMaxGrade)
	if m.Status != "unmatched" {
		t.Fatalf("status=%q want unmatched", m.Status)
	}
}

func TestBuildRegionGraphElevationGateAndFillUnknown(t *testing.T) {
	nodes := []routing.Node{
		{ID: 1, Lat: n1Lat, Lng: n1Lng, EleM: 100},
		{ID: 2, Lat: n2Lat, Lng: n1Lng, EleM: 0}, // unknown
	}
	edges := []graphEdge{{ID: 1, Source: 1, Target: 2, Cost: 100}}
	rg := buildRegionGraph("r", [4]float64{}, "", nodes, edges, map[int64]bool{1: true}, 0.5, nil)
	if !rg.ElevationLive {
		t.Fatalf("expected live at coverage .5 >= .5")
	}
	if rg.Nodes[2].EleM != 100 {
		t.Fatalf("unknown vertex should inherit known neighbour elevation 100, got %v", rg.Nodes[2].EleM)
	}
	rgLow := buildRegionGraph("r", [4]float64{}, "", nodes, edges, map[int64]bool{1: true}, 0.99, nil)
	if rgLow.ElevationLive {
		t.Fatalf("coverage .5 < .99 must not be live")
	}
}
