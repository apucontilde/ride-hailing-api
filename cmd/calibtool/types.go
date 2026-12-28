// Package main implements calibtool, the read-only derivation tool for the
// elevation duration-calibration dataset
// (api_plans/[elevation]_duration_calibration_data.md).
//
// The tool only executes SELECT statements inside READ ONLY transactions. It
// writes a deterministic CSV/JSON artifact under data/elevation_duration_calibration
// (or -output-dir) and never modifies any database.
package main

import (
	"fmt"
	"math"
	"time"

	"ride-hailing-api/internal/routing"
)

const (
	toolName      = "cmd/calibtool"
	toolVersion   = "1"
	schemaVersion = "1"

	// Mirrored verbatim from internal/service/ride_tracking.go (the tracking
	// gates are intentionally the same gates the fare actuals use).
	minFixSegmentM          = 3.0
	maxPlausibleSpeedMps    = 60.0
	defaultSnapToleranceM   = 50.0
	defaultMinSpeedMps      = 1.0
	defaultMaxSpeedMps      = 45.0
	defaultMinSegmentsPerBn = 500
	defaultMinDistancePerBn = 100000.0
	defaultMinRidesPerSplit = 20

	defaultBinWidth     = 0.01
	defaultMaxGrade     = 0.15
	defaultDeadbandM    = 3.8
	defaultFitFraction  = 0.8
	defaultSplitSeed    = "elevation-duration-calibration-v1"
	defaultOutputDir    = "data/elevation_duration_calibration"
	defaultImportDate   = "unknown"
	ambiguousSamplePts  = 21
	defaultColumnsRound = 6
)

// Params are the dataset derivation parameters, fixed for a run and recorded
// in the manifest so two runs are byte-identical and 01_ can reproduce them.
type Params struct {
	SplitSeed       string  `json:"split_seed"`
	FitFraction     float64 `json:"fit_fraction"`
	BinWidth        float64 `json:"bin_width"`
	MaxGrade        float64 `json:"max_grade"`
	DeadbandM       float64 `json:"deadband_m"`
	SnapToleranceM  float64 `json:"snap_tolerance_m"`
	MinSpeedMps     float64 `json:"min_speed_mps"`
	MaxSpeedMps     float64 `json:"max_speed_mps"`
	MinSegmentsBin  int     `json:"min_segments_per_populated_bin"`
	MinDistanceBinM float64 `json:"min_distance_m_per_populated_bin"`
	MinRidesPerBin  int     `json:"min_distinct_rides_per_split_direction_bin"`
}

// RegionGraph is the in-memory native routing graph for one region, loaded from
// that region's own datasource in a READ ONLY transaction.
type RegionGraph struct {
	RegionID          string
	BBox              [4]float64 // lonMin, latMin, lonMax, latMax
	Datasource        string
	Graph             *routing.Graph
	Nodes             map[int64]routing.Node
	Edges             map[int64]graphEdge
	Incident          map[int64][]int64
	PairEdges         map[[2]int64][]int64
	VertexCount       int
	EdgeCount         int
	ElevationCoverage float64
	ElevationLive     bool
	ElevationTags     []string
}

type graphEdge struct {
	ID     int64
	Source int64
	Target int64
	Cost   float64
}

// RideInput is the subset of rides needed for the derivation.
type RideInput struct {
	ID              string
	Status          string
	ActualDurationS *int
	ActualDistanceM *float64
	FareRegionID    string
	PickupLat       float64
	PickupLng       float64
}

// FixInput is one ride_track_points row.
type FixInput struct {
	ID         string
	RideID     string
	Lat        float64
	Lng        float64
	RecordedAt time.Time
}

// SegmentRow is one raw per-segment CSV row (the first 13 columns are the
// proposal's schema; the trailing columns add match/outlier/split/bin detail).
type SegmentRow struct {
	RideID          string
	RegionID        string
	SegmentIndex    int
	TStart          time.Time
	TEnd            time.Time
	DtS             float64
	SegM            float64
	MatchedEdgeID   *int64
	DZ              *float64
	Grade           *float64
	SpeedMps        *float64
	Accepted        bool
	Exclusion       string
	MatchStatus     string
	OutlierClass    string
	Split           string
	GradeBin        string
	RideEligible    bool
	RawDZ           *float64
	EdgeMeters      *float64
	AlternateEdgeID *int64
}

// BinRow is one row of the aggregated bin table (split is all/fit/holdout).
type BinRow struct {
	Split          string
	GradeBin       string
	GradeBinLo     *float64
	GradeBinHi     *float64
	Segments       int
	DistinctRides  int
	DistanceM      float64
	TimeS          float64
	MeanSpeedMps   *float64
	Variance       *float64
	MeanGrade      *float64
	UnderPopulated bool
}

