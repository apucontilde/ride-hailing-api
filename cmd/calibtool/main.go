package main

import (
	"context"
	"database/sql"
	"errors"
	"flag"
	"fmt"
	"io"
	"net"
	"net/url"
	"os"
	"sort"
	"strconv"
	"strings"
	"time"

	_ "github.com/lib/pq" // postgres driver

	"ride-hailing-api/internal/config"
	"ride-hailing-api/internal/routing"
)

// calibFlags mirrors elevtool's registerFlags pattern so tests can pin defaults
// on a fresh FlagSet.
type calibFlags struct {
	databaseURL         *string
	region              *string
	from                *string
	to                  *string
	outputDir           *string
	importDate          *string
	splitSeed           *string
	fitFraction         *float64
	binWidth            *float64
	maxGrade            *float64
	deadbandM           *float64
	elevationMinCover   *float64
	snapToleranceM      *float64
	minSpeedMps         *float64
	maxSpeedMps         *float64
	minSegmentsPerBin   *int
	minDistancePerBinM  *float64
	minRidesPerSplitBin *int
	allowInsufficient   *bool
}

func registerFlags(fs *flag.FlagSet) calibFlags {
	var f calibFlags
	f.databaseURL = fs.String("database-url", envDatabaseURL(), "Postgres connection URL (read-only; env DB_* defaults)")
	f.region = fs.String("region", "", "scope to one routing_regions.region_id (default all registered regions)")
	f.from = fs.String("from", "", "inclusive completed_at lower bound (RFC3339, UTC)")
	f.to = fs.String("to", "", "exclusive completed_at upper bound (RFC3339, UTC)")
	f.outputDir = fs.String("output-dir", defaultOutputDir, "artifact directory (segments.csv, bins.csv, manifest.json)")
	f.importDate = fs.String("import-date", defaultImportDate, "road-network/elevation import date recorded in manifest provenance")
	f.splitSeed = fs.String("split-seed", defaultSplitSeed, "fixed seed for deterministic hash-based ride split")
	f.fitFraction = fs.Float64("fit-fraction", defaultFitFraction, "fraction of rides assigned to the fit split")
	f.binWidth = fs.Float64("bin-width", defaultBinWidth, "signed-grade bin width over [-max-grade, +max-grade]")
	f.maxGrade = fs.Float64("max-grade", defaultMaxGrade, "grade clamp / bin range half-width (shipped ROUTING_MAX_GRADE)")
	f.deadbandM = fs.Float64("deadband-m", defaultDeadbandM, "elevation deadband in metres (shipped ROUTING_ELEV_DEADBAND_M)")
	f.elevationMinCover = fs.Float64("elevation-min-coverage", config.DefaultElevationMinCoverage, "shipped elevation coverage gate; regions below it are skipped")
	f.snapToleranceM = fs.Float64("snap-tolerance-m", defaultSnapToleranceM, "fixed snap tolerance in metres for fix-to-road matching")
	f.minSpeedMps = fs.Float64("min-speed-mps", defaultMinSpeedMps, "low road-speed outlier gate (m/s)")
	f.maxSpeedMps = fs.Float64("max-speed-mps", defaultMaxSpeedMps, "high road-speed outlier gate (m/s)")
	f.minSegmentsPerBin = fs.Int("min-segments-per-bin", defaultMinSegmentsPerBn, "acceptance bar: min accepted segments per populated bin")
	f.minDistancePerBinM = fs.Float64("min-distance-per-bin-m", defaultMinDistancePerBn, "acceptance bar: min accepted distance metres per populated bin")
	f.minRidesPerSplitBin = fs.Int("min-rides-per-split-direction-bin", defaultMinRidesPerSplit, "acceptance bar: min distinct rides per split per uphill/downhill populated bin")
	f.allowInsufficient = fs.Bool("allow-insufficient", false, "write artifact and exit 0 even when acceptance bar is not met")
	return f
}

func envDatabaseURL() string {
	return fmt.Sprintf("postgres://%s:%s@%s:%s/%s?sslmode=%s",
		getenv("DB_USER", "ridehail"), getenv("DB_PASSWORD", "ridehail_pass"),
		getenv("DB_HOST", "localhost"), getenv("DB_PORT", "5432"),
		getenv("DB_NAME", "ridehailing"), getenv("DB_SSLMODE", "disable"))
}

