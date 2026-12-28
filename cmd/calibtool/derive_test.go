package main

import (
	"math"
	"strings"
	"testing"
	"time"

	"ride-hailing-api/internal/model"
	"ride-hailing-api/internal/routing"
	"ride-hailing-api/internal/service"
)

func TestGatesMatchServiceDrivenDistanceMeters(t *testing.T) {
	base := baseTime()
	rideID := "gate-ride"
	fixes := []FixInput{
		fixAt(rideID, "1", n1Lat, n1Lng, base),
		fixAt(rideID, "2", n2Lat, n2Lng, base.Add(5*time.Second)),
		fixAt(rideID, "3", n2Lat, n2Lng, base.Add(6*time.Second)),          // jitter
		fixAt(rideID, "4", n1Lat, n1Lng, base.Add(6*time.Second)),          // non-increasing (same instant)
		fixAt(rideID, "5", n2Lat, n2Lng, base.Add(6500*time.Millisecond)),  // teleport
		fixAt(rideID, "6", n3Lat, n3Lng, base.Add(11500*time.Millisecond)), // re-anchored accept
	}
	modelFixes := make([]model.RideTrackPoint, 0, len(fixes))
	for _, f := range fixes {
		modelFixes = append(modelFixes, model.RideTrackPoint{
			ID: f.ID, RideID: f.RideID, Lat: f.Lat, Lng: f.Lng, RecordedAt: f.RecordedAt,
		})
	}
	wantTotal := service.DrivenDistanceMeters(modelFixes)
	if wantTotal == nil {
		t.Fatal("service returned nil distance for a usable trace")
	}

	var ourAcceptedTotal float64
	acceptedCount := 0
	reasons := map[string]int{}
	for i := 1; i < len(fixes); i++ {
		_, seg, _, reason := classifyGate(fixes[i-1], fixes[i])
		if reason == "" {
			ourAcceptedTotal += seg
			acceptedCount++
		} else {
			reasons[reason]++
		}
	}
	if math.Abs(ourAcceptedTotal-*wantTotal) > 1e-9 {
		t.Fatalf("gate distance=%v want service=%v", ourAcceptedTotal, *wantTotal)
	}
	if acceptedCount != 2 {
		t.Fatalf("accepted gate segments=%d want 2", acceptedCount)
	}
	if reasons["jitter"] != 1 || reasons["non_increasing_timestamp"] != 1 || reasons["teleport"] != 1 {
		t.Fatalf("gate reasons=%v want one jitter/non_increasing/teleport", reasons)
	}
}

func TestDeriveRecordsGatedOutFixesAsExcluded(t *testing.T) {
	base := baseTime()
	rideID := "gate-ride"
	p := testParams()
	input := DeriveInput{
		Rides:   []RideInput{makeRide(rideID)},
		Regions: []*RegionGraph{testRegionGraph()},
		Fixes: []FixInput{
			fixAt(rideID, "1", n1Lat, n1Lng, base),
			fixAt(rideID, "2", n2Lat, n2Lng, base.Add(5*time.Second)),
			fixAt(rideID, "3", n2Lat, n2Lng, base.Add(6*time.Second)),
			fixAt(rideID, "4", n2Lat, n2Lng, base.Add(4*time.Second)), // sorted out of order: dt<=0
		},
	}
	res, err := deriveDataset(input, p)
	if err != nil {
		t.Fatalf("derive: %v", err)
	}
	if len(res.Segments) != 3 {
		t.Fatalf("segments=%d want 3 (all consecutive pairs recorded)", len(res.Segments))
	}
	if res.Segments[0].Accepted != true || res.Segments[0].MatchedEdgeID == nil || *res.Segments[0].MatchedEdgeID != 101 {
		t.Fatalf("first segment should be accepted matched edge 101: %+v", res.Segments[0])
	}
	gateExcluded := 0
	for _, r := range res.Segments[1:] {
		if r.Accepted {
			t.Fatalf("gated segment must not be accepted: %+v", r)
		}
		if isGateExclusion(r.Exclusion) {
			gateExcluded++
		}
	}
	if gateExcluded != 2 {
		t.Fatalf("gate-excluded rows=%d want 2 (jitter + non-increasing)", gateExcluded)
	}
}

