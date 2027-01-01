package routing

import (
	"fmt"
	"math"
)

// Road-class buckets carried on routing.Edge.Class (derived by
// scripts/import-road-network.sh from the OSM highway_type into
// road_network_edges_pgr.road_class). Zero is default/unknown and ALWAYS
// identity, so a row without class data routes like the flat pre-right-of-way
// engine; real classes occupy 1..7.
const (
	RoadClassDefault     uint8 = 0 // unknown/unclassified: identity
	RoadClassMotorway    uint8 = 1 // motorway, trunk (+ links)
	RoadClassPrimary     uint8 = 2 // primary (+ link)
	RoadClassSecondary   uint8 = 3 // secondary (+ link)
	RoadClassTertiary    uint8 = 4 // tertiary (+ link)
	RoadClassResidential uint8 = 5 // residential, unclassified, road
	RoadClassService     uint8 = 6 // service, living_street
	RoadClassMinor       uint8 = 7 // track, path, footway, cycleway, pedestrian, steps, other
	NumRoadClasses             = 8
)

// DefaultRoadClassFactors is the first-implementation right-of-way preference
// profile (api_plans/STATUS.md [routing], right-of-way stage 01): a multiplicative search
// weight >= 1 per road class. Arterials keep the physical length (1.0), lower
// classes are penalized so the search prefers the main road unless the minor
// detour is meaningfully shorter. Class 0 is identity. These are named Go
// constants/defaults (no new env knobs): a later slice may add validated env
// tuning if ops needs it.
//
// Every factor is >= 1, so a class penalty can only raise an edge's search
// cost above its physical length/base elevation cost; the haversine heuristic
// (scale * HaversineMeters) stays admissible and no class can make a route
// cheaper than its metres.
var DefaultRoadClassFactors = [NumRoadClasses]float64{
	1.0, // RoadClassDefault (forced identity in classFactor)
	1.0, // RoadClassMotorway
	1.0, // RoadClassPrimary
	1.0, // RoadClassSecondary
	1.0, // RoadClassTertiary
	1.4, // RoadClassResidential
	2.0, // RoadClassService
	2.5, // RoadClassMinor
}

// CostWeights parameterizes the elevation and right-of-way cost model. The
// ZERO VALUE is distance-only routing — bit-for-bit the pre-elevation /
// pre-right-of-way engine — so callers that never touch these knobs cannot
// change behaviour by accident.
type CostWeights struct {
	// AscentW is the search-cost surcharge, in pseudo-meters, charged per
	// meter of climb. MUST be >= 0. 0 = climbing is free.
	AscentW float64
	// DescentW is the same for descending, normally much smaller than
	// AscentW. This is the knob that makes "keep going down" worth choosing
	// over "go up and over". MUST be >= 0 and DescentW*MaxGrade < 1.
	DescentW float64
	// MaxGrade clamps |dz/meters| per edge, so no single DEM artifact can
	// dominate a route. Typical roads are <= 0.15. It bounds the influence of
	// ONE edge, not the total climb of a path: a path of n steep edges still
	// accumulates n * meters * (1 + AscentW*MaxGrade). There is no ascent
	// budget in the model.
	MaxGrade float64
	// DeadbandM zeroes elevation deltas whose magnitude is <= this, in
	// meters. SRTM-class DEMs carry several meters of vertical error, and
	// without a deadband, DEM noise reads as grade and reshuffles every flat
	// route. The default is CALIBRATED, not provisional: 3.8 m is the measured
	// p95 of |dz| over 43,673 certifiably-flat edges on the live SJ import
	// (relief-certified, independent of the edge's own dz). Full measurement
	// and justification: defaultElevationDeadbandM in
	// internal/config/config.go and gate G6 of
	// api_plans/[elevation]_calibration_and_rollout_gate.md.
	DeadbandM float64
	// ClassFactors multiplies the edge cost by road-class bucket
	// (Edge.Class). The zero value (all zeros) is identity for every class.
	// Any configured value MUST be 0 (identity) or >= 1 (penalty only);
	// index 0 (RoadClassDefault) is always identity. Ascending values keep
	// the heuristics admissible because no class factor can lower cost.
	ClassFactors [NumRoadClasses]float64
}

