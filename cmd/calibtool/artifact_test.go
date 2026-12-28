package main

import (
	"bytes"
	"encoding/csv"
	"encoding/json"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"
)

func fixtureResult(t *testing.T) (DeriveResult, Params) {
	t.Helper()
	p := testParams()
	base := baseTime()
	ids := findRideIDsForSplits(t, p, 1, 1)
	rides := []RideInput{makeRide(ids[0]), makeRide(ids[1])}
	fixes := []FixInput{
		fixAt(ids[0], "a1", n1Lat, n1Lng, base),
		fixAt(ids[0], "a2", n2Lat, n2Lng, base.Add(5*time.Second)),
		fixAt(ids[1], "b1", n1Lat, n1Lng, base),
		fixAt(ids[1], "b2", n3Lat, n3Lng, base.Add(10*time.Second)), // spans edge 1-2? snaps nodes 1->3: different edges ambiguous
	}
	res, err := deriveDataset(DeriveInput{
		Rides:   rides,
		Regions: []*RegionGraph{testRegionGraph()},
		Fixes:   fixes,
	}, p)
	if err != nil {
		t.Fatalf("derive fixture: %v", err)
	}
	return res, p
}

func TestArtifactEncodeDeterminismSchemaAndRounding(t *testing.T) {
	res, p := fixtureResult(t)
	source := SourceInfo{Database: "postgres://ridehail@localhost:5432/ridehailing", ImportDate: "unknown"}
	manifest := buildManifest(p, source, []RegionSummary{{RegionID: "r1", Status: "loaded", Vertices: 3, Edges: 2, ElevationLive: true, ElevationCoverage: 1}}, res)
	files1, err := encodeArtifact(res, p, manifest)
	if err != nil {
		t.Fatalf("encode 1: %v", err)
	}
	files2, err := encodeArtifact(res, p, manifest)
	if err != nil {
		t.Fatalf("encode 2: %v", err)
	}
	for _, name := range []string{segmentsFile, binsFile, manifestFile} {
		if !bytes.Equal(files1[name], files2[name]) {
			t.Fatalf("artifact %s is not byte-identical across encodes", name)
		}
	}

	// Segment CSV header is exactly documented and fields use fixed rounding.
	reader := csv.NewReader(bytes.NewReader(files1[segmentsFile]))
	recs, err := reader.ReadAll()
	if err != nil {
		t.Fatalf("parse segments csv: %v", err)
	}
	if len(recs) != len(res.Segments)+1 {
		t.Fatalf("segment csv rows=%d want %d+1", len(recs), len(res.Segments))
	}
	if strings.Join(recs[0], ",") != strings.Join(segmentHeader, ",") {
		t.Fatalf("segment header mismatch:\n%v\n%v", recs[0], segmentHeader)
	}
	for i, rec := range recs[1:] {
		if len(rec) != len(segmentHeader) {
			t.Fatalf("row %d columns=%d", i, len(rec))
		}
		if rec[11] != "true" && rec[11] != "false" {
			t.Fatalf("row %d accepted=%q", i, rec[11])
		}
		if rec[5] != formatFixed(res.Segments[i].DtS, 6) {
			t.Fatalf("row %d dt_s=%q want %q", i, rec[5], formatFixed(res.Segments[i].DtS, 6))
		}
		if rec[6] != formatFixed(res.Segments[i].SegM, 3) {
			t.Fatalf("row %d seg_m=%q want %q", i, rec[6], formatFixed(res.Segments[i].SegM, 3))
		}
		if rec[3] != res.Segments[i].TStart.UTC().Format(timestampLayout) {
			t.Fatalf("row %d t_start=%q", i, rec[3])
		}
	}

	// Bin CSV schema and all-split sums equal accepted row sums (within CSV rounding).
	br := csv.NewReader(bytes.NewReader(files1[binsFile]))
	brecs, err := br.ReadAll()
	if err != nil {
		t.Fatalf("parse bins csv: %v", err)
	}
	if strings.Join(brecs[0], ",") != strings.Join(binHeader, ",") {
		t.Fatalf("bin header mismatch:\n%v\n%v", brecs[0], binHeader)
	}
	col := func(name string) int {
		for i, h := range binHeader {
			if h == name {
				return i
			}
		}
		t.Fatalf("missing bin column %s", name)
		return -1
	}
	sumDist := 0.0
	sumTime := 0.0
	sumSegs := 0
	for i, rec := range brecs[1:] {
		if rec[col("split")] != "all" {
			continue
		}
		d, err := strconv.ParseFloat(rec[col("distance_m")], 64)
		if err != nil {
			t.Fatalf("bin row %d distance parse: %v", i, err)
		}
		tm, err := strconv.ParseFloat(rec[col("time_s")], 64)
		if err != nil {
			t.Fatalf("bin row %d time parse: %v", i, err)
		}
		segs, err := strconv.Atoi(rec[col("segments")])
		if err != nil {
			t.Fatalf("bin row %d segments parse: %v", i, err)
		}
		sumDist += d
		sumTime += tm
		sumSegs += segs
	}
	if sumSegs != res.Counts.SegmentsAccepted || abs(sumDist-res.Counts.AcceptedDistanceM) > 0.002 || abs(sumTime-res.Counts.AcceptedTimeS) > 0.002 {
		t.Fatalf("bin sums segs=%d/%d dist=%v/%v time=%v/%v",
			sumSegs, res.Counts.SegmentsAccepted, sumDist, res.Counts.AcceptedDistanceM, sumTime, res.Counts.AcceptedTimeS)
	}

	// Manifest JSON has provenance, bias direction, coverage and fit pointer.
	var m Manifest
	if err := json.Unmarshal(files1[manifestFile], &m); err != nil {
		t.Fatalf("manifest json: %v", err)
	}
	if m.SchemaVersion != schemaVersion || len(m.Provenance.AccuracyLimits) == 0 ||
		!strings.Contains(m.Provenance.BiasDirection, "LOW") {
		t.Fatalf("manifest provenance incomplete: %+v", m.Provenance)
	}
	if m.FitProcedure.DocumentedAt != "data/elevation_duration_calibration/README.md" || !m.FitProcedure.ConstantsNotFitted {
		t.Fatalf("manifest fit procedure pointer=%+v", m.FitProcedure)
	}
	if len(m.GradeCoverage) != 32 {
		t.Fatalf("grade coverage bins=%d want 32", len(m.GradeCoverage))
	}
}