func TestDeriveOutlierPolicyAndDuplicateEdge(t *testing.T) {
	base := baseTime()
	rg := testRegionGraph()
	p := testParams()

	// Low and high road-speed outliers (both pass the 3m/60mps tracking gate).
	outID := "outlier-ride"
	outRes, err := deriveDataset(DeriveInput{
		Rides:   []RideInput{makeRide(outID)},
		Regions: []*RegionGraph{rg},
		Fixes: []FixInput{
			fixAt(outID, "1", n1Lat, n1Lng, base),
			fixAt(outID, "2", n2Lat, n2Lng, base.Add(100*time.Second)),         // ~0.556 m/s < 1
			fixAt(outID, "3", n3Lat, n3Lng, base.Add(101100*time.Millisecond)), // ~50.5 m/s > 45 but < 60
		},
	}, p)
	if err != nil {
		t.Fatalf("derive outliers: %v", err)
	}
	if len(outRes.Segments) != 2 {
		t.Fatalf("outlier rows=%d want 2", len(outRes.Segments))
	}
	if outRes.Segments[0].Exclusion != "speed_outlier_low" || outRes.Segments[0].OutlierClass != "low_speed" {
		t.Fatalf("first outlier row=%+v", outRes.Segments[0])
	}
	if outRes.Segments[1].Exclusion != "speed_outlier_high" || outRes.Segments[1].OutlierClass != "high_speed" {
		t.Fatalf("second outlier row=%+v", outRes.Segments[1])
	}
	if outRes.Counts.SegmentsAccepted != 0 || outRes.Counts.TrimmedSegments != 2 {
		t.Fatalf("accepted=%d trimmed=%d want 0/2", outRes.Counts.SegmentsAccepted, outRes.Counts.TrimmedSegments)
	}
	if outRes.Counts.TrimmedFraction != 1 {
		t.Fatalf("trimmed fraction=%v want 1", outRes.Counts.TrimmedFraction)
	}

	// Circling driver: second pass over the same edge is recorded but downgraded.
	dupID := "dup-ride"
	dupRes, err := deriveDataset(DeriveInput{
		Rides:   []RideInput{makeRide(dupID)},
		Regions: []*RegionGraph{rg},
		Fixes: []FixInput{
			fixAt(dupID, "1", n1Lat, n1Lng, base),
			fixAt(dupID, "2", n2Lat, n2Lng, base.Add(5*time.Second)),
			fixAt(dupID, "3", n1Lat, n1Lng, base.Add(10*time.Second)),
		},
	}, p)
	if err != nil {
		t.Fatalf("derive duplicate: %v", err)
	}
	if dupRes.Segments[0].Accepted != true {
		t.Fatalf("first pass should be accepted")
	}
	if dupRes.Segments[1].Accepted || dupRes.Segments[1].Exclusion != "duplicate_edge" {
		t.Fatalf("second pass should be duplicate_edge, got accepted=%v exclusion=%q",
			dupRes.Segments[1].Accepted, dupRes.Segments[1].Exclusion)
	}
	if dupRes.Counts.SegmentsDuplicateEdge != 1 {
		t.Fatalf("duplicate count=%d want 1", dupRes.Counts.SegmentsDuplicateEdge)
	}
	if dupRes.Counts.SegmentsAccepted != 1 {
		t.Fatalf("accepted count=%d want 1", dupRes.Counts.SegmentsAccepted)
	}
}

func TestDeriveGradeDeadbandAndBins(t *testing.T) {
	base := baseTime()
	rg := testRegionGraph()
	p := testParams()
	rideID := "grade-ride"
	res, err := deriveDataset(DeriveInput{
		Rides:   []RideInput{makeRide(rideID)},
		Regions: []*RegionGraph{rg},
		Fixes: []FixInput{
			fixAt(rideID, "1", n1Lat, n1Lng, base),
			fixAt(rideID, "2", n2Lat, n2Lng, base.Add(5*time.Second)),
			fixAt(rideID, "3", n3Lat, n3Lng, base.Add(10*time.Second)),
		},
	}, p)
	if err != nil {
		t.Fatalf("derive grade: %v", err)
	}
	if len(res.Segments) != 2 {
		t.Fatalf("segments=%d want 2", len(res.Segments))
	}
	s0, s1 := res.Segments[0], res.Segments[1]
	if s0.Grade == nil || math.Abs(*s0.Grade-0.10) > 1e-9 {
		t.Fatalf("seg0 grade=%v want 0.10", s0.Grade)
	}
	if s1.Grade == nil || math.Abs(*s1.Grade+0.15) > 1e-9 {
		t.Fatalf("seg1 grade=%v want -0.15", s1.Grade)
	}
	if s0.GradeBin != "[0.100000,0.110000)" {
		t.Fatalf("seg0 bin=%q", s0.GradeBin)
	}
	if s1.GradeBin != "[-0.150000,-0.140000)" {
		t.Fatalf("seg1 bin=%q", s1.GradeBin)
	}
	if *s0.DZ != 10 || *s1.RawDZ != -20 {
		t.Fatalf("dz fields seg0=%v seg1 raw=%v", *s0.DZ, *s1.RawDZ)
	}
	// Bins include accepted distance and fixed width row count 32*3.
	if len(res.Bins) != 32*3 {
		t.Fatalf("bin rows=%d want %d", len(res.Bins), 32*3)
	}
}

