package routing

import "math"

// geometryEndpointToleranceDeg is the degree tolerance used to recognize a
// stored geometry endpoint as matching a graph vertex (or the reverse
// orientation). It matches the importer/repository validation tolerance
// (~0.11 m at the equator): production data matches exactly, the tolerance
// only absorbs floating-point/format noise from the GeoJSON boundary.
const geometryEndpointToleranceDeg = 1e-6

// geomVertex is one normalized stored-geometry vertex in the edge's local
// equirectangular metric frame. cum is the cumulative local-metric arc length
// from the first vertex (cum[0] == 0, cum[last] == total geometry length).
type geomVertex struct {
	lat, lng float64
	x, y     float64
	cum      float64
}

// edgeGeom is one routable graph edge with its immutable normalized stored
// geometry. Source->target orientation is fixed at construction; all snapping,
// coverage, partial-edge metrics and route polylines use this polyline.
//
// The local metric frame is anchored at the edge's reference latitude (the
// midpoint of the geometry's latitude bbox, R = 6371000 m) and translated to
// the first geometry point, matching the legacy chord projection convention.
// Each query is transformed into this frame once per edge; projection then
// walks the precomputed geometry vertices without re-projecting the polyline.
type edgeGeom struct {
	id             int64
	source, target int64
	cost           float64

	// Right-of-way attributes carried from routing.Edge for partial-edge
	// direction rules and class-weighted search. Zero = bidirectional/default.
	oneway int8
	class  uint8

	geometry []geomVertex
	geomLen  float64

	originLat, originLng float64
	mPerDegLat           float64
	mPerDegLng           float64

	minLat, maxLat float64
	minLng, maxLng float64
}

func finiteCoordinate(lat, lng float64) bool {
	if math.IsNaN(lat) || math.IsInf(lat, 0) || math.IsNaN(lng) || math.IsInf(lng, 0) {
		return false
	}
	return lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180
}

func coordsNear(a, b Point) bool {
	return math.Abs(a.Lat-b.Lat) <= geometryEndpointToleranceDeg &&
		math.Abs(a.Lng-b.Lng) <= geometryEndpointToleranceDeg
}

// normalizeEdgeGeometry returns the source->target polyline for an Edge. An
// omitted/empty Geometry (or one that collapses to fewer than two distinct
// finite points) is the programmatic/test chord fallback between the graph
// node coordinates. A stored geometry supplied in reverse orientation is
// normalized to source->target; endpoints matching the nodes within the
// tolerance are anchored to the exact graph vertex coordinates so adjacent
// edges stitch without a gap.
func normalizeEdgeGeometry(e Edge, src, tgt Node) []Point {
	chord := []Point{{Lat: src.Lat, Lng: src.Lng}, {Lat: tgt.Lat, Lng: tgt.Lng}}
	if len(e.Geometry) == 0 {
		return chord
	}
	pts := make([]Point, 0, len(e.Geometry))
	for _, p := range e.Geometry {
		if !finiteCoordinate(p.Lat, p.Lng) {
			continue
		}
		if len(pts) > 0 && pts[len(pts)-1] == p {
			continue
		}
		pts = append(pts, p)
	}
	if len(pts) < 2 {
		return chord
	}
	distinct := false
	for _, p := range pts[1:] {
		if p != pts[0] {
			distinct = true
			break
		}
	}
	if !distinct {
		return chord
	}

	srcPoint := Point{Lat: src.Lat, Lng: src.Lng}
	tgtPoint := Point{Lat: tgt.Lat, Lng: tgt.Lng}
	first, last := pts[0], pts[len(pts)-1]
	if coordsNear(first, tgtPoint) && coordsNear(last, srcPoint) {
		for i, j := 0, len(pts)-1; i < j; i, j = i+1, j-1 {
			pts[i], pts[j] = pts[j], pts[i]
		}
	}
	if coordsNear(pts[0], srcPoint) && coordsNear(pts[len(pts)-1], tgtPoint) {
		pts[0] = srcPoint
		pts[len(pts)-1] = tgtPoint
	}
	return pts
}

// buildEdgeGeometry normalizes one edge's geometry and precomputes its local
// metric frame, planar coordinates and cumulative arc lengths.
func buildEdgeGeometry(e Edge, src, tgt Node) edgeGeom {
	pts := normalizeEdgeGeometry(e, src, tgt)
	minLat, maxLat := pts[0].Lat, pts[0].Lat
	minLng, maxLng := pts[0].Lng, pts[0].Lng
	for _, p := range pts[1:] {
		minLat = min(minLat, p.Lat)
		maxLat = max(maxLat, p.Lat)
		minLng = min(minLng, p.Lng)
		maxLng = max(maxLng, p.Lng)
	}
	refLat := (minLat + maxLat) / 2
	mPerDegLat := earthRadiusM * math.Pi / 180
	mPerDegLng := mPerDegLat * math.Cos(refLat*math.Pi/180)
	originLat, originLng := pts[0].Lat, pts[0].Lng

	verts := make([]geomVertex, len(pts))
	cum := 0.0
	for i, p := range pts {
		x := (p.Lng - originLng) * mPerDegLng
		y := (p.Lat - originLat) * mPerDegLat
		if i > 0 {
			prev := verts[i-1]
			cum += math.Hypot(x-prev.x, y-prev.y)
		}
		verts[i] = geomVertex{lat: p.Lat, lng: p.Lng, x: x, y: y, cum: cum}
	}
	return edgeGeom{
		id:         e.ID,
		source:     e.Source,
		target:     e.Target,
		cost:       e.Cost,
		oneway:     e.Oneway,
		class:      e.Class,
		geometry:   verts,
		geomLen:    cum,
		originLat:  originLat,
		originLng:  originLng,
		mPerDegLat: mPerDegLat,
		mPerDegLng: mPerDegLng,
		minLat:     minLat,
		maxLat:     maxLat,
		minLng:     minLng,
		maxLng:     maxLng,
	}
}