// classFactor returns the multiplicative road-class factor for class. Class 0,
// out-of-range buckets and the zero-value profile are all identity (1).
func (w CostWeights) classFactor(class uint8) float64 {
	if class == RoadClassDefault || int(class) >= len(w.ClassFactors) {
		return 1
	}
	f := w.ClassFactors[class]
	if !(f >= 1) {
		return 1
	}
	return f
}

// WithClassFactors returns w with the given road-class factor profile applied.
// The caller is responsible for passing a validated profile; an invalid one is
// still rejected at the public routing boundary (Validate -> flat fallback).
func (w CostWeights) WithClassFactors(factors [NumRoadClasses]float64) CostWeights {
	w.ClassFactors = factors
	return w
}

// HasElevation reports whether w carries any non-zero elevation model. It
// replaces the pre-right-of-way `weights != CostWeights{}` checks in response
// shaping: class-only weights must not claim ElevationAware.
func (w CostWeights) HasElevation() bool {
	return w.AscentW != 0 || w.DescentW != 0 || w.MaxGrade != 0 || w.DeadbandM != 0
}

// Path is a weighted-search result. Meters is the true road length (what the
// API must report); Cost is the elevation-weighted search cost (what the
// search minimized); DurationS is the grade-aware travel time accumulated along
// the same edge walk (flat meters/11 when elevation is off); AscentM/DescentM
// are pre-deadband real metres; Expanded is the number of nodes the A* search
// popped off the open set (the hot-path cost of the weighted heuristic,
// measured by the elevation calibration stage).
type Path struct {
	Nodes     []int64
	Meters    float64
	Cost      float64
	DurationS float64
	AscentM   float64
	DescentM  float64
	Expanded  int
	// Polyline is the road-following geometry in order. For vertex routes it
	// mirrors the node coordinates; for edge-snapped routes it starts at the
	// projected start point and ends at the projected goal point with no raw
	// pin connector. Consecutive duplicate points are omitted.
	Polyline []Point
}

// edgeGrade is the signed grade of an edge under the given weights: deadbanded
// dz divided by meters, clamped to +/-MaxGrade. weightedEdgeCost and the
// duration model both use this exact definition, and zero weights clamp every
// grade to 0 (flat). meters > 0 always (NewGraph drops Cost <= 0).
func edgeGrade(meters, dz float64, w CostWeights) float64 {
	dz = deadband(dz, w.DeadbandM)
	g := dz / meters
	return clamp(g, -w.MaxGrade, w.MaxGrade)
}

// weightedEdgeCost returns the directional cost of traversing one edge u→v of
// length `meters` with a signed elevation delta `dz` (= z(v) - z(u)) meters
// under the given weights.
func weightedEdgeCost(meters, dz float64, w CostWeights) float64 {
	g := edgeGrade(meters, dz, w)
	if g > 0 {
		return meters * (1 + w.AscentW*g) // == meters + w.AscentW*dz
	}
	return meters * (1 + w.DescentW*g)
}

// weightedEdgeCostForClass composes the elevation model with the soft
// road-class preference multiplicatively on the same base cost. Only the
// search weight changes: meters, duration and grade keep reading the physical
// edge length/cost.
func weightedEdgeCostForClass(meters, dz float64, class uint8, w CostWeights) float64 {
	return weightedEdgeCost(meters, dz, w) * w.classFactor(class)
}

// deadband zeroes dz when its magnitude is <= m.
func deadband(dz, m float64) float64 {
	if math.Abs(dz) <= m {
		return 0
	}
	return dz
}

// clamp bounds x to [lo, hi].
func clamp(x, lo, hi float64) float64 {
	if x < lo {
		return lo
	}
	if x > hi {
		return hi
	}
	return x
}