func TestDeriveAmbiguousAttribution(t *testing.T) {
	base := baseTime()
	nodes := []routing.Node{
		{ID: 1, Lat: n1Lat, Lng: n1Lng, EleM: 100},
		{ID: 2, Lat: n2Lat, Lng: n1Lng, EleM: 110},
		{ID: 3, Lat: n1Lat, Lng: n1Lng + 0.0005, EleM: 100},
		{ID: 4, Lat: n2Lat, Lng: n1Lng + 0.0005, EleM: 90},
	}
	edges := []graphEdge{
		{ID: 201, Source: 1, Target: 2, Cost: 100},
		{ID: 202, Source: 3, Target: 4, Cost: 100},
	}
	known := map[int64]bool{1: true, 2: true, 3: true, 4: true}
	rg := buildRegionGraph("amb", [4]float64{-84.5, 9.0, -83.5, 10.2}, "", nodes, edges, known, 0.99, nil)
	rideID := "amb-ride"
	res, err := deriveDataset(DeriveInput{
		Rides:   []RideInput{makeRide(rideID)},
		Regions: []*RegionGraph{rg},
		Fixes: []FixInput{
			fixAt(rideID, "1", n1Lat, n1Lng, base),
			fixAt(rideID, "2", n2Lat+0.00005, n1Lng+0.0005, base.Add(5*time.Second)),
		},
	}, testParams())
	if err != nil {
		t.Fatalf("derive ambiguous: %v", err)
	}
	if len(res.Segments) != 1 {
		t.Fatalf("segments=%d", len(res.Segments))
	}
	s := res.Segments[0]
	if s.MatchStatus != "ambiguous" || !s.Accepted {
		t.Fatalf("status=%q accepted=%v want ambiguous accepted", s.MatchStatus, s.Accepted)
	}
	if s.MatchedEdgeID == nil || *s.MatchedEdgeID != 202 || s.AlternateEdgeID == nil || *s.AlternateEdgeID != 201 {
		t.Fatalf("edge=%v alt=%v want 202/201", s.MatchedEdgeID, s.AlternateEdgeID)
	}
	if res.Counts.AcceptedDistanceAmbiguousM <= 0 || res.Counts.GradeMatchedFractionAcceptedDist != 0 {
		t.Fatalf("ambiguous distance accounting wrong: %+v", res.Counts)
	}
}

func TestDeriveAcceptanceBarMetAndBlocked(t *testing.T) {
	base := baseTime()
	rg := testRegionGraph()
	p := testParams()
	p.MinSegmentsBin = 500
	p.MinDistanceBinM = 100000
	p.MinRidesPerBin = 20
	blocked, err := deriveDataset(DeriveInput{
		Rides:   []RideInput{makeRide("blocked-ride")},
		Regions: []*RegionGraph{rg},
		Fixes: []FixInput{
			fixAt("blocked-ride", "1", n1Lat, n1Lng, base),
			fixAt("blocked-ride", "2", n2Lat, n2Lng, base.Add(5*time.Second)),
		},
	}, p)
	if err != nil {
		t.Fatalf("derive blocked: %v", err)
	}
	if blocked.Acceptance.Met || !blocked.Acceptance.Blocked {
		t.Fatalf("expected blocked acceptance: %+v", blocked.Acceptance)
	}
	if blocked.Acceptance.PopulatedBins != 1 || len(blocked.Acceptance.UnderPopulatedBins) != 1 {
		t.Fatalf("populated=%d under=%v", blocked.Acceptance.PopulatedBins, blocked.Acceptance.UnderPopulatedBins)
	}
	if len(blocked.Acceptance.Reasons) == 0 || !strings.Contains(blocked.Acceptance.Reasons[0], "bin [0.100000,0.110000)") {
		t.Fatalf("reasons=%v", blocked.Acceptance.Reasons)
	}
	if len(blocked.Acceptance.DirectionalRideCountShortfalls) == 0 {
		t.Fatalf("expected directional ride-count shortfall")
	}

	// Tiny synthetic bar: one fit ride and one holdout ride on the same uphill
	// edge clears the configured bar, so met=true is reachable and tested.
	p2 := testParams()
	ids := findRideIDsForSplits(t, p2, 1, 1)
	rides := []RideInput{makeRide(ids[0]), makeRide(ids[1])}
	fixes := make([]FixInput, 0, 4)
	for i, id := range ids {
		fixes = append(fixes,
			fixAt(id, itoa(i*2+1), n1Lat, n1Lng, base),
			fixAt(id, itoa(i*2+2), n2Lat, n2Lng, base.Add(5*time.Second)),
		)
	}
	met, err := deriveDataset(DeriveInput{Rides: rides, Regions: []*RegionGraph{rg}, Fixes: fixes}, p2)
	if err != nil {
		t.Fatalf("derive met: %v", err)
	}
	if !met.Acceptance.Met || met.Acceptance.Blocked {
		t.Fatalf("expected met acceptance, got %+v", met.Acceptance)
	}
	if met.Counts.QualifyingRidesFit != 1 || met.Counts.QualifyingRidesHoldout != 1 {
		t.Fatalf("split rides fit=%d holdout=%d", met.Counts.QualifyingRidesFit, met.Counts.QualifyingRidesHoldout)
	}
}