func (e *edgeGeom) sourcePoint() Point {
	g := e.geometry[0]
	return Point{Lat: g.lat, Lng: g.lng}
}

func (e *edgeGeom) targetPoint() Point {
	g := e.geometry[len(e.geometry)-1]
	return Point{Lat: g.lat, Lng: g.lng}
}

func clamp01(v float64) float64 {
	if v < 0 {
		return 0
	}
	if v > 1 {
		return 1
	}
	return v
}

// arcEpsilonM is the numeric slack used to recognize exact stored vertices at
// cumulative arc positions; it is far below meaningful road distance.
func (e *edgeGeom) arcEpsilonM() float64 {
	return math.Max(1e-9, e.geomLen*1e-12)
}

// snapArc clamps an arc position to [0, geomLen] and snaps within epsilon of a
// stored vertex to that vertex's exact cumulative arc length.
func (e *edgeGeom) snapArc(arc float64) float64 {
	eps := e.arcEpsilonM()
	if arc <= eps {
		return 0
	}
	if arc >= e.geomLen-eps {
		return e.geomLen
	}
	for i := 1; i < len(e.geometry)-1; i++ {
		if math.Abs(arc-e.geometry[i].cum) <= eps {
			return e.geometry[i].cum
		}
	}
	return arc
}

// pointAtArc returns the exact interpolated geometry point at cumulative arc
// position arc (endpoints are exact stored coordinates).
func (e *edgeGeom) pointAtArc(arc float64) Point {
	arc = e.snapArc(arc)
	if arc <= 0 {
		return e.sourcePoint()
	}
	if arc >= e.geomLen {
		return e.targetPoint()
	}
	for i := 1; i < len(e.geometry); i++ {
		b := e.geometry[i]
		if arc <= b.cum {
			a := e.geometry[i-1]
			seg := b.cum - a.cum
			if seg <= 0 {
				return Point{Lat: b.lat, Lng: b.lng}
			}
			t := (arc - a.cum) / seg
			switch {
			case t <= 0:
				return Point{Lat: a.lat, Lng: a.lng}
			case t >= 1:
				return Point{Lat: b.lat, Lng: b.lng}
			default:
				return Point{Lat: a.lat + t*(b.lat-a.lat), Lng: a.lng + t*(b.lng-a.lng)}
			}
		}
	}
	return e.targetPoint()
}

// pointAtS returns the geometry point at normalized arc-length fraction S.
func (e *edgeGeom) pointAtS(s float64) Point {
	s = clamp01(s)
	if s <= 0 {
		return e.sourcePoint()
	}
	if s >= 1 {
		return e.targetPoint()
	}
	return e.pointAtArc(s * e.geomLen)
}

// slice returns the exact sub-polyline between normalized arc fractions
// fromS and toS: the exact interpolated start point, every stored intermediate
// vertex strictly between those arc positions, and the exact interpolated end
// point, reversed when toS < fromS. A full edge in stored orientation returns
// the complete stored geometry unchanged.
func (e *edgeGeom) slice(fromS, toS float64) []Point {
	fromS, toS = clamp01(fromS), clamp01(toS)
	n := len(e.geometry)
	if fromS == 1 && toS == 0 {
		out := make([]Point, n)
		for i, g := range e.geometry {
			out[n-1-i] = Point{Lat: g.lat, Lng: g.lng}
		}
		return out
	}
	if fromS == 0 && toS == 1 {
		out := make([]Point, n)
		for i, g := range e.geometry {
			out[i] = Point{Lat: g.lat, Lng: g.lng}
		}
		return out
	}
	if fromS == toS {
		return []Point{e.pointAtS(fromS)}
	}
	rev := toS < fromS
	lo, hi := fromS, toS
	if rev {
		lo, hi = toS, fromS
	}
	fromArc := e.snapArc(lo * e.geomLen)
	toArc := e.snapArc(hi * e.geomLen)
	eps := e.arcEpsilonM()
	pts := make([]Point, 0, n)
	pts = appendPolyPoint(pts, e.pointAtArc(fromArc))
	for i := 1; i < n-1; i++ {
		c := e.geometry[i].cum
		if c > fromArc+eps && c < toArc-eps {
			pts = appendPolyPoint(pts, Point{Lat: e.geometry[i].lat, Lng: e.geometry[i].lng})
		}
	}
	pts = appendPolyPoint(pts, e.pointAtArc(toArc))
	if rev {
		for i, j := 0, len(pts)-1; i < j; i, j = i+1, j-1 {
			pts[i], pts[j] = pts[j], pts[i]
		}
	}
	return pts
}
