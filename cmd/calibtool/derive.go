package main

import (
	"crypto/sha256"
	"encoding/binary"
	"fmt"
	"math"
	"sort"
	"time"

	"ride-hailing-api/internal/routing"
)

type gradeBin struct {
	Index     int
	Label     string
	Lo        *float64
	Hi        *float64
	Direction string
}

func floatPtr(v float64) *float64 { return &v }

func buildGradeBins(maxGrade, width float64) ([]gradeBin, error) {
	if !(maxGrade > 0) || math.IsNaN(maxGrade) || math.IsInf(maxGrade, 0) {
		return nil, fmt.Errorf("max-grade must be finite and > 0")
	}
	if !(width > 0) || math.IsNaN(width) || math.IsInf(width, 0) {
		return nil, fmt.Errorf("bin-width must be finite and > 0")
	}
	span := 2 * maxGrade
	n := int(math.Round(span / width))
	if n < 1 || n > 1000 {
		return nil, fmt.Errorf("grade range [-%v,%v] / bin-width %v gives %d bins (want 1..1000)", maxGrade, maxGrade, width, n)
	}
	if math.Abs(span-float64(n)*width) > 1e-9 {
		return nil, fmt.Errorf("2*max-grade (%v) must be an integer multiple of bin-width (%v)", span, width)
	}

	bins := make([]gradeBin, 0, n+2)
	// Underflow bin (< -maxGrade).
	underHi := -maxGrade
	bins = append(bins, gradeBin{
		Index: 0, Label: fmt.Sprintf("<%s", formatFixed(-maxGrade, 6)),
		Hi: floatPtr(underHi), Direction: "downhill",
	})
	for i := 0; i < n; i++ {
		lo := -maxGrade + float64(i)*width
		hi := lo + width
		label := fmt.Sprintf("[%s,%s)", formatFixed(lo, 6), formatFixed(hi, 6))
		dir := ""
		if lo >= 0 {
			dir = "uphill"
		} else if hi <= 0 {
			dir = "downhill"
		}
		bins = append(bins, gradeBin{
			Index: i + 1, Label: label,
			Lo: floatPtr(lo), Hi: floatPtr(hi), Direction: dir,
		})
	}
	overLo := maxGrade
	bins = append(bins, gradeBin{
		Index: n + 1, Label: fmt.Sprintf(">%s", formatFixed(maxGrade, 6)),
		Lo: floatPtr(overLo), Direction: "uphill",
	})
	return bins, nil
}

func binForGrade(bins []gradeBin, grade, maxGrade, width float64) (int, string) {
	if grade < -maxGrade {
		return 0, bins[0].Label
	}
	if grade > maxGrade {
		return len(bins) - 1, bins[len(bins)-1].Label
	}
	n := len(bins) - 2
	idx := int(math.Floor((grade + maxGrade) / width))
	if idx < 0 {
		idx = 0
	}
	if idx >= n {
		idx = n - 1
	}
	return idx + 1, bins[idx+1].Label
}

// splitBucket computes the deterministic hash bucket in [0,9999] used by the
// ride-level 80/20 split. Exact rule documented in README: sha256(seed + "\n"
// + ride_id), first 8 bytes big-endian mod 10000.
func splitBucket(rideID, seed string) uint64 {
	h := sha256.Sum256([]byte(seed + "\n" + rideID))
	return binary.BigEndian.Uint64(h[:8]) % 10000
}

func assignSplit(rideID, seed string, fitFraction float64) string {
	threshold := uint64(math.Round(fitFraction * 10000))
	if threshold > 10000 {
		threshold = 10000
	}
	if splitBucket(rideID, seed) < threshold {
		return "fit"
	}
	return "holdout"
}

type aggCell struct {
	segments int
	distance float64
	timeS    float64
	sumW     float64
	sumWV    float64
	sumWV2   float64
	sumWG    float64
	rides    map[string]bool
	byRegion map[string]*aggCell
}