func getenv(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}

func validRegionID(s string) bool {
	if s == "" {
		return false
	}
	for _, c := range s {
		allowed := (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') ||
			(c >= '0' && c <= '9') || c == '_' || c == '-'
		if !allowed {
			return false
		}
	}
	return true
}

func validateFlags(f calibFlags) (Params, *time.Time, *time.Time, error) {
	var p Params
	var fromPtr, toPtr *time.Time
	if *f.databaseURL == "" {
		return p, nil, nil, fmt.Errorf("no database URL: pass -database-url or set DB_HOST/DB_PORT/DB_USER/DB_PASSWORD/DB_NAME")
	}
	if strings.TrimSpace(*f.outputDir) == "" {
		return p, nil, nil, fmt.Errorf("-output-dir must not be empty")
	}
	if *f.region != "" && !validRegionID(*f.region) {
		return p, nil, nil, fmt.Errorf("-region %q is not a valid region id ([A-Za-z0-9_-]+)", *f.region)
	}
	if *f.splitSeed == "" {
		return p, nil, nil, fmt.Errorf("-split-seed must not be empty")
	}
	if !finite(*f.fitFraction) || !(*f.fitFraction > 0 && *f.fitFraction < 1) {
		return p, nil, nil, fmt.Errorf("-fit-fraction must be in (0,1), got %v", *f.fitFraction)
	}
	if !finite(*f.maxGrade) || *f.maxGrade <= 0 || *f.maxGrade > 1 {
		return p, nil, nil, fmt.Errorf("-max-grade must be in (0,1], got %v", *f.maxGrade)
	}
	if !finite(*f.binWidth) || *f.binWidth <= 0 {
		return p, nil, nil, fmt.Errorf("-bin-width must be > 0, got %v", *f.binWidth)
	}
	if _, err := buildGradeBins(*f.maxGrade, *f.binWidth); err != nil {
		return p, nil, nil, fmt.Errorf("invalid grade bins: %w", err)
	}
	if !finite(*f.deadbandM) || *f.deadbandM < 0 {
		return p, nil, nil, fmt.Errorf("-deadband-m must be >= 0, got %v", *f.deadbandM)
	}
	if !finite(*f.elevationMinCover) || *f.elevationMinCover <= 0 || *f.elevationMinCover > 1 {
		return p, nil, nil, fmt.Errorf("-elevation-min-coverage must be in (0,1], got %v", *f.elevationMinCover)
	}
	if !finite(*f.snapToleranceM) || *f.snapToleranceM <= 0 {
		return p, nil, nil, fmt.Errorf("-snap-tolerance-m must be > 0, got %v", *f.snapToleranceM)
	}
	if !finite(*f.minSpeedMps) || *f.minSpeedMps < 0 {
		return p, nil, nil, fmt.Errorf("-min-speed-mps must be >= 0, got %v", *f.minSpeedMps)
	}
	if !finite(*f.maxSpeedMps) || *f.maxSpeedMps <= *f.minSpeedMps {
		return p, nil, nil, fmt.Errorf("-max-speed-mps (%v) must be > -min-speed-mps (%v)", *f.maxSpeedMps, *f.minSpeedMps)
	}
	if *f.minSegmentsPerBin <= 0 {
		return p, nil, nil, fmt.Errorf("-min-segments-per-bin must be > 0, got %d", *f.minSegmentsPerBin)
	}
	if !finite(*f.minDistancePerBinM) || *f.minDistancePerBinM <= 0 {
		return p, nil, nil, fmt.Errorf("-min-distance-per-bin-m must be > 0, got %v", *f.minDistancePerBinM)
	}
	if *f.minRidesPerSplitBin <= 0 {
		return p, nil, nil, fmt.Errorf("-min-rides-per-split-direction-bin must be > 0, got %d", *f.minRidesPerSplitBin)
	}
	if *f.from != "" {
		t, err := time.Parse(time.RFC3339, *f.from)
		if err != nil {
			return p, nil, nil, fmt.Errorf("invalid -from (want RFC3339): %w", err)
		}
		u := t.UTC()
		fromPtr = &u
	}
	if *f.to != "" {
		t, err := time.Parse(time.RFC3339, *f.to)
		if err != nil {
			return p, nil, nil, fmt.Errorf("invalid -to (want RFC3339): %w", err)
		}
		u := t.UTC()
		toPtr = &u
	}
	if fromPtr != nil && toPtr != nil && !fromPtr.Before(*toPtr) {
		return p, nil, nil, fmt.Errorf("-from (%s) must be before -to (%s)", *f.from, *f.to)
	}
	p = Params{
		SplitSeed:       *f.splitSeed,
		FitFraction:     *f.fitFraction,
		BinWidth:        *f.binWidth,
		MaxGrade:        *f.maxGrade,
		DeadbandM:       *f.deadbandM,
		SnapToleranceM:  *f.snapToleranceM,
		MinSpeedMps:     *f.minSpeedMps,
		MaxSpeedMps:     *f.maxSpeedMps,
		MinSegmentsBin:  *f.minSegmentsPerBin,
		MinDistanceBinM: *f.minDistancePerBinM,
		MinRidesPerBin:  *f.minRidesPerSplitBin,
	}
	return p, fromPtr, toPtr, nil
}

func main() {
	code, err := run(os.Args[1:], os.Stdout, os.Stderr)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
	}
	if code != 0 {
		os.Exit(code)
	}
}