// heuristicScale is the lower-bound factor D = 1 - DescentW*MaxGrade. Zero or
// negative means the weight combination is invalid and MUST be rejected by
// Validate.
//
// Why D is correct (Part 2 of the stage — the obligation this model discharges):
//
// The A* heuristic is plain haversine, which lower-bounds DISTANCE. If any edge
// cost can be LESS than its meters, haversine stops being a lower bound on the
// weighted cost, and A* silently returns suboptimal paths. Since the descent
// grade is clamped to -MaxGrade, every edge satisfies
//
//	cost = meters·(1 + w·g) >= meters·(1 + DescentW·(-MaxGrade)) = D·meters.
//
// Admissible: for any path P from n to the goal, cost(P) >= D·len(P); a road
// path is never shorter than the straight line, so len(P) >= haversine(n, goal),
// hence h(n) = D·haversine(n, goal) <= cost(P).
//
// Consistent: haversine(u,goal) <= meters(u,v) + haversine(v,goal) by the
// triangle inequality, so h(u) = D·haversine(u,goal) <= D·meters(u,v) + h(v)
// <= cost(u,v) + h(v). The right-of-way road-class factor is >= 1, so it can
// only raise cost(u,v) above the elevation base cost and never invalidates
// this lower bound.
//
// Non-negative costs: D > 0 ⟹ every cost >= D·meters > 0, so A* terminates and
// each node expands at most once. Therefore validate requires D > 0.
func (w CostWeights) heuristicScale() float64 { return 1 - w.DescentW*w.MaxGrade }

// Validate reports whether the weights admit a correct A* search. It rejects:
//
//   - AscentW < 0 or DescentW < 0. The sign check is NOT optional: the Part 2
//     proof needs the lower bound on BOTH branches, and a negative weight
//     silently inverts it. With DescentW = -0.3, MaxGrade = 0.15 the scale
//     becomes 1.045, so the heuristic claims cost >= 1.045 * haversine while a
//     descent edge costs LESS than meters — inadmissible AND inconsistent.
//   - DescentW*MaxGrade >= 1 (D <= 0: costs collapse to zero and the search
//     degenerates).
//   - MaxGrade < 0.
//   - any of the four fields being NaN or +/-Inf.
func (w CostWeights) Validate() error {
	if math.IsNaN(w.AscentW) || math.IsInf(w.AscentW, 0) {
		return fmt.Errorf("AscentW is not finite: %v", w.AscentW)
	}
	if math.IsNaN(w.DescentW) || math.IsInf(w.DescentW, 0) {
		return fmt.Errorf("DescentW is not finite: %v", w.DescentW)
	}
	if math.IsNaN(w.MaxGrade) || math.IsInf(w.MaxGrade, 0) {
		return fmt.Errorf("MaxGrade is not finite: %v", w.MaxGrade)
	}
	if math.IsNaN(w.DeadbandM) || math.IsInf(w.DeadbandM, 0) {
		return fmt.Errorf("DeadbandM is not finite: %v", w.DeadbandM)
	}
	if w.AscentW < 0 {
		return fmt.Errorf("AscentW must be >= 0, got %v", w.AscentW)
	}
	if w.DescentW < 0 {
		return fmt.Errorf("DescentW must be >= 0, got %v", w.DescentW)
	}
	if w.MaxGrade < 0 {
		return fmt.Errorf("MaxGrade must be >= 0, got %v", w.MaxGrade)
	}
	if w.heuristicScale() <= 0 {
		return fmt.Errorf("DescentW*MaxGrade must be < 1 (got DescentW=%v, MaxGrade=%v)",
			w.DescentW, w.MaxGrade)
	}
	for i, f := range w.ClassFactors {
		if math.IsNaN(f) || math.IsInf(f, 0) {
			return fmt.Errorf("ClassFactors[%d] is not finite: %v", i, f)
		}
		if i == int(RoadClassDefault) {
			if f != 0 && f != 1 {
				return fmt.Errorf("ClassFactors[0] must be 0 or 1 (identity), got %v", f)
			}
			continue
		}
		if f != 0 && f < 1 {
			return fmt.Errorf("ClassFactors[%d] must be 0 (identity) or >= 1, got %v", i, f)
		}
	}
	return nil
}
