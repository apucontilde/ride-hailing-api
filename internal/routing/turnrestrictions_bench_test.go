package routing

import (
	"runtime"
	"testing"
)

// benchmarkRestrictedLattice extends benchmarkLattice with unique edge ids and
// one only_straight_on restriction per interior node, producing a
// restriction-heavy fixture for the state-expanded A* benchmarks.
func benchmarkRestrictedLattice(n int) ([]Node, []Edge, []TurnRestriction) {
	nodes, edges := benchmarkGrid(n)
	pairID := make(map[[2]int64]int64, len(edges))
	for i := range edges {
		id := int64(i + 1)
		edges[i].ID = id
		a, b := edges[i].Source, edges[i].Target
		if a > b {
			a, b = b, a
		}
		pairID[[2]int64{a, b}] = id
	}
	edgeID := func(a, b int64) int64 {
		if a > b {
			a, b = b, a
		}
		return pairID[[2]int64{a, b}]
	}
	idAt := func(i, j int) int64 { return int64(i*n + j) }
	restrictions := make([]TurnRestriction, 0, (n-2)*(n-2))
	for i := 1; i < n-1; i++ {
		for j := 1; j < n-1; j++ {
			node := idAt(i, j)
			from := edgeID(idAt(i, j-1), node)
			to := edgeID(node, idAt(i, j+1))
			restrictions = append(restrictions, TurnRestriction{
				FromEdgeID: from,
				ViaNodeID:  node,
				ToEdgeID:   to,
				Kind:       TurnRestrictionOnly,
			})
		}
	}
	return nodes, edges, restrictions
}

const benchmarkRestrictedGridN = 200

func BenchmarkRouteTurnRestrictions(b *testing.B) {
	nodes, edges, restrictions := benchmarkRestrictedLattice(benchmarkRestrictedGridN)
	plain := NewGraph(nodes, edges)
	restricted := NewGraphWithOptions(nodes, edges, WithTurnRestrictions(restrictions))

	originLat, originLng := benchOriginLat, benchOriginLng
	destLat := benchOriginLat + float64(benchmarkRestrictedGridN-1)*benchStep
	destLng := benchOriginLng + float64(benchmarkRestrictedGridN-1)*benchStep
	hopLat := benchOriginLat + float64(benchmarkRestrictedGridN/2)*benchStep
	hopLng := benchOriginLng + float64(benchmarkRestrictedGridN/2)*benchStep

	b.Run("node_based_unrestricted/corner", func(b *testing.B) {
		b.ReportAllocs()
		b.ResetTimer()
		for i := 0; i < b.N; i++ {
			if _, err := plain.RouteWithWeights(originLat, originLng, destLat, destLng, CostWeights{}); err != nil {
				b.Fatal(err)
			}
		}
	})
	b.Run("node_based_unrestricted/hop", func(b *testing.B) {
		b.ReportAllocs()
		b.ResetTimer()
		for i := 0; i < b.N; i++ {
			if _, err := plain.RouteWithWeights(hopLat, hopLng, hopLat+benchStep, hopLng, CostWeights{}); err != nil {
				b.Fatal(err)
			}
		}
	})
	b.Run("state_expanded_restrictions/corner", func(b *testing.B) {
		b.ReportAllocs()
		b.ResetTimer()
		for i := 0; i < b.N; i++ {
			if _, err := restricted.RouteWithWeights(originLat, originLng, destLat, destLng, CostWeights{}); err != nil {
				b.Fatal(err)
			}
		}
	})
	b.Run("state_expanded_restrictions/hop", func(b *testing.B) {
		b.ReportAllocs()
		b.ResetTimer()
		for i := 0; i < b.N; i++ {
			if _, err := restricted.RouteWithWeights(hopLat, hopLng, hopLat+benchStep, hopLng, CostWeights{}); err != nil {
				b.Fatal(err)
			}
		}
	})
	b.Run("extra_expanded_states", func(b *testing.B) {
		p, err := restricted.RouteWithWeights(originLat, originLng, destLat, destLng, CostWeights{})
		if err != nil {
			b.Fatal(err)
		}
		b.ReportMetric(float64(p.Expanded), "expanded-states")
		b.ReportMetric(float64(len(restrictions)), "restrictions")
		b.ResetTimer()
		for i := 0; i < b.N; i++ {
			if _, err := restricted.RouteWithWeights(originLat, originLng, destLat, destLng, CostWeights{}); err != nil {
				b.Fatal(err)
			}
		}
	})
}

func BenchmarkNewGraphTurnRestrictions(b *testing.B) {
	nodes, edges, restrictions := benchmarkRestrictedLattice(benchmarkRestrictedGridN)
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		g := NewGraphWithOptions(nodes, edges, WithTurnRestrictions(restrictions))
		runtime.KeepAlive(g)
	}
}