// run returns (exitCode, error). Exit 0 success, 1 runtime/IO/DB/validation,
// 2 flag validation, 3 dataset written but insufficient and -allow-insufficient
// was not passed.
func run(args []string, stdout, stderr io.Writer) (int, error) {
	fs := flag.NewFlagSet("calibtool", flag.ContinueOnError)
	fs.SetOutput(stderr)
	f := registerFlags(fs)
	if err := fs.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return 0, nil
		}
		return 2, err
	}
	p, fromPtr, toPtr, err := validateFlags(f)
	if err != nil {
		return 2, fmt.Errorf("calibtool: %w", err)
	}
	if *f.importDate == "" {
		*f.importDate = defaultImportDate
	}

	ctx := context.Background()
	db, err := sql.Open("postgres", *f.databaseURL)
	if err != nil {
		return 1, fmt.Errorf("calibtool: open database: %w", err)
	}
	defer func() {
		if cerr := db.Close(); cerr != nil {
			_, _ = fmt.Fprintf(stderr, "calibtool: close database: %v\n", cerr)
		}
	}()

	mainTx, err := db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true, Isolation: sql.LevelRepeatableRead})
	if err != nil {
		return 1, fmt.Errorf("calibtool: begin read-only transaction: %w", err)
	}
	defer func() {
		if rerr := mainTx.Rollback(); rerr != nil && !errors.Is(rerr, sql.ErrTxDone) {
			_, _ = fmt.Fprintf(stderr, "calibtool: rollback main transaction: %v\n", rerr)
		}
	}()

	var totalTrackPoints int
	if scanErr := mainTx.QueryRowContext(ctx, countTrackPointsSQL).Scan(&totalTrackPoints); scanErr != nil {
		return 1, fmt.Errorf("calibtool: count ride_track_points: %w", scanErr)
	}

	regionRows, err := loadRegionRows(ctx, mainTx)
	if err != nil {
		return 1, fmt.Errorf("calibtool: load routing_regions: %w", err)
	}
	selected := make([]regionRow, 0, len(regionRows))
	for _, rr := range regionRows {
		if *f.region != "" && rr.RegionID != *f.region {
			continue
		}
		selected = append(selected, rr)
	}
	if *f.region != "" && len(selected) == 0 {
		return 1, fmt.Errorf("calibtool: region %q not found in routing_regions", *f.region)
	}

	datasources, err := loadDatasourceRows(ctx, mainTx)
	if err != nil {
		return 1, fmt.Errorf("calibtool: load routing_datasources: %w", err)
	}

	rides, err := loadRides(ctx, mainTx, fromPtr, toPtr)
	if err != nil {
		return 1, fmt.Errorf("calibtool: load completed rides: %w", err)
	}
	fixes, err := loadFixes(ctx, mainTx, fromPtr, toPtr)
	if err != nil {
		return 1, fmt.Errorf("calibtool: load ride_track_points: %w", err)
	}

	loadedRegions := make([]*RegionGraph, 0, len(selected))
	summaries := make([]RegionSummary, 0, len(selected))
	usedDatasources := map[string]string{}
	closeDatabases := make([]*sql.DB, 0)
	defer func() {
		for _, d := range closeDatabases {
			if cerr := d.Close(); cerr != nil {
				_, _ = fmt.Fprintf(stderr, "calibtool: close datasource: %v\n", cerr)
			}
		}
	}()

	for _, rr := range selected {
		summary := RegionSummary{
			RegionID:      rr.RegionID,
			Datasource:    rr.Datasource,
			ElevationTags: []string{},
		}
		graphDB := db
		if rr.Datasource != "" {
			ds, ok := datasources[rr.Datasource]
			if !ok {
				summary.Status = "skipped"
				summary.SkipReason = "datasource_missing"
				summaries = append(summaries, summary)
				_, _ = fmt.Fprintf(stderr, "calibtool: skip region %s: datasource %s missing\n", rr.RegionID, rr.Datasource)
				continue
			}
			usedDatasources[ds.ID] = fmt.Sprintf("%s@%s/%s(%s)", ds.ID,
				net.JoinHostPort(ds.Host, strconv.Itoa(ds.Port)), ds.DBName, ds.DBUser)
			remote, openErr := sql.Open("postgres", datasourceDSN(ds))
			if openErr != nil {
				summary.Status = "skipped"
				summary.SkipReason = "datasource_open_failed"
				summaries = append(summaries, summary)
				_, _ = fmt.Fprintf(stderr, "calibtool: skip region %s: open datasource %s: %v\n", rr.RegionID, ds.ID, openErr)
				continue
			}
			closeDatabases = append(closeDatabases, remote)
			graphDB = remote
		}
		rg, skipReason, detail := loadRegionGraph(ctx, graphDB, rr, *f.elevationMinCover)
		if skipReason != "" {
			summary.Status = "skipped"
			summary.SkipReason = skipReason
			summaries = append(summaries, summary)
			_, _ = fmt.Fprintf(stderr, "calibtool: skip region %s: %s (%v)\n", rr.RegionID, skipReason, detail)
			continue
		}
		summary.Status = "loaded"
		summary.Vertices = rg.VertexCount
		summary.Edges = rg.EdgeCount
		summary.ElevationLive = rg.ElevationLive
		summary.ElevationCoverage = rg.ElevationCoverage
		summary.ElevationTags = rg.ElevationTags
		summaries = append(summaries, summary)
		loadedRegions = append(loadedRegions, rg)
	}

	res, err := deriveDataset(DeriveInput{
		Rides:                     rides,
		Fixes:                     fixes,
		Regions:                   loadedRegions,
		TrackPointsTotal:          totalTrackPoints,
		TrackPointsCompletedScope: len(fixes),
	}, p)
	if err != nil {
		return 1, fmt.Errorf("calibtool: derive dataset: %w", err)
	}

	dsList := make([]string, 0, len(usedDatasources))
	for _, v := range usedDatasources {
		dsList = append(dsList, v)
	}
	sort.Strings(dsList)
	source := SourceInfo{
		Database:       sanitizeDatabaseURL(*f.databaseURL),
		Datasources:    dsList,
		RegionFilter:   *f.region,
		TimeWindowFrom: canonicalTime(fromPtr),
		TimeWindowTo:   canonicalTime(toPtr),
		ImportDate:     *f.importDate,
	}
	manifest := buildManifest(p, source, summaries, res)
	files, err := encodeArtifact(res, p, manifest)
	if err != nil {
		return 1, fmt.Errorf("calibtool: validate/encode artifact: %w", err)
	}
	if err := writeArtifactAtomic(*f.outputDir, files); err != nil {
		return 1, fmt.Errorf("calibtool: write artifact: %w", err)
	}

	_, _ = fmt.Fprintf(stdout, "calibtool: wrote %s (%d segments, %d accepted, %.3f km; %d qualifying rides)\n",
		*f.outputDir, manifest.Counts.SegmentsTotal, manifest.Counts.SegmentsAccepted,
		manifest.Counts.AcceptedDistanceM/1000.0, manifest.Counts.QualifyingRides)
	_, _ = fmt.Fprintf(stdout, "calibtool: acceptance met=%v blocked=%v reasons=%d shortfalls=%d\n",
		manifest.Acceptance.Met, manifest.Acceptance.Blocked,
		len(manifest.Acceptance.Reasons), len(manifest.Acceptance.DirectionalRideCountShortfalls))

	if !manifest.Acceptance.Met && !*f.allowInsufficient {
		msgParts := append([]string(nil), manifest.Acceptance.Reasons...)
		msgParts = append(msgParts, manifest.Acceptance.DirectionalRideCountShortfalls...)
		if len(msgParts) > 5 {
			msgParts = append(msgParts[:5], fmt.Sprintf("... (%d more)", len(msgParts)-5))
		}
		return 3, fmt.Errorf("calibtool: dataset is INSUFFICIENT for fitting (%s); artifact written for inspection; 01_ must stay blocked",
			strings.Join(msgParts, "; "))
	}
	return 0, nil
}