func newAggCell() *aggCell {
	return &aggCell{rides: make(map[string]bool), byRegion: make(map[string]*aggCell)}
}

func (a *aggCell) add(row SegmentRow) {
	if a.byRegion == nil {
		a.byRegion = make(map[string]*aggCell)
	}
	w := row.SegM
	a.segments++
	a.distance += w
	a.timeS += row.DtS
	a.rides[row.RideID] = true
	if row.SpeedMps != nil {
		v := *row.SpeedMps
		a.sumW += w
		a.sumWV += w * v
		a.sumWV2 += w * v * v
	}
	if row.Grade != nil {
		a.sumWG += w * *row.Grade
	}
	reg := row.RegionID
	if reg == "" {
		reg = "unknown"
	}
	rc := a.byRegion[reg]
	if rc == nil {
		rc = newAggCell()
		a.byRegion[reg] = rc
	}
	rc.segments++
	rc.distance += w
	rc.timeS += row.DtS
	rc.rides[row.RideID] = true
}

func (a *aggCell) meanSpeed() *float64 {
	if a.segments == 0 || a.sumW == 0 {
		return nil
	}
	v := a.sumWV / a.sumW
	return &v
}

func (a *aggCell) variance() *float64 {
	if a.segments == 0 || a.sumW == 0 {
		return nil
	}
	mean := a.sumWV / a.sumW
	v := a.sumWV2/a.sumW - mean*mean
	if v < 0 {
		v = 0
	}
	return &v
}

func (a *aggCell) meanGrade() *float64 {
	if a.segments == 0 || a.sumW == 0 {
		return nil
	}
	v := a.sumWG / a.sumW
	return &v
}

func isGateExclusion(ex string) bool {
	return ex == "non_increasing_timestamp" || ex == "jitter" || ex == "teleport"
}

// classifyGate applies the existing tracking noise/teleport gates verbatim:
// non-increasing timestamps drop first, then the jitter floor, then the
// teleport ceiling. A dropped segment re-anchors to the current fix because
// the caller always pairs consecutive fixes.
func classifyGate(prev, cur FixInput) (dt, seg float64, speed *float64, reason string) {
	dt = cur.RecordedAt.Sub(prev.RecordedAt).Seconds()
	seg = routing.HaversineMeters(prev.Lat, prev.Lng, cur.Lat, cur.Lng)
	if dt > 0 {
		sp := seg / dt
		speed = &sp
	}
	switch {
	case dt <= 0:
		reason = "non_increasing_timestamp"
	case seg < minFixSegmentM:
		reason = "jitter"
	case seg/dt > maxPlausibleSpeedMps:
		reason = "teleport"
	}
	return dt, seg, speed, reason
}

