package main

import (
	"bytes"
	"flag"
	"os"
	"regexp"
	"strings"
	"testing"
	"time"

	"ride-hailing-api/internal/config"
)

func TestFlagDefaultsMatchSharedConstants(t *testing.T) {
	fs := flag.NewFlagSet("calibtool", flag.ContinueOnError)
	f := registerFlags(fs)
	if err := fs.Parse(nil); err != nil {
		t.Fatalf("parse defaults: %v", err)
	}
	if *f.elevationMinCover != config.DefaultElevationMinCoverage {
		t.Fatalf("elevation-min-coverage=%v want shared %v", *f.elevationMinCover, config.DefaultElevationMinCoverage)
	}
	if *f.binWidth != defaultBinWidth || *f.maxGrade != defaultMaxGrade || *f.deadbandM != defaultDeadbandM {
		t.Fatalf("default bins/grade/deadband drifted")
	}
	if *f.fitFraction != defaultFitFraction || *f.splitSeed != defaultSplitSeed {
		t.Fatalf("default split drifted")
	}
	if *f.snapToleranceM != defaultSnapToleranceM || *f.minSpeedMps != defaultMinSpeedMps || *f.maxSpeedMps != defaultMaxSpeedMps {
		t.Fatalf("default snap/outlier drifted")
	}
	if *f.minSegmentsPerBin != defaultMinSegmentsPerBn || *f.minDistancePerBinM != defaultMinDistancePerBn || *f.minRidesPerSplitBin != defaultMinRidesPerSplit {
		t.Fatalf("default acceptance bar drifted")
	}
	if *f.outputDir != defaultOutputDir || *f.allowInsufficient {
		t.Fatalf("default output/allow-insufficient drifted")
	}
}

func TestValidateFlagsTable(t *testing.T) {
	base := func(mut func(f *calibFlags)) calibFlags {
		fs := flag.NewFlagSet("calibtool", flag.ContinueOnError)
		f := registerFlags(fs)
		if err := fs.Parse(nil); err != nil {
			t.Fatalf("parse: %v", err)
		}
		if mut != nil {
			mut(&f)
		}
		return f
	}
	str := func(v string) *string { return &v }
	flt := func(v float64) *float64 { return &v }
	in := func(v int) *int { return &v }
	bl := func(v bool) *bool { return &v }

	cases := []struct {
		name    string
		mut     func(f *calibFlags)
		wantErr bool
	}{
		{"valid_defaults", nil, false},
		{"valid_custom", func(f *calibFlags) {
			f.region = str("cr-sj")
			f.from = str("2026-01-01T00:00:00Z")
			f.to = str("2026-12-31T23:59:59Z")
			f.fitFraction = flt(0.75)
			f.allowInsufficient = bl(true)
		}, false},
		{"missing_db_url", func(f *calibFlags) { f.databaseURL = str("") }, true},
		{"empty_output", func(f *calibFlags) { f.outputDir = str("  ") }, true},
		{"bad_region", func(f *calibFlags) { f.region = str("bad region!") }, true},
		{"empty_seed", func(f *calibFlags) { f.splitSeed = str("") }, true},
		{"fit_fraction_zero", func(f *calibFlags) { f.fitFraction = flt(0) }, true},
		{"fit_fraction_one", func(f *calibFlags) { f.fitFraction = flt(1) }, true},
		{"fit_fraction_nan", func(f *calibFlags) { f.fitFraction = flt(nan()) }, true},
		{"max_grade_zero", func(f *calibFlags) { f.maxGrade = flt(0) }, true},
		{"max_grade_too_big", func(f *calibFlags) { f.maxGrade = flt(1.1) }, true},
		{"bin_width_zero", func(f *calibFlags) { f.binWidth = flt(0) }, true},
		{"bin_width_not_dividing", func(f *calibFlags) { f.binWidth = flt(0.007) }, true},
		{"deadband_negative", func(f *calibFlags) { f.deadbandM = flt(-0.1) }, true},
		{"coverage_zero", func(f *calibFlags) { f.elevationMinCover = flt(0) }, true},
		{"coverage_gt_one", func(f *calibFlags) { f.elevationMinCover = flt(1.1) }, true},
		{"snap_zero", func(f *calibFlags) { f.snapToleranceM = flt(0) }, true},
		{"min_speed_negative", func(f *calibFlags) { f.minSpeedMps = flt(-1) }, true},
		{"max_speed_le_min", func(f *calibFlags) { f.maxSpeedMps = flt(1); f.minSpeedMps = flt(2) }, true},
		{"min_segments_zero", func(f *calibFlags) { f.minSegmentsPerBin = in(0) }, true},
		{"min_distance_zero", func(f *calibFlags) { f.minDistancePerBinM = flt(0) }, true},
		{"min_rides_zero", func(f *calibFlags) { f.minRidesPerSplitBin = in(0) }, true},
		{"bad_from", func(f *calibFlags) { f.from = str("not-a-time") }, true},
		{"bad_to", func(f *calibFlags) { f.to = str("2026-13-01") }, true},
		{"from_not_before_to", func(f *calibFlags) {
			f.from = str("2026-01-02T00:00:00Z")
			f.to = str("2026-01-01T00:00:00Z")
		}, true},
		{"from_equals_to", func(f *calibFlags) {
			f.from = str("2026-01-01T00:00:00Z")
			f.to = str("2026-01-01T00:00:00Z")
		}, true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			f := base(tc.mut)
			p, from, to, err := validateFlags(f)
			if tc.wantErr {
				if err == nil {
					t.Fatalf("expected error, got params=%+v", p)
				}
				return
			}
			if err != nil {
				t.Fatalf("unexpected error: %v", err)
			}
			if p.SplitSeed != *f.splitSeed || p.BinWidth != *f.binWidth || p.MaxGrade != *f.maxGrade {
				t.Fatalf("params not mapped: %+v", p)
			}
			if (from != nil) != (*f.from != "") || (to != nil) != (*f.to != "") {
				t.Fatalf("time window pointers wrong: from=%v to=%v", from, to)
			}
		})
	}
}