type regionRow struct {
	RegionID   string
	BBox       [4]float64
	Default    bool
	Datasource string
}

type datasourceRow struct {
	ID     string
	Host   string
	Port   int
	DBName string
	DBUser string
}

func loadRegionRows(ctx context.Context, tx *sql.Tx) ([]regionRow, error) {
	rows, err := tx.QueryContext(ctx, listRegionsSQL)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	out := make([]regionRow, 0)
	for rows.Next() {
		var rr regionRow
		var lonMin, latMin, lonMax, latMax float64
		if err := rows.Scan(&rr.RegionID, &lonMin, &latMin, &lonMax, &latMax, &rr.Default, &rr.Datasource); err != nil {
			return nil, err
		}
		rr.BBox = [4]float64{lonMin, latMin, lonMax, latMax}
		out = append(out, rr)
	}
	return out, rows.Err()
}

func loadDatasourceRows(ctx context.Context, tx *sql.Tx) (map[string]datasourceRow, error) {
	rows, err := tx.QueryContext(ctx, listDatasourcesSQL)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	out := map[string]datasourceRow{}
	for rows.Next() {
		var ds datasourceRow
		if err := rows.Scan(&ds.ID, &ds.Host, &ds.Port, &ds.DBName, &ds.DBUser); err != nil {
			return nil, err
		}
		out[ds.ID] = ds
	}
	return out, rows.Err()
}