func TestArtifactWriteAtomicAndByteIdentical(t *testing.T) {
	res, p := fixtureResult(t)
	manifest := buildManifest(p, SourceInfo{Database: "localhost:5432/ridehailing", ImportDate: "2026-12-01"}, nil, res)
	files, err := encodeArtifact(res, p, manifest)
	if err != nil {
		t.Fatalf("encode: %v", err)
	}
	dir := t.TempDir()
	out := filepath.Join(dir, "artifact")
	if writeErr := writeArtifactAtomic(out, files); writeErr != nil {
		t.Fatalf("write 1: %v", writeErr)
	}
	first := map[string][]byte{}
	for _, name := range []string{segmentsFile, binsFile, manifestFile} {
		b, readErr := os.ReadFile(filepath.Join(out, name))
		if readErr != nil {
			t.Fatalf("read %s: %v", name, readErr)
		}
		if !bytes.Equal(b, files[name]) {
			t.Fatalf("%s written bytes differ from encoded bytes", name)
		}
		first[name] = b
	}
	// Second run against same inputs must overwrite with byte-identical files.
	if writeErr := writeArtifactAtomic(out, files); writeErr != nil {
		t.Fatalf("write 2: %v", writeErr)
	}
	for _, name := range []string{segmentsFile, binsFile, manifestFile} {
		b, readErr := os.ReadFile(filepath.Join(out, name))
		if readErr != nil {
			t.Fatalf("re-read %s: %v", name, readErr)
		}
		if !bytes.Equal(b, first[name]) {
			t.Fatalf("%s changed across writes", name)
		}
	}
	// Temp staging dirs are cleaned up.
	entries, readDirErr := os.ReadDir(dir)
	if readDirErr != nil {
		t.Fatalf("read dir: %v", readDirErr)
	}
	if len(entries) != 1 || entries[0].Name() != "artifact" {
		t.Fatalf("staging leftovers present: %v", entries)
	}
}

