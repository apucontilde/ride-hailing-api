package service

import (
	"math"
	"testing"

	"ride-hailing-api/internal/model"
	"ride-hailing-api/internal/repository"
)

// TestRouteInfoUsesSuppliedDuration verifies the grade-aware DurationS from the
// repository wins over the flat distance/avgSpeedMps fallback.
func TestRouteInfoUsesSuppliedDuration(t *testing.T) {
	nodes := []repository.RouteResult{
		{NodeID: 1, NodeSeq: 0, Lat: 9.9400, Lng: -84.0800},
		{NodeID: 2, NodeSeq: 1, Lat: 9.9433, Lng: -84.0733, AggCost: 5000,
			DurationS: 612.9, AscentM: 412, DescentM: 388, ElevationAware: true},
	}
	got, err := routeInfo(sjPin[0], sjPin[1], sjDropPin[0], sjDropPin[1], nodes)
	if err != nil {
		t.Fatalf("routeInfo: %v", err)
	}
	if got.DistanceMeters != 5000 || got.DurationSecs != 612 {
		t.Errorf("distance/duration = %d/%d, want 5000/612 (truncated supplied DurationS)",
			got.DistanceMeters, got.DurationSecs)
	}
	if got.AscentM != 412 || got.DescentM != 388 || !got.ElevationAware {
		t.Errorf("elevation totals = %v/%v aware=%v, want 412/388 true",
			got.AscentM, got.DescentM, got.ElevationAware)
	}
}

// TestRouteInfoFallsBackWhenDurationMissing verifies repositories that supply
// no duration (0) keep the documented flat distance/avgSpeedMps fallback.
func TestRouteInfoFallsBackWhenDurationMissing(t *testing.T) {
	nodes := []repository.RouteResult{
		{NodeID: 1, NodeSeq: 0, Lat: 9.9400, Lng: -84.0800},
		{NodeID: 2, NodeSeq: 1, Lat: 9.9433, Lng: -84.0733, AggCost: 5000},
	}
	got, err := routeInfo(sjPin[0], sjPin[1], sjDropPin[0], sjDropPin[1], nodes)
	if err != nil {
		t.Fatalf("routeInfo: %v", err)
	}
	if got.DurationSecs != 5000/avgSpeedMps {
		t.Errorf("fallback duration = %d, want %d", got.DurationSecs, 5000/avgSpeedMps)
	}
}

// TestGetRouteUsesGradeAwareDurationFromRepo drives the full service path with
// a repo-supplied grade-aware duration.
func TestGetRouteUsesGradeAwareDurationFromRepo(t *testing.T) {
	repo := &mockNavRepo{
		pathFunc: func(_, _, _, _ float64) ([]repository.RouteResult, error) {
			return []repository.RouteResult{
				{NodeID: 1, AggCost: 0},
				{NodeID: 2, AggCost: 5000, DurationS: 777, AscentM: 100, DescentM: 50, ElevationAware: true},
			}, nil
		},
	}
	svc := NewNavigationService(repo)
	got, err := svc.GetRoute(0, 0, 0, 0)
	if err != nil {
		t.Fatalf("GetRoute: %v", err)
	}
	if got.DistanceMeters != 5000 || got.DurationSecs != 777 {
		t.Errorf("distance/duration = %d/%d, want 5000/777", got.DistanceMeters, got.DurationSecs)
	}
}

// TestGetItineraryRouteSumsSuppliedDurations checks multi-leg aggregation uses
// each leg's grade-aware duration and passes it to the additive leg breakdown.
func TestGetItineraryRouteSumsSuppliedDurations(t *testing.T) {
	svc := legNav(
		legSpec{distance: 5000, duration: 612, ascent: 100, elevationAware: true},
		legSpec{distance: 3000, duration: 420, ascent: 50, elevationAware: true},
	)
	got, err := svc.GetItineraryRoute([]model.LatLng{
		{Lat: 9.93, Lng: -84.08},
		{Lat: 9.935, Lng: -84.077},
		{Lat: 9.94, Lng: -84.07},
	})
	if err != nil {
		t.Fatalf("GetItineraryRoute: %v", err)
	}
	if got.DistanceMeters != 8000 {
		t.Errorf("distance = %d, want 8000", got.DistanceMeters)
	}
	if got.DurationSecs != 612+420 {
		t.Errorf("duration = %d, want summed grade-aware 1032", got.DurationSecs)
	}
	if len(got.Legs) != 2 || got.Legs[0].DurationSecs != 612 || got.Legs[1].DurationSecs != 420 {
		t.Errorf("leg durations = %+v, want 612 then 420", got.Legs)
	}
}

// TestEstimateRouteRemainsFlat confirms the no-coverage straight-line estimate
// keeps distance/avgSpeedMps (no grade data exists for an estimate).
func TestEstimateRouteRemainsFlat(t *testing.T) {
	got := estimateRoute(sjPin[0], sjPin[1], sjDropPin[0], sjDropPin[1])
	if got.DurationSecs != got.DistanceMeters/avgSpeedMps {
		t.Errorf("estimate duration = %d, want flat %d", got.DurationSecs, got.DistanceMeters/avgSpeedMps)
	}
}

// TestFareTimeComponentFollowsGradeAwareDuration pins the intended quote change:
// the fare time component prices the supplied grade-aware duration, not the
// flat distance/11 value.
func TestFareTimeComponentFollowsGradeAwareDuration(t *testing.T) {
	navRepo := &mockNavRepo{
		pathFunc: func(_, _, _, _ float64) ([]repository.RouteResult, error) {
			return []repository.RouteResult{
				{NodeID: 1, AggCost: 0},
				{NodeID: 2, AggCost: 5000, DurationS: 600, ElevationAware: true, AscentM: 100},
			}, nil
		},
	}
	svc := NewFareService(fixedRouteGeo(10), NewNavigationService(navRepo), newFakeFareRepo(), testFareConfig())

	est, err := svc.CalculateEstimate(9.93, -84.08, 9.94, -84.07, "sedan")
	if err != nil {
		t.Fatalf("CalculateEstimate: %v", err)
	}
	// sedan card: base 500c, 750c for 5 km, time = (600/60)*50c = 500c.
	// total = round((500+750+500)*1.0) = 1750c = $17.50 (flat 454s was $16.28).
	if math.Abs(est.TimeFare-5.0) > 1e-9 {
		t.Errorf("TimeFare = %v, want 5.00 from 600 s at $0.50/min", est.TimeFare)
	}
	if est.Total != 17.50 {
		t.Errorf("Total = %v, want 17.50 (time fare prices grade-aware duration)", est.Total)
	}
	if len(est.Legs) != 1 || est.Legs[0].DurationSecs != 600 || math.Abs(est.Legs[0].TimeFare-5.0) > 1e-9 {
		t.Errorf("legs = %+v, want one 600 s leg with time fare 5.00", est.Legs)
	}
	if est.Breakdown.SubtotalMinor != 1750 {
		t.Errorf("subtotal minor = %d, want 1750", est.Breakdown.SubtotalMinor)
	}
}