func loadRides(ctx context.Context, tx *sql.Tx, from, to *time.Time) ([]RideInput, error) {
	var fromArg, toArg interface{}
	if from != nil {
		fromArg = *from
	}
	if to != nil {
		toArg = *to
	}
	rows, err := tx.QueryContext(ctx, listRidesSQL, fromArg, toArg)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	out := make([]RideInput, 0)
	for rows.Next() {
		var id, fareRegion string
		var dur sql.NullInt64
		var dist sql.NullFloat64
		var lat, lng float64
		if err := rows.Scan(&id, &dur, &dist, &fareRegion, &lat, &lng); err != nil {
			return nil, err
		}
		r := RideInput{
			ID: id, Status: "completed", FareRegionID: fareRegion,
			PickupLat: lat, PickupLng: lng,
		}
		if dur.Valid {
			v := int(dur.Int64)
			r.ActualDurationS = &v
		}
		if dist.Valid {
			v := dist.Float64
			r.ActualDistanceM = &v
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

func loadFixes(ctx context.Context, tx *sql.Tx, from, to *time.Time) ([]FixInput, error) {
	var fromArg, toArg interface{}
	if from != nil {
		fromArg = *from
	}
	if to != nil {
		toArg = *to
	}
	rows, err := tx.QueryContext(ctx, listTrackPointsSQL, fromArg, toArg)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	out := make([]FixInput, 0)
	for rows.Next() {
		var f FixInput
		if err := rows.Scan(&f.RideID, &f.ID, &f.Lat, &f.Lng, &f.RecordedAt); err != nil {
			return nil, err
		}
		out = append(out, f)
	}
	return out, rows.Err()
}

func datasourceDSN(ds datasourceRow) string {
	u := &url.URL{
		Scheme: "postgres",
		Host:   net.JoinHostPort(ds.Host, strconv.Itoa(ds.Port)),
		Path:   "/" + ds.DBName,
	}
	key := "DATASOURCE_" + strings.ToUpper(strings.ReplaceAll(ds.ID, "-", "_")) + "_PASSWORD"
	if pw := os.Getenv(key); pw != "" {
		u.User = url.UserPassword(ds.DBUser, pw)
	} else {
		u.User = url.User(ds.DBUser)
	}
	q := url.Values{}
	q.Set("sslmode", getenv("ROUTING_DATASOURCE_SSLMODE", "disable"))
	q.Set("connect_timeout", "5")
	u.RawQuery = q.Encode()
	return u.String()
}

func sanitizeDatabaseURL(raw string) string {
	u, err := url.Parse(raw)
	if err != nil {
		return "unparseable"
	}
	if u.User != nil {
		u.User = url.User(u.User.Username())
	}
	return u.String()
}

func loadRegionGraph(ctx context.Context, db *sql.DB, rr regionRow, minCoverage float64) (*RegionGraph, string, error) {
	tx, err := db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true, Isolation: sql.LevelRepeatableRead})
	if err != nil {
		return nil, "datasource_open_failed", err
	}
	defer func() { _ = tx.Rollback() }()

	nodes, known, err := loadNodes(ctx, tx, rr.RegionID)
	if err != nil {
		return nil, "datasource_query_failed", err
	}
	edges, err := loadEdges(ctx, tx, rr.RegionID)
	if err != nil {
		return nil, "datasource_query_failed", err
	}
	tags, tagErr := loadTags(ctx, tx, rr.RegionID)
	if tagErr != nil {
		tags = []string{}
	}
	if len(nodes) == 0 || len(edges) == 0 {
		return nil, "empty_graph", nil
	}
	rg := buildRegionGraph(rr.RegionID, rr.BBox, rr.Datasource, nodes, edges, known, minCoverage, tags)
	if !rg.ElevationLive {
		return nil, "elevation_coverage_below_gate", nil
	}
	return rg, "", nil
}

func loadNodes(ctx context.Context, tx *sql.Tx, regionID string) ([]routing.Node, map[int64]bool, error) {
	rows, err := tx.QueryContext(ctx, loadRegionNodesSQL, regionID)
	if err != nil {
		return nil, nil, err
	}
	defer func() { _ = rows.Close() }()
	nodes := make([]routing.Node, 0)
	known := map[int64]bool{}
	for rows.Next() {
		var id int64
		var lat, lng float64
		var ele sql.NullFloat64
		if err := rows.Scan(&id, &lat, &lng, &ele); err != nil {
			return nil, nil, err
		}
		n := routing.Node{ID: id, Lat: lat, Lng: lng}
		if ele.Valid {
			n.EleM = ele.Float64
			known[id] = true
		}
		nodes = append(nodes, n)
	}
	return nodes, known, rows.Err()
}

func loadEdges(ctx context.Context, tx *sql.Tx, regionID string) ([]graphEdge, error) {
	rows, err := tx.QueryContext(ctx, loadRegionEdgesSQL, regionID)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	edges := make([]graphEdge, 0)
	for rows.Next() {
		var e graphEdge
		if err := rows.Scan(&e.ID, &e.Source, &e.Target, &e.Cost); err != nil {
			return nil, err
		}
		edges = append(edges, e)
	}
	return edges, rows.Err()
}

func loadTags(ctx context.Context, tx *sql.Tx, regionID string) ([]string, error) {
	rows, err := tx.QueryContext(ctx, loadRegionElevationTagsSQL, regionID)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	tags := make([]string, 0)
	for rows.Next() {
		var tag string
		if err := rows.Scan(&tag); err != nil {
			return nil, err
		}
		tags = append(tags, tag)
	}
	return tags, rows.Err()
}
