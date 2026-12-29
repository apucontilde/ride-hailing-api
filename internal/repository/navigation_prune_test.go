package repository

import (
	"testing"

	"ride-hailing-api/internal/routing"
)

func TestPruneUnroutableNodesDropsSelfLoopOnlyVertices(t *testing.T) {
	nodes := []routing.Node{
		{ID: 1, Lat: 9.93, Lng: -84.08},
		{ID: 2, Lat: 9.94, Lng: -84.07},
		{ID: 3, Lat: 9.9337, Lng: -84.0564}, // address vertex with only a self-loop
	}
	known := map[int64]bool{1: true, 2: true, 3: true}
	edges := []routing.Edge{
		{Source: 1, Target: 2, Cost: 100},
		{Source: 3, Target: 3, Cost: 19},
	}

	gotNodes, gotKnown := pruneUnroutableNodes(nodes, known, edges)

	if len(gotNodes) != 2 {
		t.Fatalf("got %d nodes, want the 2 routable nodes: %+v", len(gotNodes), gotNodes)
	}
	for _, n := range gotNodes {
		if n.ID == 3 {
			t.Fatalf("self-loop-only vertex 3 survived pruning")
		}
	}
	if len(gotKnown) != 2 || gotKnown[3] || !gotKnown[1] || !gotKnown[2] {
		t.Fatalf("known elevation set not filtered with nodes: %+v", gotKnown)
	}
}

func TestPruneUnroutableNodesDropsNonPositiveAndUnknownEdges(t *testing.T) {
	nodes := []routing.Node{
		{ID: 1, Lat: 9.93, Lng: -84.08},
		{ID: 2, Lat: 9.94, Lng: -84.07},
		{ID: 4, Lat: 9.95, Lng: -84.06},
	}
	edges := []routing.Edge{
		{Source: 1, Target: 2, Cost: 0},
		{Source: 2, Target: 4, Cost: 10},
		{Source: 1, Target: 99, Cost: 10},
	}

	gotNodes, _ := pruneUnroutableNodes(nodes, nil, edges)

	ids := map[int64]bool{}
	for _, n := range gotNodes {
		ids[n.ID] = true
	}
	if !ids[2] || !ids[4] || ids[1] {
		t.Fatalf("got node ids %v, want only 2 and 4 (1 only has invalid/unknown edges)", ids)
	}
}