func TestValidateFlagsTimeWindowCanonicalUTC(t *testing.T) {
	fs := flag.NewFlagSet("calibtool", flag.ContinueOnError)
	f := registerFlags(fs)
	if err := fs.Parse([]string{"-from", "2026-06-01T02:00:00+02:00", "-to", "2026-06-02T00:00:00Z"}); err != nil {
		t.Fatalf("parse: %v", err)
	}
	_, from, to, err := validateFlags(f)
	if err != nil {
		t.Fatalf("validate: %v", err)
	}
	if from == nil || to == nil {
		t.Fatalf("expected both times")
	}
	if got := canonicalTime(from); got != "2026-06-01T00:00:00Z" {
		t.Fatalf("from canonical=%q", got)
	}
	if got := canonicalTime(to); got != "2026-06-02T00:00:00Z" {
		t.Fatalf("to canonical=%q", got)
	}
	if !from.Before(*to) && !from.Equal(*to) {
		// from is 00:00Z on 06-01, before 06-02; explicit check
		t.Fatalf("expected from < to")
	}
	_ = time.UTC
}

func TestRunFlagValidationReturnsExit2WithoutDB(t *testing.T) {
	var out, errBuf bytes.Buffer
	code, err := run([]string{"-bin-width", "0"}, &out, &errBuf)
	if code != 2 || err == nil {
		t.Fatalf("code=%d err=%v want exit 2", code, err)
	}
	code, err = run([]string{"-help"}, &out, &errBuf)
	if code != 0 || err != nil {
		t.Fatalf("help code=%d err=%v want 0", code, err)
	}
}

func TestReadOnlySQLAndNoExecInNonTestSources(t *testing.T) {
	banned := regexp.MustCompile(`(?i)\b(INSERT|UPDATE|DELETE|CREATE|DROP|ALTER|TRUNCATE|COPY|GRANT|REVOKE|MERGE|CALL|DO)\b`)
	for _, q := range allReadOnlyQueries {
		trimmed := strings.TrimSpace(q)
		if !strings.HasPrefix(strings.ToUpper(trimmed), "SELECT") {
			t.Errorf("query does not start with SELECT: %q", trimmed)
		}
		if banned.MatchString(q) {
			t.Errorf("query contains write/DDL keyword: %q", trimmed)
		}
	}
	entries, err := os.ReadDir(".")
	if err != nil {
		t.Fatalf("read dir: %v", err)
	}
	for _, e := range entries {
		name := e.Name()
		if e.IsDir() || !strings.HasSuffix(name, ".go") || strings.HasSuffix(name, "_test.go") {
			continue
		}
		b, err := os.ReadFile(name)
		if err != nil {
			t.Fatalf("read %s: %v", name, err)
		}
		src := string(b)
		for _, bad := range []string{"ExecContext(", ".Exec(", "INSERT INTO", "UPDATE ", "DELETE FROM", "TRUNCATE ", "CREATE TABLE", "ALTER TABLE", "DROP TABLE"} {
			if strings.Contains(src, bad) {
				t.Errorf("%s contains forbidden write/exec token %q", name, bad)
			}
		}
	}
}

func TestSanitizeDatabaseURLStripsPassword(t *testing.T) {
	got := sanitizeDatabaseURL("postgres://ridehail:secret@localhost:5432/ridehailing?sslmode=disable")
	if strings.Contains(got, "secret") || !strings.Contains(got, "ridehail@localhost:5432/ridehailing") {
		t.Fatalf("sanitized=%q", got)
	}
}

func nan() float64 {
	var zero float64
	return zero / zero
}