// deriveDataset is the pure derivation pipeline. It never touches the DB and
// is deterministic for identical inputs (sorted rides, sorted fixes, sorted
// regions, fixed rounding at serialization).
func deriveDataset(input DeriveInput, p Params) (DeriveResult, error) {
	regions := append([]*RegionGraph(nil), input.Regions...)
	sort.Slice(regions, func(i, j int) bool { return regions[i].RegionID < regions[j].RegionID })
	regionByID := make(map[string]*RegionGraph, len(regions))
	for _, rg := range regions {
		regionByID[rg.RegionID] = rg
	}

	bins, err := buildGradeBins(p.MaxGrade, p.BinWidth)
	if err != nil {
		return DeriveResult{}, err
	}
	binIndex := make(map[string]int, len(bins))
	for _, b := range bins {
		binIndex[b.Label] = b.Index
	}

	rides := append([]RideInput(nil), input.Rides...)
	sort.Slice(rides, func(i, j int) bool { return rides[i].ID < rides[j].ID })

	fixesByRide := make(map[string][]FixInput)
	for _, f := range input.Fixes {
		fixesByRide[f.RideID] = append(fixesByRide[f.RideID], f)
	}
	for id := range fixesByRide {
		fs := fixesByRide[id]
		sort.Slice(fs, func(i, j int) bool {
			if fs[i].RecordedAt.Equal(fs[j].RecordedAt) {
				return fs[i].ID < fs[j].ID
			}
			return fs[i].RecordedAt.Before(fs[j].RecordedAt)
		})
		fixesByRide[id] = fs
	}

	counts := Counts{
		RideTrackPointsTotal:           input.TrackPointsTotal,
		RideTrackPointsCompletedScoped: input.TrackPointsCompletedScope,
		CompletedRidesScoped:           len(rides),
		RidesExcludedByReason:          map[string]int{},
		ExcludedSegmentsByReason:       map[string]int{},
	}
	allRows := make([]SegmentRow, 0)
	qualifyingRideSplit := map[string]string{}

	for _, ride := range rides {
		if ride.Status != "completed" {
			continue
		}
		if ride.ActualDurationS == nil || ride.ActualDistanceM == nil {
			counts.RidesMissingActuals++
			continue
		}
		counts.CompletedRidesWithBothActuals++
		fixes := fixesByRide[ride.ID]
		if len(fixes) >= 2 {
			counts.CompletedRidesActualsRawGe2Fixes++
		}
		if len(fixes) < 2 {
			counts.RidesExcludedByReason["too_few_fixes"]++
			continue
		}

		// Resolve the ride's owning region from its pickup pin, using the same
		// snap-first nearest-node rule over loaded regions.
		pickupSnap := bestSnap(regions, ride.PickupLat, ride.PickupLng, p.SnapToleranceM)
		rideRegion := ""
		if pickupSnap.OK {
			rideRegion = pickupSnap.RegionID
		}

		// Snap every fix once across all loaded regions.
		snaps := make([]SnapResult, len(fixes))
		for i, f := range fixes {
			snaps[i] = bestSnap(regions, f.Lat, f.Lng, p.SnapToleranceM)
		}

		rideSplit := assignSplit(ride.ID, p.SplitSeed, p.FitFraction)
		rideRows := make([]SegmentRow, 0, len(fixes)-1)
		type pendingSeg struct {
			rowIdx int
			prev   int
			cur    int
		}
		pending := make([]pendingSeg, 0, len(fixes)-1)

		for i := 1; i < len(fixes); i++ {
			prev := fixes[i-1]
			cur := fixes[i]
			dt, seg, speed, gateReason := classifyGate(prev, cur)
			row := SegmentRow{
				RideID:       ride.ID,
				RegionID:     rideRegion,
				SegmentIndex: i,
				TStart:       prev.RecordedAt.UTC(),
				TEnd:         cur.RecordedAt.UTC(),
				DtS:          dt,
				SegM:         seg,
				SpeedMps:     speed,
				MatchStatus:  "not_evaluated",
				OutlierClass: "not_evaluated",
				Split:        rideSplit,
			}
			if gateReason != "" {
				row.Accepted = false
				row.Exclusion = gateReason
				rideRows = append(rideRows, row)
				continue
			}
			rowIdx := len(rideRows)
			rideRows = append(rideRows, row)
			pending = append(pending, pendingSeg{rowIdx: rowIdx, prev: i - 1, cur: i})
		}

		rideEligible := false
		failReason := ""
		switch {
		case rideRegion == "":
			failReason = "uncovered"
		case len(pending) == 0:
			failReason = "too_few_usable_fixes"
		default:
			for _, ps := range pending {
				sp := snaps[ps.prev]
				sc := snaps[ps.cur]
				switch {
				case !sp.OK || !sc.OK:
					if failReason == "" {
						failReason = "uncovered"
					}
				case sp.RegionID != rideRegion || sc.RegionID != rideRegion:
					if failReason == "" {
						failReason = "cross_region"
					}
				}
				if failReason != "" {
					break
				}
			}
			if failReason == "" {
				rideEligible = true
			}
		}
		if !rideEligible {
			counts.RidesExcludedByReason[failReason]++
		}
		for i := range rideRows {
			rideRows[i].RideEligible = rideEligible
		}

		if !rideEligible {
			for _, ps := range pending {
				row := &rideRows[ps.rowIdx]
				row.Accepted = false
				row.Exclusion = failReason
				row.MatchStatus = "not_evaluated"
				row.OutlierClass = "not_evaluated"
			}
			allRows = append(allRows, rideRows...)
			continue
		}

		qualifyingRideSplit[ride.ID] = rideSplit
		rg := regionByID[rideRegion]
		type candidateRow struct {
			rowIdx int
			edgeID int64
		}
		candidates := make([]candidateRow, 0, len(pending))

		for _, ps := range pending {
			row := &rideRows[ps.rowIdx]
			prev := fixes[ps.prev]
			cur := fixes[ps.cur]
			sp := snaps[ps.prev]
			sc := snaps[ps.cur]
			m := rg.matchSegment(prev.Lat, prev.Lng, cur.Lat, cur.Lng, sp.Node, sc.Node, p.DeadbandM, p.MaxGrade)
			row.MatchStatus = m.Status
			if m.Status == "matched" || m.Status == "ambiguous" {
				eid := m.Edge.ID
				row.MatchedEdgeID = &eid
				row.AlternateEdgeID = m.AlternateEdgeID
				raw := m.RawDZ
				eff := m.EffectiveDZ
				gr := m.Grade
				cost := m.Edge.Cost
				row.RawDZ = &raw
				row.DZ = &eff
				row.Grade = &gr
				row.EdgeMeters = &cost
				_, label := binForGrade(bins, gr, p.MaxGrade, p.BinWidth)
				row.GradeBin = label
			}

			outlier := "in_range"
			if row.SpeedMps != nil {
				if *row.SpeedMps < p.MinSpeedMps {
					outlier = "low_speed"
				} else if *row.SpeedMps > p.MaxSpeedMps {
					outlier = "high_speed"
				}
			}
			row.OutlierClass = outlier

			switch {
			case m.Status == "unmatched":
				row.Accepted = false
				row.Exclusion = "unmatched"
			case outlier == "low_speed":
				row.Accepted = false
				row.Exclusion = "speed_outlier_low"
			case outlier == "high_speed":
				row.Accepted = false
				row.Exclusion = "speed_outlier_high"
			default:
				candidates = append(candidates, candidateRow{rowIdx: ps.rowIdx, edgeID: m.Edge.ID})
			}
		}

		// One ride contributes at most one sample per matched edge: the first
		// chronological candidate wins; later passes on the same edge are
		// downgraded to duplicate_edge (recorded, not deleted).
		seenEdges := make(map[int64]bool)
		for _, c := range candidates {
			row := &rideRows[c.rowIdx]
			if seenEdges[c.edgeID] {
				row.Accepted = false
				row.Exclusion = "duplicate_edge"
				continue
			}
			seenEdges[c.edgeID] = true
			row.Accepted = true
			row.Exclusion = ""
		}
		allRows = append(allRows, rideRows...)
	}

	// Counts and coverage.
	splitAgg := map[string][]*aggCell{
		"all":     newCells(len(bins)),
		"fit":     newCells(len(bins)),
		"holdout": newCells(len(bins)),
	}
	for _, row := range allRows {
		counts.SegmentsTotal++
		if row.Exclusion != "" {
			counts.ExcludedSegmentsByReason[row.Exclusion]++
		}
		gatePassed := !isGateExclusion(row.Exclusion)
		if gatePassed {
			counts.SegmentsGatePassed++
			counts.GatePassedDistanceM += row.SegM
		}
		switch row.MatchStatus {
		case "matched":
			counts.SegmentsMatched++
		case "ambiguous":
			counts.SegmentsAmbiguous++
		case "unmatched":
			counts.SegmentsUnmatched++
			counts.UnmatchedDistanceM += row.SegM
		}
		switch row.OutlierClass {
		case "low_speed":
			counts.SegmentsOutlierLow++
			counts.TrimmedSegments++
			counts.TrimmedDistanceM += row.SegM
		case "high_speed":
			counts.SegmentsOutlierHigh++
			counts.TrimmedSegments++
			counts.TrimmedDistanceM += row.SegM
		}
		if row.Exclusion == "duplicate_edge" {
			counts.SegmentsDuplicateEdge++
		}
		if !row.Accepted {
			continue
		}
		counts.SegmentsAccepted++
		counts.AcceptedTimeS += row.DtS
		counts.AcceptedDistanceM += row.SegM
		switch row.MatchStatus {
		case "matched":
			counts.AcceptedDistanceMatchedM += row.SegM
		case "ambiguous":
			counts.AcceptedDistanceAmbiguousM += row.SegM
		}
		idx, ok := binIndex[row.GradeBin]
		if !ok {
			return DeriveResult{}, fmt.Errorf("internal: accepted row has unknown grade bin %q", row.GradeBin)
		}
		splitAgg["all"][idx].add(row)
		splitAgg[row.Split][idx].add(row)
	}
	counts.QualifyingRides = len(qualifyingRideSplit)
	for _, sp := range qualifyingRideSplit {
		if sp == "fit" {
			counts.QualifyingRidesFit++
		} else {
			counts.QualifyingRidesHoldout++
		}
	}
	if counts.SegmentsGatePassed > 0 {
		counts.TrimmedFraction = float64(counts.TrimmedSegments) / float64(counts.SegmentsGatePassed)
	}
	if counts.GatePassedDistanceM > 0 {
		counts.TrimmedDistanceFraction = counts.TrimmedDistanceM / counts.GatePassedDistanceM
		counts.UnmatchedFractionGatePassedDist = counts.UnmatchedDistanceM / counts.GatePassedDistanceM
	}
	if counts.AcceptedDistanceM > 0 {
		counts.GradeMatchedFractionAcceptedDist = counts.AcceptedDistanceMatchedM / counts.AcceptedDistanceM
	}

	// Aggregate bin rows and coverage (all/fit/holdout).
	allBins := make([]BinRow, 0, len(bins)*3)
	for _, split := range []string{"all", "fit", "holdout"} {
		for _, b := range bins {
			cell := splitAgg[split][b.Index]
			br := BinRow{
				Split:         split,
				GradeBin:      b.Label,
				GradeBinLo:    b.Lo,
				GradeBinHi:    b.Hi,
				Segments:      cell.segments,
				DistinctRides: len(cell.rides),
				DistanceM:     cell.distance,
				TimeS:         cell.timeS,
				MeanSpeedMps:  cell.meanSpeed(),
				Variance:      cell.variance(),
				MeanGrade:     cell.meanGrade(),
			}
			if br.Segments > 0 && (br.Segments < p.MinSegmentsBin || br.DistanceM < p.MinDistanceBinM) {
				br.UnderPopulated = true
			}
			allBins = append(allBins, br)
		}
	}

	coverage := make([]BinCoverage, 0, len(bins))
	acceptance := Acceptance{
		MinSegmentsPerPopulatedBin:           p.MinSegmentsBin,
		MinDistanceMPerPopulatedBin:          p.MinDistanceBinM,
		MinDistinctRidesPerSplitDirectionBin: p.MinRidesPerBin,
	}
	for _, b := range bins {
		allCell := splitAgg["all"][b.Index]
		fitCell := splitAgg["fit"][b.Index]
		holdCell := splitAgg["holdout"][b.Index]
		bc := BinCoverage{
			GradeBin:      b.Label,
			Lo:            b.Lo,
			Hi:            b.Hi,
			Segments:      allCell.segments,
			DistanceM:     allCell.distance,
			TimeS:         allCell.timeS,
			MeanSpeedMps:  allCell.meanSpeed(),
			Variance:      allCell.variance(),
			MeanGrade:     allCell.meanGrade(),
			DistinctRides: len(allCell.rides),
			Fit: SplitCoverage{
				Segments: fitCell.segments, DistanceM: fitCell.distance, DistinctRides: len(fitCell.rides),
			},
			Holdout: SplitCoverage{
				Segments: holdCell.segments, DistanceM: holdCell.distance, DistinctRides: len(holdCell.rides),
			},
			Regions:               map[string]SplitCoverage{},
			UnderPopulatedReasons: []string{},
		}
		for reg, rc := range allCell.byRegion {
			bc.Regions[reg] = SplitCoverage{
				Segments: rc.segments, DistanceM: rc.distance, DistinctRides: len(rc.rides),
			}
		}
		if allCell.segments > 0 {
			acceptance.PopulatedBins++
			if allCell.segments < p.MinSegmentsBin {
				bc.UnderPopulatedReasons = append(bc.UnderPopulatedReasons,
					fmt.Sprintf("segments %d < %d", allCell.segments, p.MinSegmentsBin))
			}
			if allCell.distance < p.MinDistanceBinM {
				bc.UnderPopulatedReasons = append(bc.UnderPopulatedReasons,
					fmt.Sprintf("distance_m %s < %s", formatFixed(allCell.distance, 3), formatFixed(p.MinDistanceBinM, 3)))
			}
			if len(bc.UnderPopulatedReasons) > 0 {
				bc.UnderPopulated = true
				acceptance.UnderPopulatedBins = append(acceptance.UnderPopulatedBins, b.Label)
				for _, reason := range bc.UnderPopulatedReasons {
					acceptance.Reasons = append(acceptance.Reasons,
						fmt.Sprintf("bin %s: %s", b.Label, reason))
				}
			}
		}
		if len(bc.UnderPopulatedReasons) == 0 {
			bc.UnderPopulatedReasons = []string{}
		}
		coverage = append(coverage, bc)
	}

	// Directional ride-count acceptance: each split's uphill/downhill
	// populated bins must have >= min rides.
	if counts.QualifyingRides == 0 {
		acceptance.Reasons = append(acceptance.Reasons, "no qualifying rides")
	}
	if counts.SegmentsAccepted == 0 {
		acceptance.Reasons = append(acceptance.Reasons, "no accepted segments")
	}
	for _, split := range []string{"fit", "holdout"} {
		for bi, b := range bins {
			if b.Direction == "" {
				continue
			}
			if splitAgg["all"][bi].segments == 0 {
				continue
			}
			rides := len(splitAgg[split][bi].rides)
			if rides < p.MinRidesPerBin {
				msg := fmt.Sprintf("%s %s bin %s: %d distinct rides < %d",
					split, b.Direction, b.Label, rides, p.MinRidesPerBin)
				acceptance.DirectionalRideCountShortfalls = append(
					acceptance.DirectionalRideCountShortfalls, msg)
			}
		}
	}
	if acceptance.Reasons == nil {
		acceptance.Reasons = []string{}
	}
	if acceptance.UnderPopulatedBins == nil {
		acceptance.UnderPopulatedBins = []string{}
	}
	if acceptance.DirectionalRideCountShortfalls == nil {
		acceptance.DirectionalRideCountShortfalls = []string{}
	}
	acceptance.Met = len(acceptance.Reasons) == 0 &&
		len(acceptance.DirectionalRideCountShortfalls) == 0 &&
		acceptance.PopulatedBins > 0 &&
		counts.QualifyingRides > 0 &&
		counts.SegmentsAccepted > 0
	acceptance.Blocked = !acceptance.Met

	return DeriveResult{
		Segments:   allRows,
		Bins:       allBins,
		Coverage:   coverage,
		Counts:     counts,
		Acceptance: acceptance,
	}, nil
}

func newCells(n int) []*aggCell {
	cells := make([]*aggCell, n)
	for i := range cells {
		cells[i] = newAggCell()
	}
	return cells
}

// normalizeTimeWindow trims the optional RFC3339 strings for manifest
// determinism.
func canonicalTime(t *time.Time) string {
	if t == nil {
		return ""
	}
	return t.UTC().Format(time.RFC3339)
}
