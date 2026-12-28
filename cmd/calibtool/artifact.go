package main

import (
	"bytes"
	"encoding/csv"
	"encoding/json"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"sort"
	"strconv"
)

const (
	segmentsFile = "segments.csv"
	binsFile     = "bins.csv"
	manifestFile = "manifest.json"
)

var segmentHeader = []string{
	"ride_id", "region_id", "segment_index", "t_start", "t_end", "dt_s", "seg_m",
	"matched_edge_id", "dz_m", "grade", "speed_mps", "accepted", "exclusion",
	"match_status", "outlier_class", "split", "grade_bin", "ride_eligible",
	"raw_dz_m", "edge_meters", "alternate_edge_id",
}

var binHeader = []string{
	"grade_bin_lo", "grade_bin_hi", "segments", "distance_m", "time_s",
	"mean_speed_mps", "variance", "split", "grade_bin", "distinct_rides",
	"mean_grade", "under_populated",
}

const timestampLayout = "2006-01-02T15:04:05.000000Z"

func fmtFloatPtr(p *float64, decimals int) string {
	if p == nil {
		return ""
	}
	return formatFixed(*p, decimals)
}

func fmtIntPtr(p *int64) string {
	if p == nil {
		return ""
	}
	return strconv.FormatInt(*p, 10)
}

func boolStr(b bool) string {
	if b {
		return "true"
	}
	return "false"
}

