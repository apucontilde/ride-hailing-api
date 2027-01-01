package routing

import (
	"math"
	"runtime"
	"testing"
)

// benchGridN is the grid dimension for the synthetic benchmark network:
// benchGridN^2 = 160k nodes at ~0.0005 degree spacing, mimicking the density
// of a mid-size city. NOTE: interior grid nodes have degree 4, not the ~2.4
// average of the San José OSM import — this is a stable synthetic baseline,
// not a faithful topology.
const benchGridN = 400

// benchOrigin anchors the grid around San José. Lat increases south-to-north
// on the y axis, lng east on the x axis.
const (
	benchOriginLat = 9.9
	benchOriginLng = -84.2
	benchStep      = 0.0005
)

// benchmarkLattice builds an n×n lattice with ~0.0005 degree spacing around San
// José and 4-neighbour edges costed by haversine. elev supplies each node's
// EleM (pass nil for the flat zero value), so benchmarkGrid and
// benchmarkGridElevated share one builder and differ only in that field.
func benchmarkLattice(n int, elev func(i, j int) float64) ([]Node, []Edge) {
	nodes := make([]Node, 0, n*n)
	edges := make([]Edge, 0, 2*(n*(n-1))*2)
	id := func(i, j int) int64 { return int64(i*n + j) }
	for i := 0; i < n; i++ {
		for j := 0; j < n; j++ {
			node := Node{
				ID:  id(i, j),
				Lat: benchOriginLat + float64(i)*benchStep,
				Lng: benchOriginLng + float64(j)*benchStep,
			}
			if elev != nil {
				node.EleM = elev(i, j)
			}
			nodes = append(nodes, node)
		}
	}
	for i := 0; i < n; i++ {
		for j := 0; j < n; j++ {
			if j+1 < n {
				u, v := id(i, j), id(i, j+1)
				edges = append(edges, Edge{
					Source: u,
					Target: v,
					Cost:   HaversineMeters(nodes[v].Lat, nodes[v].Lng, nodes[u].Lat, nodes[u].Lng),
				})
			}
			if i+1 < n {
				u, v := id(i, j), id(i+1, j)
				edges = append(edges, Edge{
					Source: u,
					Target: v,
					Cost:   HaversineMeters(nodes[v].Lat, nodes[v].Lng, nodes[u].Lat, nodes[u].Lng),
				})
			}
		}
	}
	return nodes, edges
}

func benchmarkGrid(n int) ([]Node, []Edge) { return benchmarkLattice(n, nil) }

func benchmarkGridGraph(n int) *Graph {
	nodes, edges := benchmarkGrid(n)
	return NewGraph(nodes, edges)
}

// benchQuery is a lattice interior point near the grid center, so every
// NearestNode variant has equally dense surroundings.
func benchQuery() (lat, lng float64) {
	return benchOriginLat + float64(benchGridN/2)*benchStep,
		benchOriginLng + float64(benchGridN/2)*benchStep
}

func BenchmarkNearestNodeLinear(b *testing.B) {
	g := benchmarkGridGraph(benchGridN)
	lat, lng := benchQuery()
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		if _, ok := g.scanNearest(lat, lng); !ok {
			b.Fatal("no nearest node")
		}
	}
}

func BenchmarkNearestNodeGrid(b *testing.B) {
	g := benchmarkGridGraph(benchGridN)
	lat, lng := benchQuery()
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		if _, ok := g.gridNearest(lat, lng); !ok {
			b.Fatal("no nearest node")
		}
	}
}

func BenchmarkRoute(b *testing.B) {
	g := benchmarkGridGraph(benchGridN)
	b.ReportAllocs()
	b.SetBytes(2)

	b.Run("corner", func(b *testing.B) {
		// Corner to corner is the long-path A* case.
		fromLat, fromLng := benchOriginLat, benchOriginLng
		toLat := benchOriginLat + float64(benchGridN-1)*benchStep
		toLng := benchOriginLng + float64(benchGridN-1)*benchStep
		b.ResetTimer()
		for i := 0; i < b.N; i++ {
			if _, _, err := g.Route(fromLat, fromLng, toLat, toLng); err != nil {
				b.Fatal(err)
			}
		}
	})

	b.Run("hop", func(b *testing.B) {
		// One lattice step apart exercises the snap + trivial A* path.
		fromLat, fromLng := benchQuery()
		toLat, toLng := fromLat+benchStep, fromLng
		b.ResetTimer()
		for i := 0; i < b.N; i++ {
			if _, _, err := g.Route(fromLat, fromLng, toLat, toLng); err != nil {
				b.Fatal(err)
			}
		}
	})
}