func TestDeriveExclusionsCrossRegionUncoveredAndMissingActuals(t *testing.T) {
	base := baseTime()
	rg := testRegionGraph()

	// Missing actuals: no rows emitted, counted separately.
	noDur := makeRide("missing-actuals")
	noDur.ActualDurationS = nil
	res, err := deriveDataset(DeriveInput{
		Rides:   []RideInput{noDur},
		Regions: []*RegionGraph{rg},
		Fixes: []FixInput{
			fixAt(noDur.ID, "1", n1Lat, n1Lng, base),
			fixAt(noDur.ID, "2", n2Lat, n2Lng, base.Add(5*time.Second)),
		},
	}, testParams())
	if err != nil {
		t.Fatalf("derive missing actuals: %v", err)
	}
	if res.Counts.RidesMissingActuals != 1 || len(res.Segments) != 0 || res.Counts.QualifyingRides != 0 {
		t.Fatalf("missing actuals accounting: counts=%+v rows=%d", res.Counts, len(res.Segments))
	}

	// Pickup uncovered: ride excluded, segment row still recorded with reason.
	uncovered := makeRide("uncovered-ride")
	uncovered.PickupLat, uncovered.PickupLng = 9.95, -84.0
	resU, err := deriveDataset(DeriveInput{
		Rides:   []RideInput{uncovered},
		Regions: []*RegionGraph{rg},
		Fixes: []FixInput{
			fixAt(uncovered.ID, "1", n1Lat, n1Lng, base),
			fixAt(uncovered.ID, "2", n2Lat, n2Lng, base.Add(5*time.Second)),
		},
	}, testParams())
	if err != nil {
		t.Fatalf("derive uncovered: %v", err)
	}
	if len(resU.Segments) != 1 || resU.Segments[0].Accepted || resU.Segments[0].Exclusion != "uncovered" {
		t.Fatalf("uncovered rows=%+v", resU.Segments)
	}
	if resU.Segments[0].RideEligible {
		t.Fatalf("uncovered ride must not be eligible")
	}

	// Cross-region: pickup resolves to a second region whose graph is far from
	// the trace, so the segment fails the same-region snap rule.
	nodes2 := []routing.Node{
		{ID: 11, Lat: 9.95, Lng: -84.0, EleM: 50},
		{ID: 12, Lat: 9.9505, Lng: -84.0, EleM: 55},
	}
	edges2 := []graphEdge{{ID: 501, Source: 11, Target: 12, Cost: 100}}
	rg2 := buildRegionGraph("r2", [4]float64{-84.5, 9.0, -83.5, 10.2}, "", nodes2, edges2,
		map[int64]bool{11: true, 12: true}, 0.99, nil)
	cross := makeRide("cross-ride")
	cross.PickupLat, cross.PickupLng = 9.95, -84.0
	resC, err := deriveDataset(DeriveInput{
		Rides:   []RideInput{cross},
		Regions: []*RegionGraph{rg, rg2},
		Fixes: []FixInput{
			fixAt(cross.ID, "1", n1Lat, n1Lng, base),
			fixAt(cross.ID, "2", n2Lat, n2Lng, base.Add(5*time.Second)),
		},
	}, testParams())
	if err != nil {
		t.Fatalf("derive cross: %v", err)
	}
	if resC.Counts.QualifyingRides != 0 || len(resC.Segments) != 1 {
		t.Fatalf("cross counts=%+v rows=%d", resC.Counts, len(resC.Segments))
	}
	if resC.Segments[0].Exclusion != "cross_region" {
		t.Fatalf("cross exclusion=%q want cross_region", resC.Segments[0].Exclusion)
	}
}