// DeriveInput is the pure input to Derive (synthetic fixtures in unit tests;
// DB rows in run()).
type DeriveInput struct {
	Rides                     []RideInput
	Fixes                     []FixInput
	Regions                   []*RegionGraph
	TrackPointsTotal          int
	TrackPointsCompletedScope int
}

// SplitCoverage is per-bin coverage within one split or region.
type SplitCoverage struct {
	Segments      int     `json:"segments"`
	DistanceM     float64 `json:"distance_m"`
	DistinctRides int     `json:"distinct_rides"`
}

// BinCoverage is manifest per-grade-bin coverage across all cells.
type BinCoverage struct {
	GradeBin              string                   `json:"grade_bin"`
	Lo                    *float64                 `json:"lo"`
	Hi                    *float64                 `json:"hi"`
	Segments              int                      `json:"segments"`
	DistanceM             float64                  `json:"distance_m"`
	TimeS                 float64                  `json:"time_s"`
	MeanSpeedMps          *float64                 `json:"mean_speed_mps"`
	Variance              *float64                 `json:"variance"`
	MeanGrade             *float64                 `json:"mean_grade"`
	DistinctRides         int                      `json:"distinct_rides"`
	Fit                   SplitCoverage            `json:"fit"`
	Holdout               SplitCoverage            `json:"holdout"`
	Regions               map[string]SplitCoverage `json:"regions"`
	UnderPopulated        bool                     `json:"under_populated"`
	UnderPopulatedReasons []string                 `json:"under_populated_reasons"`
}

// Acceptance reports whether the dataset clears the documented bar.
type Acceptance struct {
	MinSegmentsPerPopulatedBin           int      `json:"min_segments_per_populated_bin"`
	MinDistanceMPerPopulatedBin          float64  `json:"min_distance_m_per_populated_bin"`
	MinDistinctRidesPerSplitDirectionBin int      `json:"min_distinct_rides_per_split_direction_bin"`
	Met                                  bool     `json:"met"`
	Blocked                              bool     `json:"blocked"`
	PopulatedBins                        int      `json:"populated_bins"`
	Reasons                              []string `json:"reasons"`
	UnderPopulatedBins                   []string `json:"under_populated_bins"`
	DirectionalRideCountShortfalls       []string `json:"directional_ride_count_shortfalls"`
}

// Counts are the dataset-size and exclusion accounting numbers.
type Counts struct {
	RideTrackPointsTotal             int            `json:"ride_track_points_total"`
	RideTrackPointsCompletedScoped   int            `json:"ride_track_points_completed_scoped"`
	CompletedRidesScoped             int            `json:"completed_rides_scoped"`
	CompletedRidesWithBothActuals    int            `json:"completed_rides_with_both_actuals"`
	CompletedRidesActualsRawGe2Fixes int            `json:"completed_rides_with_actuals_and_raw_ge2_fixes"`
	RidesMissingActuals              int            `json:"rides_missing_actuals"`
	QualifyingRides                  int            `json:"qualifying_rides"`
	QualifyingRidesFit               int            `json:"qualifying_rides_fit"`
	QualifyingRidesHoldout           int            `json:"qualifying_rides_holdout"`
	RidesExcludedByReason            map[string]int `json:"rides_excluded_by_reason"`
	SegmentsTotal                    int            `json:"segments_total"`
	SegmentsGatePassed               int            `json:"segments_gate_passed"`
	SegmentsAccepted                 int            `json:"segments_accepted"`
	SegmentsMatched                  int            `json:"segments_matched"`
	SegmentsAmbiguous                int            `json:"segments_ambiguous"`
	SegmentsUnmatched                int            `json:"segments_unmatched"`
	SegmentsOutlierLow               int            `json:"segments_outlier_low"`
	SegmentsOutlierHigh              int            `json:"segments_outlier_high"`
	SegmentsDuplicateEdge            int            `json:"segments_duplicate_edge"`
	TrimmedSegments                  int            `json:"trimmed_segments"`
	TrimmedFraction                  float64        `json:"trimmed_fraction"`
	TrimmedDistanceM                 float64        `json:"trimmed_distance_m"`
	TrimmedDistanceFraction          float64        `json:"trimmed_distance_fraction"`
	AcceptedDistanceM                float64        `json:"accepted_distance_m"`
	AcceptedTimeS                    float64        `json:"accepted_time_s"`
	AcceptedDistanceMatchedM         float64        `json:"accepted_distance_matched_m"`
	AcceptedDistanceAmbiguousM       float64        `json:"accepted_distance_ambiguous_m"`
	GradeMatchedFractionAcceptedDist float64        `json:"grade_matched_fraction_of_accepted_distance"`
	GatePassedDistanceM              float64        `json:"gate_passed_distance_m"`
	UnmatchedDistanceM               float64        `json:"unmatched_distance_m"`
	UnmatchedFractionGatePassedDist  float64        `json:"unmatched_fraction_of_gate_passed_distance"`
	ExcludedSegmentsByReason         map[string]int `json:"excluded_segments_by_reason"`
}