func BenchmarkNearestEdgeLinear(b *testing.B) {
	g := benchmarkGridGraph(benchGridN)
	lat, lng := benchQuery()
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		if _, ok := g.scanNearestEdge(lat, lng); !ok {
			b.Fatal("no nearest edge")
		}
	}
}

func BenchmarkNearestEdgeGrid(b *testing.B) {
	g := benchmarkGridGraph(benchGridN)
	lat, lng := benchQuery()
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		if _, ok := g.gridNearestEdge(lat, lng); !ok {
			b.Fatal("no nearest edge")
		}
	}
}

func BenchmarkRouteEdgeSnapped(b *testing.B) {
	nodes, edges := benchmarkGrid(benchGridN)
	for i := range edges {
		edges[i].ID = int64(i + 1)
	}
	g := NewGraph(nodes, edges)
	fromLat, fromLng := benchQuery()
	toLat, toLng := fromLat+benchStep, fromLng
	from, ok := g.NearestEdge(fromLat, fromLng)
	if !ok {
		b.Fatal("no from edge")
	}
	to, ok := g.NearestEdge(toLat, toLng)
	if !ok {
		b.Fatal("no to edge")
	}
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		if _, err := g.RouteEdgeSnapped(from, to, CostWeights{}); err != nil {
			b.Fatal(err)
		}
	}
}

func BenchmarkNewGraph(b *testing.B) {
	nodes, edges := benchmarkGrid(benchGridN)
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		_ = NewGraph(nodes, edges)
	}
}

// BenchmarkGraphMemory reports a one-shot live-heap measurement of the full
// benchmark lattice graph and, separately, of its edge-ID lookup index. Both
// numbers are runtime.MemStats HeapAlloc deltas across an explicit GC with the
// measured objects kept alive (and the input node/edge slices held alive as
// the stable baseline, so they are excluded from graph-bytes). This is an
// approximate heap measurement (not a pprof accounting), so treat it as
// order-of-magnitude with small runtime noise. The benchmark loop itself is a
// no-op KeepAlive; run it with -benchtime=1x for the fastest reading.
func BenchmarkGraphMemory(b *testing.B) {
	nodes, edges := benchmarkGrid(benchGridN)
	for i := range edges {
		edges[i].ID = int64(i + 1)
	}

	var before, after runtime.MemStats
	runtime.GC()
	runtime.ReadMemStats(&before)
	g := NewGraph(nodes, edges)
	runtime.GC()
	runtime.ReadMemStats(&after)
	runtime.KeepAlive(g)
	graphBytes := int64(after.HeapAlloc) - int64(before.HeapAlloc)

	// Measure the edge index map alone with the same key/value shape and
	// initial capacity NewGraph uses (no extra production API).
	runtime.GC()
	runtime.ReadMemStats(&before)
	index := make(map[edgeLookupKey]int, len(g.edges))
	for i, e := range g.edges {
		key := edgeLookupKey{id: e.id, source: e.source, target: e.target}
		if _, exists := index[key]; !exists {
			index[key] = i
		}
	}
	runtime.GC()
	runtime.ReadMemStats(&after)
	runtime.KeepAlive(index)
	indexBytes := int64(after.HeapAlloc) - int64(before.HeapAlloc)

	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		runtime.KeepAlive(g)
		runtime.KeepAlive(index)
	}
	b.ReportMetric(float64(len(g.edges)), "edges")
	b.ReportMetric(float64(graphBytes), "graph-bytes")
	b.ReportMetric(float64(indexBytes), "edge-index-bytes")
}

// benchmarkCurvedGrid is the same lattice as benchmarkGrid, but every edge
// carries a deterministic 5-point stored geometry polyline (interior points
// offset perpendicular to the chord) so curved-geometry costs can be compared
// against the legacy 2-point chord-fallback baseline.
func benchmarkCurvedGrid(n int) ([]Node, []Edge) {
	nodes, edges := benchmarkGrid(n)
	const bend = 0.00008
	for i := range edges {
		e := &edges[i]
		u := nodes[e.Source]
		v := nodes[e.Target]
		pts := make([]Point, 5)
		for k := 0; k < 5; k++ {
			t := float64(k) / 4
			lat := u.Lat + t*(v.Lat-u.Lat)
			lng := u.Lng + t*(v.Lng-u.Lng)
			if k > 0 && k < 4 {
				amp := bend * float64(k*(4-k)) / 4
				if u.Lat == v.Lat {
					lat += amp
				} else {
					lng += amp
				}
			}
			pts[k] = Point{Lat: lat, Lng: lng}
		}
		e.Geometry = pts
	}
	return nodes, edges
}

