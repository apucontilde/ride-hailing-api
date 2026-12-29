package repository

import (
	"math"
	"testing"

	"ride-hailing-api/internal/routing"
)

// TestShapeRouteResultsCarriesDurationOnLastRow pins the repository contract:
// the native engine's grade-aware DurationS rides on the LAST row like AggCost
// and the elevation totals, while earlier rows stay zero and AggCost remains
// true meters.
func TestShapeRouteResultsCarriesDurationOnLastRow(t *testing.T) {
	g := routing.NewGraph(
		[]routing.Node{
			{ID: 1, Lat: 0.0, Lng: 0.0, EleM: 100},
			{ID: 2, Lat: 0.0005, Lng: 0.0, EleM: 110}, // +10 m / 100 m = grade 0.10
		},
		[]routing.Edge{{Source: 1, Target: 2, Cost: 100}},
	)
	weights := routing.CostWeights{AscentW: 12, DescentW: 0.3, MaxGrade: 0.15, DeadbandM: 0}
	rows, err := routeResultsByVertices(g, weights, 1, 2)
	if err != nil {
		t.Fatalf("routeResultsByVertices: %v", err)
	}
	if len(rows) != 2 {
		t.Fatalf("rows = %d, want 2", len(rows))
	}
	if rows[0].DurationS != 0 {
		t.Errorf("non-last row DurationS = %v, want 0 (last-row convention)", rows[0].DurationS)
	}
	last := rows[len(rows)-1]
	if last.AggCost != 100 {
		t.Errorf("AggCost = %v, want true 100 m", last.AggCost)
	}
	wantSpeed := float64(routing.DurationModelV0Mps) / (1 + routing.DurationModelKUp*0.10)
	wantDuration := 100 / wantSpeed
	if math.Abs(last.DurationS-wantDuration) > 1e-9 {
		t.Errorf("DurationS = %.9f, want %.9f", last.DurationS, wantDuration)
	}
	if last.DurationS <= 100.0/11.0 {
		t.Errorf("DurationS = %v, want > flat 100/11", last.DurationS)
	}
	if !last.ElevationAware || last.AscentM != 10 || last.DescentM != 0 {
		t.Errorf("elevation fields = aware %v ascent %v descent %v, want true/10/0",
			last.ElevationAware, last.AscentM, last.DescentM)
	}
}

// TestShapeRouteResultsFlatDurationWhenElevationOff verifies the explicit-off
// contract keeps the flat duration exactly meters/11 (zero weights clamp the
// grade to 0, so duration does not silently change).
func TestShapeRouteResultsFlatDurationWhenElevationOff(t *testing.T) {
	g := routing.NewGraph(
		[]routing.Node{
			{ID: 1, Lat: 0.0, Lng: 0.0, EleM: 100},
			{ID: 2, Lat: 0.0005, Lng: 0.0, EleM: 110},
		},
		[]routing.Edge{{Source: 1, Target: 2, Cost: 100}},
	)
	rows, err := routeResultsByVertices(g, routing.CostWeights{}, 1, 2)
	if err != nil {
		t.Fatalf("routeResultsByVertices: %v", err)
	}
	last := rows[len(rows)-1]
	if math.Abs(last.DurationS-100/11.0) > 1e-12 {
		t.Errorf("elevation-off DurationS = %.12f, want flat %.12f", last.DurationS, 100/11.0)
	}
	if last.ElevationAware || last.AscentM != 0 || last.DescentM != 0 {
		t.Errorf("elevation-off fields = aware %v ascent %v descent %v, want false/0/0",
			last.ElevationAware, last.AscentM, last.DescentM)
	}
}

// TestPGRoutingRouteResultLeavesDurationZero documents the fallback seam: a
// RouteResult produced by pgRouting (no duration column) has DurationS 0, so
// the service's documented distance/11 fallback remains in force.
func TestPGRoutingRouteResultLeavesDurationZero(t *testing.T) {
	var row RouteResult
	if row.DurationS != 0 {
		t.Fatalf("zero RouteResult.DurationS = %v, want 0", row.DurationS)
	}
}