// DeriveResult is the purely-computed dataset before manifest metadata.
type DeriveResult struct {
	Segments   []SegmentRow
	Bins       []BinRow
	Coverage   []BinCoverage
	Counts     Counts
	Acceptance Acceptance
}

// RegionSummary is one row of manifest region provenance.
type RegionSummary struct {
	RegionID          string   `json:"region_id"`
	Status            string   `json:"status"` // loaded / skipped
	SkipReason        string   `json:"skip_reason,omitempty"`
	Datasource        string   `json:"datasource"`
	Vertices          int      `json:"vertices"`
	Edges             int      `json:"edges"`
	ElevationLive     bool     `json:"elevation_live"`
	ElevationCoverage float64  `json:"elevation_coverage_fraction"`
	ElevationTags     []string `json:"elevation_source_tags"`
}

// SourceInfo records provenance of the DB inputs (credentials stripped).
type SourceInfo struct {
	Database        string   `json:"database"`
	Datasources     []string `json:"datasources"`
	RegionFilter    string   `json:"region_filter"`
	TimeWindowFrom  string   `json:"time_window_from"`
	TimeWindowTo    string   `json:"time_window_to"`
	ImportDate      string   `json:"import_date"`
	ImportDateKnown bool     `json:"import_date_known"`
}

// Provenance records the documented accuracy limits and bias direction.
type Provenance struct {
	AccuracyLimits []string `json:"accuracy_limits"`
	BiasDirection  string   `json:"bias_direction"`
	Clock          string   `json:"clock"`
}

// FitProcedure is a manifest pointer to the documented fit procedure.
type FitProcedure struct {
	DocumentedAt       string `json:"documented_at"`
	FittingSplit       string `json:"fitting_split"`
	HoldoutSplit       string `json:"holdout_split"`
	Weight             string `json:"weight"`
	Aggregation        string `json:"aggregation"`
	Robustness         string `json:"robustness"`
	Model              string `json:"model"`
	ConstantsNotFitted bool   `json:"constants_not_fitted"`
	RawTable           string `json:"raw_table"`
	BinTable           string `json:"bin_table"`
}

// Manifest is the deterministic JSON provenance/coverage artifact.
type Manifest struct {
	SchemaVersion string          `json:"schema_version"`
	Tool          string          `json:"tool"`
	ToolVersion   string          `json:"tool_version"`
	SplitSeed     string          `json:"split_seed"`
	FitFraction   float64         `json:"fit_fraction"`
	Parameters    Params          `json:"parameters"`
	Source        SourceInfo      `json:"source"`
	Provenance    Provenance      `json:"provenance"`
	Regions       []RegionSummary `json:"regions"`
	Counts        Counts          `json:"counts"`
	GradeCoverage []BinCoverage   `json:"grade_coverage"`
	Acceptance    Acceptance      `json:"acceptance"`
	FitProcedure  FitProcedure    `json:"fit_procedure"`
}

// AccuracyLimits is the verbatim provenance block required by the plan.
var AccuracyLimits = []string{
	"fix-to-fix distance is a straight-line (haversine) lower bound, not map-matched",
	"sparse or throttled fixes undercount curves and switchbacks",
	"wall-clock recorded_at includes any dwell while fixes keep arriving",
	"there is no accuracy-radius, heading, or per-fix elevation filtering",
	"because distance is a lower bound, derived speed is biased low",
	"one ride contributes at most one accepted sample per matched edge (first chronological pass)",
	"grade uses the native graph edge elevation delta with the shipped DeadbandM and MaxGrade clamp",
}

// roundFixed rounds to a fixed decimal count and normalises -0.
func roundFixed(v float64, decimals int) float64 {
	if math.IsNaN(v) || math.IsInf(v, 0) {
		return v
	}
	p := math.Pow10(decimals)
	r := math.Round(v*p) / p
	if r == 0 {
		return 0
	}
	return r
}

func formatFixed(v float64, decimals int) string {
	if math.IsNaN(v) || math.IsInf(v, 0) {
		return ""
	}
	return fmt.Sprintf("%.*f", decimals, roundFixed(v, decimals))
}
