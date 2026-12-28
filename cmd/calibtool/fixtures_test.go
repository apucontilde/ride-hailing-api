package main

import (
	"testing"
	"time"

	"ride-hailing-api/internal/routing"
)

const (
	n1Lat, n1Lng = 9.9300, -84.0800
	n2Lat, n2Lng = 9.9305, -84.0800
	n3Lat, n3Lng = 9.9310, -84.0800
)

func testRegionGraph() *RegionGraph {
	nodes := []routing.Node{
		{ID: 1, Lat: n1Lat, Lng: n1Lng, EleM: 100},
		{ID: 2, Lat: n2Lat, Lng: n2Lng, EleM: 110},
		{ID: 3, Lat: n3Lat, Lng: n3Lng, EleM: 90},
	}
	edges := []graphEdge{
		{ID: 101, Source: 1, Target: 2, Cost: 100},
		{ID: 102, Source: 2, Target: 3, Cost: 100},
	}
	known := map[int64]bool{1: true, 2: true, 3: true}
	return buildRegionGraph("r1", [4]float64{-84.5, 9.0, -83.5, 10.2}, "", nodes, edges, known, 0.99, []string{"test"})
}

func testParams() Params {
	return Params{
		SplitSeed:       defaultSplitSeed,
		FitFraction:     defaultFitFraction,
		BinWidth:        defaultBinWidth,
		MaxGrade:        defaultMaxGrade,
		DeadbandM:       defaultDeadbandM,
		SnapToleranceM:  defaultSnapToleranceM,
		MinSpeedMps:     defaultMinSpeedMps,
		MaxSpeedMps:     defaultMaxSpeedMps,
		MinSegmentsBin:  1,
		MinDistanceBinM: 1,
		MinRidesPerBin:  1,
	}
}

func makeRide(id string) RideInput {
	dur := 11
	dist := 111.2
	return RideInput{
		ID: id, Status: "completed", ActualDurationS: &dur, ActualDistanceM: &dist,
		FareRegionID: "r1", PickupLat: n1Lat, PickupLng: n1Lng,
	}
}

func fixAt(rideID, id string, lat, lng float64, at time.Time) FixInput {
	return FixInput{ID: id, RideID: rideID, Lat: lat, Lng: lng, RecordedAt: at}
}

func baseTime() time.Time {
	return time.Date(2026, 12, 1, 12, 0, 0, 0, time.UTC)
}

// findRideIDsForSplits returns deterministic synthetic ride ids that land in
// the requested splits under the default seed, so tests can exercise both
// fit and holdout without real DB data.
func findRideIDsForSplits(t *testing.T, p Params, wantFit, wantHoldout int) []string {
	t.Helper()
	out := make([]string, 0, wantFit+wantHoldout)
	fits, holds := 0, 0
	for i := 0; i < 100000 && (fits < wantFit || holds < wantHoldout); i++ {
		id := "ride-" + string(rune('a'+i%26)) + "-" + itoa(i)
		sp := assignSplit(id, p.SplitSeed, p.FitFraction)
		if sp == "fit" && fits < wantFit {
			fits++
			out = append(out, id)
		} else if sp == "holdout" && holds < wantHoldout {
			holds++
			out = append(out, id)
		}
	}
	if len(out) != wantFit+wantHoldout {
		t.Fatalf("could not find ride ids for splits")
	}
	return out
}

func itoa(n int) string {
	if n == 0 {
		return "0"
	}
	neg := n < 0
	if neg {
		n = -n
	}
	var b [20]byte
	i := len(b)
	for n > 0 {
		i--
		b[i] = byte('0' + n%10)
		n /= 10
	}
	if neg {
		i--
		b[i] = '-'
	}
	return string(b[i:])
}