func encodeSegmentsCSV(rows []SegmentRow) ([]byte, error) {
	var buf bytes.Buffer
	w := csv.NewWriter(&buf)
	if err := w.Write(segmentHeader); err != nil {
		return nil, err
	}
	for _, r := range rows {
		rec := []string{
			r.RideID,
			r.RegionID,
			strconv.Itoa(r.SegmentIndex),
			r.TStart.UTC().Format(timestampLayout),
			r.TEnd.UTC().Format(timestampLayout),
			formatFixed(r.DtS, 6),
			formatFixed(r.SegM, 3),
			fmtIntPtr(r.MatchedEdgeID),
			fmtFloatPtr(r.DZ, 3),
			fmtFloatPtr(r.Grade, 6),
			fmtFloatPtr(r.SpeedMps, 6),
			boolStr(r.Accepted),
			r.Exclusion,
			r.MatchStatus,
			r.OutlierClass,
			r.Split,
			r.GradeBin,
			boolStr(r.RideEligible),
			fmtFloatPtr(r.RawDZ, 3),
			fmtFloatPtr(r.EdgeMeters, 3),
			fmtIntPtr(r.AlternateEdgeID),
		}
		if err := w.Write(rec); err != nil {
			return nil, err
		}
	}
	w.Flush()
	if err := w.Error(); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

func encodeBinsCSV(rows []BinRow) ([]byte, error) {
	var buf bytes.Buffer
	w := csv.NewWriter(&buf)
	if err := w.Write(binHeader); err != nil {
		return nil, err
	}
	for _, r := range rows {
		rec := []string{
			fmtFloatPtr(r.GradeBinLo, 6),
			fmtFloatPtr(r.GradeBinHi, 6),
			strconv.Itoa(r.Segments),
			formatFixed(r.DistanceM, 3),
			formatFixed(r.TimeS, 3),
			fmtFloatPtr(r.MeanSpeedMps, 6),
			fmtFloatPtr(r.Variance, 6),
			r.Split,
			r.GradeBin,
			strconv.Itoa(r.DistinctRides),
			fmtFloatPtr(r.MeanGrade, 6),
			boolStr(r.UnderPopulated),
		}
		if err := w.Write(rec); err != nil {
			return nil, err
		}
	}
	w.Flush()
	if err := w.Error(); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

func roundCounts(c Counts) Counts {
	c.TrimmedFraction = roundFixed(c.TrimmedFraction, 6)
	c.TrimmedDistanceM = roundFixed(c.TrimmedDistanceM, 6)
	c.TrimmedDistanceFraction = roundFixed(c.TrimmedDistanceFraction, 6)
	c.AcceptedDistanceM = roundFixed(c.AcceptedDistanceM, 6)
	c.AcceptedTimeS = roundFixed(c.AcceptedTimeS, 6)
	c.AcceptedDistanceMatchedM = roundFixed(c.AcceptedDistanceMatchedM, 6)
	c.AcceptedDistanceAmbiguousM = roundFixed(c.AcceptedDistanceAmbiguousM, 6)
	c.GradeMatchedFractionAcceptedDist = roundFixed(c.GradeMatchedFractionAcceptedDist, 6)
	c.GatePassedDistanceM = roundFixed(c.GatePassedDistanceM, 6)
	c.UnmatchedDistanceM = roundFixed(c.UnmatchedDistanceM, 6)
	c.UnmatchedFractionGatePassedDist = roundFixed(c.UnmatchedFractionGatePassedDist, 6)
	return c
}

func roundPtr(p *float64) *float64 {
	if p == nil {
		return nil
	}
	v := roundFixed(*p, 6)
	return &v
}

func roundCoverage(cov []BinCoverage) []BinCoverage {
	out := make([]BinCoverage, 0, len(cov))
	for _, b := range cov {
		b.DistanceM = roundFixed(b.DistanceM, 6)
		b.TimeS = roundFixed(b.TimeS, 6)
		b.MeanSpeedMps = roundPtr(b.MeanSpeedMps)
		b.Variance = roundPtr(b.Variance)
		b.MeanGrade = roundPtr(b.MeanGrade)
		b.Fit.DistanceM = roundFixed(b.Fit.DistanceM, 6)
		b.Holdout.DistanceM = roundFixed(b.Holdout.DistanceM, 6)
		regions := make(map[string]SplitCoverage, len(b.Regions))
		for k, v := range b.Regions {
			v.DistanceM = roundFixed(v.DistanceM, 6)
			regions[k] = v
		}
		b.Regions = regions
		out = append(out, b)
	}
	return out
}

func roundAcceptance(a Acceptance) Acceptance {
	a.MinDistanceMPerPopulatedBin = roundFixed(a.MinDistanceMPerPopulatedBin, 6)
	if a.Reasons == nil {
		a.Reasons = []string{}
	}
	if a.UnderPopulatedBins == nil {
		a.UnderPopulatedBins = []string{}
	}
	if a.DirectionalRideCountShortfalls == nil {
		a.DirectionalRideCountShortfalls = []string{}
	}
	return a
}

func roundParams(p Params) Params {
	p.FitFraction = roundFixed(p.FitFraction, 6)
	p.BinWidth = roundFixed(p.BinWidth, 6)
	p.MaxGrade = roundFixed(p.MaxGrade, 6)
	p.DeadbandM = roundFixed(p.DeadbandM, 6)
	p.SnapToleranceM = roundFixed(p.SnapToleranceM, 6)
	p.MinSpeedMps = roundFixed(p.MinSpeedMps, 6)
	p.MaxSpeedMps = roundFixed(p.MaxSpeedMps, 6)
	p.MinDistanceBinM = roundFixed(p.MinDistanceBinM, 6)
	return p
}

func buildManifest(p Params, source SourceInfo, regions []RegionSummary, res DeriveResult) Manifest {
	if source.Datasources == nil {
		source.Datasources = []string{}
	}
	if regions == nil {
		regions = []RegionSummary{}
	}
	sortedRegions := append([]RegionSummary(nil), regions...)
	sort.Slice(sortedRegions, func(i, j int) bool { return sortedRegions[i].RegionID < sortedRegions[j].RegionID })
	for i := range sortedRegions {
		sortedRegions[i].ElevationCoverage = roundFixed(sortedRegions[i].ElevationCoverage, 6)
		if sortedRegions[i].ElevationTags == nil {
			sortedRegions[i].ElevationTags = []string{}
		}
	}
	source.ImportDateKnown = source.ImportDate != "" && source.ImportDate != defaultImportDate
	return Manifest{
		SchemaVersion: schemaVersion,
		Tool:          toolName,
		ToolVersion:   toolVersion,
		SplitSeed:     p.SplitSeed,
		FitFraction:   roundFixed(p.FitFraction, 6),
		Parameters:    roundParams(p),
		Source:        source,
		Provenance: Provenance{
			AccuracyLimits: append([]string(nil), AccuracyLimits...),
			BiasDirection:  "derived speed is biased LOW because fix-to-fix distance is a straight-line lower bound, not map-matched",
			Clock:          "wall-clock recorded_at delta in UTC (includes dwell while fixes keep arriving)",
		},
		Regions:       sortedRegions,
		Counts:        roundCounts(res.Counts),
		GradeCoverage: roundCoverage(res.Coverage),
		Acceptance:    roundAcceptance(res.Acceptance),
		FitProcedure: FitProcedure{
			DocumentedAt:       "data/elevation_duration_calibration/README.md",
			FittingSplit:       "fit",
			HoldoutSplit:       "holdout",
			Weight:             "distance_m",
			Aggregation:        "distance-weighted (one ride at most once per matched edge)",
			Robustness:         "Huber IRLS on fit bins and deterministic ride-cluster bootstrap; holdout residuals reported separately",
			Model:              "v(g)=v0/(1+kUp*g) for g>0; v(g)=v0*(1-kDown*|g|) for g<0; floored at vFloor",
			ConstantsNotFitted: true,
			RawTable:           segmentsFile,
			BinTable:           binsFile,
		},
	}
}

func encodeManifestJSON(m Manifest) ([]byte, error) {
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	enc.SetIndent("", "  ")
	if err := enc.Encode(m); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

// validateArtifact checks determinism-critical invariants before anything is
// written: row ordering, bounds, accepted-row consistency, split determinism,
// bin aggregation sums, and manifest/acceptance consistency.
func validateArtifact(res DeriveResult, p Params, m Manifest) error {
	lastRide := ""
	lastIdx := 0
	accBySplitBin := map[string]*aggCell{}
	acceptDistance := 0.0
	acceptTime := 0.0
	acceptCount := 0
	for i, r := range res.Segments {
		if r.RideID == "" {
			return fmt.Errorf("segment row %d: empty ride_id", i)
		}
		if !finite(r.DtS) || !finite(r.SegM) || r.SegM < 0 {
			return fmt.Errorf("segment row %d: non-finite dt/seg", i)
		}
		if r.RideID != lastRide {
			if r.SegmentIndex != 1 {
				return fmt.Errorf("segment row %d: first segment_index=%d, want 1", i, r.SegmentIndex)
			}
			lastRide = r.RideID
			lastIdx = 1
		} else {
			if r.SegmentIndex <= lastIdx {
				return fmt.Errorf("segment row %d: segment_index not increasing", i)
			}
			if r.SegmentIndex != lastIdx+1 {
				return fmt.Errorf("segment row %d: non-contiguous segment_index %d after %d", i, r.SegmentIndex, lastIdx)
			}
			lastIdx = r.SegmentIndex
		}
		if r.Split != "fit" && r.Split != "holdout" {
			return fmt.Errorf("segment row %d: invalid split %q", i, r.Split)
		}
		if want := assignSplit(r.RideID, p.SplitSeed, p.FitFraction); r.Split != want {
			return fmt.Errorf("segment row %d: split %q, deterministic split is %q", i, r.Split, want)
		}
		switch r.MatchStatus {
		case "matched", "ambiguous", "unmatched", "not_evaluated":
		default:
			return fmt.Errorf("segment row %d: invalid match_status %q", i, r.MatchStatus)
		}
		switch r.OutlierClass {
		case "in_range", "low_speed", "high_speed", "not_evaluated":
		default:
			return fmt.Errorf("segment row %d: invalid outlier_class %q", i, r.OutlierClass)
		}
		if r.SpeedMps != nil && (!finite(*r.SpeedMps) || *r.SpeedMps < 0) {
			return fmt.Errorf("segment row %d: invalid speed", i)
		}
		if r.Grade != nil {
			if !finite(*r.Grade) || *r.Grade < -p.MaxGrade-1e-9 || *r.Grade > p.MaxGrade+1e-9 {
				return fmt.Errorf("segment row %d: grade out of clamped range", i)
			}
		}
		if r.Accepted {
			if r.Exclusion != "" {
				return fmt.Errorf("segment row %d: accepted row has exclusion %q", i, r.Exclusion)
			}
			if !r.RideEligible || r.Grade == nil || r.GradeBin == "" || r.MatchedEdgeID == nil {
				return fmt.Errorf("segment row %d: accepted row missing grade/edge/bin/eligible", i)
			}
			if r.MatchStatus != "matched" && r.MatchStatus != "ambiguous" {
				return fmt.Errorf("segment row %d: accepted row match_status=%q", i, r.MatchStatus)
			}
			if r.OutlierClass != "in_range" {
				return fmt.Errorf("segment row %d: accepted row outlier_class=%q", i, r.OutlierClass)
			}
			if r.SpeedMps == nil {
				return fmt.Errorf("segment row %d: accepted row missing speed", i)
			}
			acceptDistance += r.SegM
			acceptTime += r.DtS
			acceptCount++
			for _, sp := range []string{"all", r.Split} {
				key := sp + "\x00" + r.GradeBin
				cell := accBySplitBin[key]
				if cell == nil {
					cell = newAggCell()
					accBySplitBin[key] = cell
				}
				cell.add(r)
			}
		} else if r.Exclusion == "" {
			return fmt.Errorf("segment row %d: non-accepted row without exclusion", i)
		}
	}
	if math.Abs(acceptDistance-m.Counts.AcceptedDistanceM) > 1e-4 {
		return fmt.Errorf("accepted distance mismatch: rows=%v manifest=%v", acceptDistance, m.Counts.AcceptedDistanceM)
	}
	if math.Abs(acceptTime-m.Counts.AcceptedTimeS) > 1e-4 {
		return fmt.Errorf("accepted time mismatch: rows=%v manifest=%v", acceptTime, m.Counts.AcceptedTimeS)
	}
	if acceptCount != m.Counts.SegmentsAccepted {
		return fmt.Errorf("accepted segment count mismatch: rows=%d manifest=%d", acceptCount, m.Counts.SegmentsAccepted)
	}
	if len(res.Bins) != len(res.Coverage)*3 {
		return fmt.Errorf("bin table length %d != 3 * coverage bins %d", len(res.Bins), len(res.Coverage))
	}
	binSumDistance := 0.0
	binSumTime := 0.0
	binSumSegments := 0
	for i, br := range res.Bins {
		if !finite(br.DistanceM) || !finite(br.TimeS) {
			return fmt.Errorf("bin row %d: non-finite", i)
		}
		if br.Split != "all" && br.Split != "fit" && br.Split != "holdout" {
			return fmt.Errorf("bin row %d: invalid split %q", i, br.Split)
		}
		key := br.Split + "\x00" + br.GradeBin
		cell := accBySplitBin[key]
		if cell == nil {
			cell = newAggCell()
		}
		if br.Segments != cell.segments {
			return fmt.Errorf("bin row %d (%s %s): segments=%d want %d", i, br.Split, br.GradeBin, br.Segments, cell.segments)
		}
		if math.Abs(br.DistanceM-cell.distance) > 1e-4 {
			return fmt.Errorf("bin row %d (%s %s): distance=%v want %v", i, br.Split, br.GradeBin, br.DistanceM, cell.distance)
		}
		if math.Abs(br.TimeS-cell.timeS) > 1e-4 {
			return fmt.Errorf("bin row %d (%s %s): time=%v want %v", i, br.Split, br.GradeBin, br.TimeS, cell.timeS)
		}
		if br.DistinctRides != len(cell.rides) {
			return fmt.Errorf("bin row %d: distinct rides=%d want %d", i, br.DistinctRides, len(cell.rides))
		}
		if br.Split == "all" {
			binSumDistance += br.DistanceM
			binSumTime += br.TimeS
			binSumSegments += br.Segments
		}
	}
	if binSumSegments != acceptCount || math.Abs(binSumDistance-acceptDistance) > 1e-4 || math.Abs(binSumTime-acceptTime) > 1e-4 {
		return fmt.Errorf("populated bin sums do not equal accepted rows (segs %d/%d dist %v/%v time %v/%v)",
			binSumSegments, acceptCount, binSumDistance, acceptDistance, binSumTime, acceptTime)
	}
	// Manifest coverage must sum to accepted distance and match acceptance.
	covSegs := 0
	covDist := 0.0
	for _, bc := range m.GradeCoverage {
		covSegs += bc.Segments
		covDist += bc.DistanceM
	}
	if covSegs != acceptCount || math.Abs(covDist-acceptDistance) > 1e-3 {
		return fmt.Errorf("manifest grade_coverage sums (%d segs, %v m) != accepted (%d, %v)",
			covSegs, covDist, acceptCount, acceptDistance)
	}
	if m.Acceptance.Met == m.Acceptance.Blocked {
		return fmt.Errorf("acceptance met=%v blocked=%v inconsistent", m.Acceptance.Met, m.Acceptance.Blocked)
	}
	if m.Acceptance.Met && (len(m.Acceptance.Reasons) > 0 || len(m.Acceptance.DirectionalRideCountShortfalls) > 0 || m.Acceptance.PopulatedBins == 0) {
		return fmt.Errorf("acceptance met=true but reports reasons/shortfalls or zero populated bins")
	}
	if m.Counts.QualifyingRides != m.Counts.QualifyingRidesFit+m.Counts.QualifyingRidesHoldout {
		return fmt.Errorf("qualifying rides split counts do not sum")
	}
	return nil
}

func finite(v float64) bool { return !math.IsNaN(v) && !math.IsInf(v, 0) }

// encodeArtifact returns all artifact files as bytes after validation.
func encodeArtifact(res DeriveResult, p Params, m Manifest) (map[string][]byte, error) {
	if err := validateArtifact(res, p, m); err != nil {
		return nil, err
	}
	segCSV, err := encodeSegmentsCSV(res.Segments)
	if err != nil {
		return nil, err
	}
	binCSV, err := encodeBinsCSV(res.Bins)
	if err != nil {
		return nil, err
	}
	manJSON, err := encodeManifestJSON(m)
	if err != nil {
		return nil, err
	}
	return map[string][]byte{
		segmentsFile: segCSV,
		binsFile:     binCSV,
		manifestFile: manJSON,
	}, nil
}

// writeArtifactAtomic stages all files in a temp directory beside the target
// and only renames them into place after every file has been written. A
// failed run never leaves a partial artifact behind.
func writeArtifactAtomic(dir string, files map[string][]byte) error {
	parent := filepath.Dir(dir)
	if err := os.MkdirAll(parent, 0o755); err != nil {
		return fmt.Errorf("create output parent: %w", err)
	}
	tmp, err := os.MkdirTemp(parent, ".calibtool-tmp-*")
	if err != nil {
		return fmt.Errorf("create staging dir: %w", err)
	}
	defer func() { _ = os.RemoveAll(tmp) }()

	names := make([]string, 0, len(files))
	for name := range files {
		names = append(names, name)
	}
	sort.Strings(names)
	for _, name := range names {
		if filepath.Base(name) != name {
			return fmt.Errorf("invalid artifact filename %q", name)
		}
		if err := os.WriteFile(filepath.Join(tmp, name), files[name], 0o644); err != nil {
			return fmt.Errorf("stage %s: %w", name, err)
		}
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return fmt.Errorf("create output dir: %w", err)
	}
	for _, name := range names {
		src := filepath.Join(tmp, name)
		dst := filepath.Join(dir, name)
		if err := os.Rename(src, dst); err != nil {
			// On some platforms rename over an existing file fails; replace
			// explicitly and retry once.
			if rmErr := os.Remove(dst); rmErr != nil && !os.IsNotExist(rmErr) {
				return fmt.Errorf("replace %s: %w", name, rmErr)
			}
			if err2 := os.Rename(src, dst); err2 != nil {
				return fmt.Errorf("publish %s: %w", name, err2)
			}
		}
	}
	return nil
}