func benchmarkCurvedGraph(n int) *Graph {
	nodes, edges := benchmarkCurvedGrid(n)
	for i := range edges {
		edges[i].ID = int64(i + 1)
	}
	return NewGraph(nodes, edges)
}

func BenchmarkNearestEdgeLinearCurved(b *testing.B) {
	g := benchmarkCurvedGraph(benchGridN)
	lat, lng := benchQuery()
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		if _, ok := g.scanNearestEdge(lat, lng); !ok {
			b.Fatal("no nearest edge")
		}
	}
}

func BenchmarkNearestEdgeGridCurved(b *testing.B) {
	g := benchmarkCurvedGraph(benchGridN)
	lat, lng := benchQuery()
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		if _, ok := g.gridNearestEdge(lat, lng); !ok {
			b.Fatal("no nearest edge")
		}
	}
}

func BenchmarkRouteEdgeSnappedCurved(b *testing.B) {
	g := benchmarkCurvedGraph(benchGridN)
	fromLat, fromLng := benchQuery()
	toLat, toLng := fromLat+benchStep, fromLng
	from, ok := g.NearestEdge(fromLat, fromLng)
	if !ok {
		b.Fatal("no from edge")
	}
	to, ok := g.NearestEdge(toLat, toLng)
	if !ok {
		b.Fatal("no to edge")
	}
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		if _, err := g.RouteEdgeSnapped(from, to, CostWeights{}); err != nil {
			b.Fatal(err)
		}
	}
}

func BenchmarkNewGraphCurved(b *testing.B) {
	nodes, edges := benchmarkCurvedGrid(benchGridN)
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		_ = NewGraph(nodes, edges)
	}
}

// BenchmarkGraphMemoryCurved is the curved-geometry counterpart of
// BenchmarkGraphMemory (5 points per edge instead of the 2-point chord
// fallback), using the same one-shot HeapAlloc delta technique.
func BenchmarkGraphMemoryCurved(b *testing.B) {
	nodes, edges := benchmarkCurvedGrid(benchGridN)
	for i := range edges {
		edges[i].ID = int64(i + 1)
	}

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
}

// benchmarkGridElevated is the same lattice as benchmarkGrid but with a
// deterministic synthetic elevation field, so every edge carries a non-zero,
// non-degenerate climb/descent: EleM = 120·sin(i·step) + 60·cos(j·step).
func benchmarkGridElevated(n int) ([]Node, []Edge) {
	return benchmarkLattice(n, func(i, j int) float64 {
		return 120*math.Sin(float64(i)*benchStep) + 60*math.Cos(float64(j)*benchStep)
	})
}

// benchmarkElevatedWeights is the documented non-zero weight set used by
// BenchmarkRouteElevated (AscentW 1.5, DescentW 0.3, MaxGrade 0.15, DeadbandM 3).
var benchmarkElevatedWeights = CostWeights{AscentW: 1.5, DescentW: 0.3, MaxGrade: 0.15, DeadbandM: 3}

func BenchmarkRouteElevated(b *testing.B) {
	nodes, edges := benchmarkGridElevated(benchGridN)
	g := NewGraph(nodes, edges)
	b.ReportAllocs()
	b.SetBytes(2)

	b.Run("corner", func(b *testing.B) {
		fromLat, fromLng := benchOriginLat, benchOriginLng
		toLat := benchOriginLat + float64(benchGridN-1)*benchStep
		toLng := benchOriginLng + float64(benchGridN-1)*benchStep
		b.ResetTimer()
		for i := 0; i < b.N; i++ {
			if _, err := g.RouteWithWeights(fromLat, fromLng, toLat, toLng, benchmarkElevatedWeights); err != nil {
				b.Fatal(err)
			}
		}
	})

	b.Run("hop", func(b *testing.B) {
		fromLat, fromLng := benchQuery()
		toLat, toLng := fromLat+benchStep, fromLng
		b.ResetTimer()
		for i := 0; i < b.N; i++ {
			if _, err := g.RouteWithWeights(fromLat, fromLng, toLat, toLng, benchmarkElevatedWeights); err != nil {
				b.Fatal(err)
			}
		}
	})
}
