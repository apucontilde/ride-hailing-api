package routing

import (
	"runtime"
	"testing"
	"unsafe"
)

// benchmarkDirectedLattice is the benchmark lattice with every edge marked
// one-way source->target (east/south) and a road class assigned, exercising
// directed adjacency + class-weighted search on the same node/edge count as
// benchmarkGrid. Corner-to-corner stays reachable (right/down only).
func benchmarkDirectedLattice(n int) ([]Node, []Edge) {
	nodes, edges := benchmarkLattice(n, nil)
	for i := range edges {
		edges[i].ID = int64(i + 1)
		edges[i].Oneway = 1
		edges[i].Class = uint8(i % int(NumRoadClasses))
	}
	return nodes, edges
}

func BenchmarkRouteDirected(b *testing.B) {
	nodes, edges := benchmarkDirectedLattice(benchGridN)
	// Include both the edge-ID lookup index and the directed/class weights so
	// the benchmark covers the stage-01 hot path.
	g := NewGraph(nodes, edges)
	w := defaultClassWeights()
	b.ReportAllocs()
	b.SetBytes(2)

	b.Run("corner", func(b *testing.B) {
		fromLat, fromLng := benchOriginLat, benchOriginLng
		toLat := benchOriginLat + float64(benchGridN-1)*benchStep
		toLng := benchOriginLng + float64(benchGridN-1)*benchStep
		b.ResetTimer()
		for i := 0; i < b.N; i++ {
			if _, err := g.RouteWithWeights(fromLat, fromLng, toLat, toLng, w); err != nil {
				b.Fatal(err)
			}
		}
	})

	b.Run("hop", func(b *testing.B) {
		fromLat, fromLng := benchQuery()
		toLat, toLng := fromLat, fromLng+benchStep
		b.ResetTimer()
		for i := 0; i < b.N; i++ {
			if _, err := g.RouteWithWeights(fromLat, fromLng, toLat, toLng, w); err != nil {
				b.Fatal(err)
			}
		}
	})
}

func BenchmarkNewGraphDirected(b *testing.B) {
	nodes, edges := benchmarkDirectedLattice(benchGridN)
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		_ = NewGraph(nodes, edges)
	}
}

// BenchmarkGraphMemoryRightOfWay reports the one-shot live-heap footprint of
// the directed/right-of-way lattice graph and the struct sizes of the additive
// edge fields, using the same explicit-GC measurement technique as
// BenchmarkGraphMemory.
func BenchmarkGraphMemoryRightOfWay(b *testing.B) {
	nodes, edges := benchmarkDirectedLattice(benchGridN)

	var before, after runtime.MemStats
	runtime.GC()
	runtime.ReadMemStats(&before)
	g := NewGraph(nodes, edges)
	runtime.GC()
	runtime.ReadMemStats(&after)
	runtime.KeepAlive(g)
	graphBytes := int64(after.HeapAlloc) - int64(before.HeapAlloc)

	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		runtime.KeepAlive(g)
	}
	b.ReportMetric(float64(len(g.edges)), "edges")
	b.ReportMetric(float64(graphBytes), "graph-bytes")
	b.ReportMetric(float64(unsafe.Sizeof(Edge{})), "edge-struct-bytes")
	b.ReportMetric(float64(unsafe.Sizeof(edgeGeom{})), "edgeGeom-struct-bytes")
	b.ReportMetric(float64(unsafe.Sizeof(adjEdge{})), "adjEdge-struct-bytes")
}