func TestArtifactValidationRejectsTamperedData(t *testing.T) {
	res, p := fixtureResult(t)
	manifest := buildManifest(p, SourceInfo{Database: "db", ImportDate: "unknown"}, nil, res)
	if err := validateArtifact(res, p, manifest); err != nil {
		t.Fatalf("baseline artifact invalid: %v", err)
	}

	// Accepted row with empty exclusion consistency: flip accepted false with
	// no exclusion.
	bad := res
	bad.Segments = append([]SegmentRow(nil), res.Segments...)
	bad.Segments[0].Accepted = false
	bad.Segments[0].Exclusion = ""
	if err := validateArtifact(bad, p, manifest); err == nil {
		t.Fatalf("expected validation failure for non-accepted row without exclusion")
	}

	// Manifest counts must match rows.
	badM := manifest
	badM.Counts.SegmentsAccepted++
	if err := validateArtifact(res, p, badM); err == nil {
		t.Fatalf("expected validation failure for manifest count mismatch")
	}

	// Bin aggregation must match accepted rows.
	badBins := res
	badBins.Bins = append([]BinRow(nil), res.Bins...)
	for i := range badBins.Bins {
		if badBins.Bins[i].Split == "all" && badBins.Bins[i].Segments > 0 {
			badBins.Bins[i].DistanceM += 10
			break
		}
	}
	if err := validateArtifact(badBins, p, manifest); err == nil {
		t.Fatalf("expected validation failure for bin distance mismatch")
	}

	// Split must be deterministic from ride_id+seed.
	badSplit := res
	badSplit.Segments = append([]SegmentRow(nil), res.Segments...)
	if badSplit.Segments[0].Split == "fit" {
		badSplit.Segments[0].Split = "holdout"
	} else {
		badSplit.Segments[0].Split = "fit"
	}
	if err := validateArtifact(badSplit, p, manifest); err == nil {
		t.Fatalf("expected validation failure for wrong deterministic split")
	}
}

func TestSplitHashDeterministicAndThresholds(t *testing.T) {
	id := "some-ride-id"
	s1 := assignSplit(id, "seed-a", 0.8)
	s2 := assignSplit(id, "seed-a", 0.8)
	if s1 != s2 || (s1 != "fit" && s1 != "holdout") {
		t.Fatalf("split not deterministic: %q vs %q", s1, s2)
	}
	if assignSplit(id, "seed-a", 1) != "fit" {
		t.Fatalf("fraction 1 should put every ride in fit")
	}
	if assignSplit(id, "seed-a", 0) != "holdout" {
		t.Fatalf("fraction 0 should put every ride in holdout")
	}
	if splitBucket(id, "seed-a") >= 10000 {
		t.Fatalf("bucket out of range")
	}
	fit, hold := 0, 0
	for i := 0; i < 2000; i++ {
		if assignSplit("dist-"+itoa(i), "seed-b", 0.8) == "fit" {
			fit++
		} else {
			hold++
		}
	}
	if fit == 0 || hold == 0 || fit < 1400 || fit > 1800 {
		t.Fatalf("80/20 split distribution off: fit=%d hold=%d", fit, hold)
	}
}

func abs(v float64) float64 {
	if v < 0 {
		return -v
	}
	return v
}
