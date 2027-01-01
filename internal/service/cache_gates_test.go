package service

import (
	"context"
	"database/sql"
	"database/sql/driver"
	"errors"
	"fmt"
	"io"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jmoiron/sqlx"

	"ride-hailing-api/internal/config"
	"ride-hailing-api/internal/repository"
)

// ---- scripted database/sql driver for the estimate-path gates -----------

type estimateScriptedDB struct {
	mu          sync.Mutex
	queries     []string
	driverCount int
	now         time.Time
}

func newEstimateScriptedDB(driverCount int, now time.Time) *estimateScriptedDB {
	return &estimateScriptedDB{driverCount: driverCount, now: now}
}

func (d *estimateScriptedDB) setDriverCount(n int) {
	d.mu.Lock()
	d.driverCount = n
	d.mu.Unlock()
}

func (d *estimateScriptedDB) open(t *testing.T) *sqlx.DB {
	t.Helper()
	sqlDB := sql.OpenDB(&estimateConnector{d: d})
	t.Cleanup(func() { _ = sqlDB.Close() })
	return sqlx.NewDb(sqlDB, "postgres")
}

func (d *estimateScriptedDB) queryCount() int {
	d.mu.Lock()
	defer d.mu.Unlock()
	return len(d.queries)
}

func (d *estimateScriptedDB) queriesSince(n int) []string {
	d.mu.Lock()
	defer d.mu.Unlock()
	if n > len(d.queries) {
		n = len(d.queries)
	}
	return append([]string(nil), d.queries[n:]...)
}

type estimateConnector struct{ d *estimateScriptedDB }

func (c *estimateConnector) Connect(context.Context) (driver.Conn, error) {
	return &estimateConn{d: c.d}, nil
}
func (c *estimateConnector) Driver() driver.Driver { return estimateDriver{} }

type estimateDriver struct{}

func (estimateDriver) Open(string) (driver.Conn, error) {
	return nil, errors.New("estimate scripted driver: dsn open unsupported")
}

type estimateConn struct{ d *estimateScriptedDB }

func (c *estimateConn) Prepare(string) (driver.Stmt, error) {
	return nil, errors.New("estimate scripted driver: prepare unsupported")
}
func (c *estimateConn) Close() error { return nil }
func (c *estimateConn) Begin() (driver.Tx, error) {
	return nil, errors.New("estimate scripted driver: tx unsupported")
}

func (c *estimateConn) QueryContext(_ context.Context, query string, args []driver.NamedValue) (driver.Rows, error) {
	c.d.mu.Lock()
	c.d.queries = append(c.d.queries, query)
	now := c.d.now
	drivers := c.d.driverCount
	c.d.mu.Unlock()

	columns, rows, err := answerEstimateQuery(query, args, now, drivers)
	if err != nil {
		return nil, err
	}
	return &estimateRows{columns: columns, rows: rows}, nil
}

func (c *estimateConn) ExecContext(ctx context.Context, query string, args []driver.NamedValue) (driver.Result, error) {
	_, err := c.QueryContext(ctx, query, args)
	return nil, err
}

type estimateRows struct {
	columns []string
	rows    [][]driver.Value
	next    int
}

func (r *estimateRows) Columns() []string { return r.columns }
func (r *estimateRows) Close() error      { return nil }
func (r *estimateRows) Next(dest []driver.Value) error {
	if r.next >= len(r.rows) {
		return io.EOF
	}
	row := r.rows[r.next]
	r.next++
	for i := range dest {
		if i < len(row) {
			dest[i] = row[i]
		} else {
			dest[i] = nil
		}
	}
	return nil
}

func answerEstimateQuery(query string, args []driver.NamedValue, now time.Time, drivers int) ([]string, [][]driver.Value, error) {
	switch {
	case strings.Contains(query, "SELECT COUNT(*)") && strings.Contains(query, "driver_positions"):
		return []string{"count"}, [][]driver.Value{{int64(drivers)}}, nil
	case strings.Contains(query, "FROM routing_regions") && strings.Contains(query, "default_region = TRUE"):
		return []string{"region_id"}, [][]driver.Value{{"cr-sj"}}, nil
	case strings.Contains(query, "FROM routing_regions"):
		return []string{
				"region_id", "level", "parent_region", "default_region",
				"bbox_lon_min", "bbox_lat_min", "bbox_lon_max", "bbox_lat_max", "datasource",
			}, [][]driver.Value{{
				"cr-sj", "city", "", true,
				-84.50, 9.00, -83.50, 10.20, "",
			}}, nil
	case strings.Contains(query, "ST_Distance(") && strings.Contains(query, "road_network_vertices_pgr"):
		// Pick a vertex that matches the pin's side so the two pins route
		// between vertex 1 and vertex 2. Snap distance is well inside 50 km.
		lat, _ := args[0].Value.(float64)
		lng, _ := args[1].Value.(float64)
		id := int64(1)
		if lat > 9.935 {
			id = 2
		}
		return []string{"id", "lat", "lng", "distance_m"},
			[][]driver.Value{{id, lat, lng, float64(10)}}, nil
	case strings.Contains(query, "road_network_vertices_pgr") && strings.Contains(query, "road_network_edges_pgr"):
		// Graph geometry loader: two directed edges between the two vertices
		// (1 at 9.93,-84.08 and 2 at 9.9433,-84.0733), each carrying its
		// stored source->target LineString on the canonical
		// (region_id,id,source,target) join.
		return []string{
				"id", "source", "target", "cost",
				"geometry_id", "geom_geojson", "geom_type", "geom_srid", "geom_npoints",
				"src_lat", "src_lng", "tgt_lat", "tgt_lng",
			}, [][]driver.Value{
				{
					int64(1), int64(1), int64(2), float64(2000),
					int64(1), `{"type":"LineString","coordinates":[[-84.08,9.93],[-84.0733,9.9433]]}`,
					"LINESTRING", int64(4326), int64(2),
					9.93, -84.08, 9.9433, -84.0733,
				},
				{
					int64(2), int64(2), int64(1), float64(2000),
					int64(2), `{"type":"LineString","coordinates":[[-84.0733,9.9433],[-84.08,9.93]]}`,
					"LINESTRING", int64(4326), int64(2),
					9.9433, -84.0733, 9.93, -84.08,
				},
			}, nil
	case strings.Contains(query, "road_network_vertices_pgr"):
		return []string{"id", "lat", "lng", "elevation_m"}, [][]driver.Value{
			{int64(1), 9.93, -84.08, nil},
			{int64(2), 9.9433, -84.0733, nil},
		}, nil
	case strings.Contains(query, "road_network_edges_pgr"):
		return []string{"source", "target", "cost"}, [][]driver.Value{
			{int64(1), int64(2), float64(2000)},
			{int64(2), int64(1), float64(2000)},
		}, nil
	case strings.Contains(query, "FROM fare_regions"):
		return []string{"region_id", "currency", "timezone", "created_at", "updated_at"},
			[][]driver.Value{{"cr-sj", "USD", "America/Costa_Rica", now, now}}, nil
	case strings.Contains(query, "FROM fare_rates") && strings.Contains(query, "WHERE id = $1"):
		return fareRateScriptColumns(), fareRateScriptRows("rate-id", "sedan", 500, now), nil
	case strings.Contains(query, "FROM fare_rates"):
		vehicle := "sedan"
		if len(args) > 1 {
			if s, ok := args[1].Value.(string); ok {
				vehicle = s
			}
		}
		base := 500
		switch vehicle {
		case "suv":
			base = 800
		case "luxury":
			base = 1200
		}
		return fareRateScriptColumns(), fareRateScriptRows("rate-"+vehicle, vehicle, base, now), nil
	case strings.Contains(query, "FROM fare_demand_windows"):
		return []string{"id", "region_id", "name", "day_mask", "start_minute", "end_minute", "multiplier", "created_at"}, nil, nil
	case strings.Contains(query, "FROM fare_tax_fee_rules"):
		return []string{
			"id", "region_id", "code", "name", "kind", "jurisdiction", "currency",
			"rate_type", "rate_bps", "fixed_minor", "max_amount_minor", "taxable_base",
			"inclusive", "rounding_mode", "effective_from", "effective_to", "created_at",
		}, nil, nil
	default:
		return nil, nil, fmt.Errorf("estimate scripted driver: unexpected query: %s", query)
	}
}

func fareRateScriptColumns() []string {
	return []string{
		"id", "region_id", "vehicle_type", "currency",
		"base_fare_cents", "per_km_cents", "per_min_cents",
		"grade_uplift_factor", "grade_uplift_cap",
		"effective_from", "effective_to", "created_at",
	}
}

func fareRateScriptRows(id, vehicle string, base int, now time.Time) [][]driver.Value {
	return [][]driver.Value{{
		id, "cr-sj", vehicle, "USD", int64(base), int64(150), int64(50),
		float64(0), float64(0), now.Add(-time.Hour), nil, now,
	}}
}

func newEstimateStack(t *testing.T, db *estimateScriptedDB) (*FareService, time.Time) {
	t.Helper()
	now := db.now
	sqlDB := db.open(t)
	navRepo := repository.NewNavigationRepo(sqlDB, 50000)
	fareRepo := repository.NewFareRepo(sqlDB)
	geoRepo := repository.NewGeoRepo(sqlDB)
	navSvc := NewNavigationService(navRepo)
	fareSvc := NewFareService(geoRepo, navSvc, fareRepo, &config.Config{
		FareCurrency:      config.DefaultFareCurrency,
		FareMaxMultiplier: config.DefaultFareMaxMultiplier,
	})
	fareSvc.now = func() time.Time { return now }
	return fareSvc, now
}

var estimateVehicleClasses = []string{"sedan", "suv", "luxury"}

// G3: on the estimate path the immutable read sets are queried on the cold
// pass and never again; with single-source snapping (Snap uses the cached
// in-memory graph) the warm pass contains ONLY the live nearby-driver counts.
func TestEstimatePathReadAmplificationCollapsesWarm(t *testing.T) {
	now := time.Date(2026, 12, 28, 12, 0, 0, 0, time.UTC)
	db := newEstimateScriptedDB(10, now)
	fareSvc, _ := newEstimateStack(t, db)

	runThreeClasses := func() {
		t.Helper()
		for _, vehicle := range estimateVehicleClasses {
			est, err := fareSvc.CalculateEstimate(sjPin[0], sjPin[1], sjDropPin[0], sjDropPin[1], vehicle)
			if err != nil {
				t.Fatalf("CalculateEstimate(%s): %v", vehicle, err)
			}
			if est.Total <= 0 || est.RateID == "" {
				t.Fatalf("CalculateEstimate(%s) = %+v, want a priced card", vehicle, est)
			}
		}
	}

	runThreeClasses()
	cold := db.queriesSince(0)
	if len(cold) == 0 {
		t.Fatal("cold estimate pass issued no queries")
	}
	for _, marker := range []string{"FROM routing_regions", "FROM fare_regions", "FROM fare_rates", "FROM fare_demand_windows", "FROM fare_tax_fee_rules"} {
		if !anyQueryContains(cold, marker) {
			t.Errorf("cold pass never read %q; the fixture is not exercising the real path", marker)
		}
	}

	start := db.queryCount()
	runThreeClasses()
	warm := db.queriesSince(start)

	liveSnaps, liveCounts := 0, 0
	for _, query := range warm {
		switch {
		case strings.Contains(query, "SELECT COUNT(*)") && strings.Contains(query, "driver_positions"):
			liveCounts++
		case strings.Contains(query, "ST_Distance(") && strings.Contains(query, "road_network_vertices_pgr"):
			liveSnaps++
		default:
			t.Errorf("warm estimate pass issued a non-live query: %s", query)
		}
	}
	// 3 vehicle classes x 1 live nearby-driver count; snaps now use the cached
	// graph and every cached table contributes zero queries on the warm pass.
	if liveSnaps != 0 || liveCounts != 3 {
		t.Fatalf("warm live queries: snaps=%d counts=%d, want 0/3", liveSnaps, liveCounts)
	}
	if len(warm) >= len(cold) {
		t.Fatalf("warm queries = %d, cold = %d; the cache did not collapse the read set", len(warm), len(cold))
	}
	for _, marker := range []string{"FROM routing_regions", "FROM fare_regions", "FROM fare_rates", "FROM fare_demand_windows", "FROM fare_tax_fee_rules", "road_network_vertices_pgr", "road_network_edges_pgr"} {
		if anyWarmNonLive(warm, marker) {
			t.Errorf("warm pass still queried cached/static set %q", marker)
		}
	}
}

func anyQueryContains(queries []string, marker string) bool {
	for _, q := range queries {
		if strings.Contains(q, marker) {
			return true
		}
	}
	return false
}

func anyWarmNonLive(queries []string, marker string) bool {
	for _, q := range queries {
		if !strings.Contains(q, marker) {
			continue
		}
		if strings.Contains(q, "ST_Distance(") || strings.Contains(q, "SELECT COUNT(*)") {
			continue
		}
		return true
	}
	return false
}

// G4: live fleet state is still live. CountNearbyDrivers is re-queried on every
// request and the supply/surge multiplier follows a changed driver count
// immediately, even while the immutable fare/routing sets are serving from
// cache.
func TestLiveDriverCountRemainsLiveAndMovesSurgeImmediately(t *testing.T) {
	now := time.Date(2026, 12, 28, 12, 0, 0, 0, time.UTC)
	db := newEstimateScriptedDB(10, now)
	fareSvc, _ := newEstimateStack(t, db)

	first, err := fareSvc.CalculateEstimate(sjPin[0], sjPin[1], sjDropPin[0], sjDropPin[1], "sedan")
	if err != nil {
		t.Fatalf("first estimate: %v", err)
	}
	if first.SupplyMultiplier != 1.0 || first.SurgeMultiplier != 1.0 {
		t.Fatalf("first supply/surge = %v/%v, want 1.0/1.0 with 10 drivers", first.SupplyMultiplier, first.SurgeMultiplier)
	}
	countsFirst := countDriverQueries(db.queriesSince(0))
	if countsFirst != 1 {
		t.Fatalf("first request driver-count queries = %d, want 1", countsFirst)
	}

	db.setDriverCount(0)
	before := countDriverQueries(db.queriesSince(0))
	empty, err := fareSvc.CalculateEstimate(sjPin[0], sjPin[1], sjDropPin[0], sjDropPin[1], "sedan")
	if err != nil {
		t.Fatalf("second estimate: %v", err)
	}
	after := countDriverQueries(db.queriesSince(0))
	if after != before+1 {
		t.Fatalf("driver-count queries after second request = %d, want %d (must re-query every request)", after, before+1)
	}
	if empty.SupplyMultiplier != 2.0 || empty.SurgeMultiplier != 2.0 {
		t.Fatalf("surge after driver count dropped to 0 = supply %v / surge %v, want 2.0/2.0",
			empty.SupplyMultiplier, empty.SurgeMultiplier)
	}
	if empty.Total == first.Total {
		t.Fatalf("total stayed %v after the live driver count changed; surge did not move", empty.Total)
	}

	db.setDriverCount(2)
	low, err := fareSvc.CalculateEstimate(sjPin[0], sjPin[1], sjDropPin[0], sjDropPin[1], "sedan")
	if err != nil {
		t.Fatalf("third estimate: %v", err)
	}
	if low.SupplyMultiplier != 1.5 {
		t.Fatalf("supply with 2 drivers = %v, want 1.5", low.SupplyMultiplier)
	}
}

func countDriverQueries(queries []string) int {
	n := 0
	for _, q := range queries {
		if strings.Contains(q, "SELECT COUNT(*)") && strings.Contains(q, "driver_positions") {
			n++
		}
	}
	return n
}

var _ driver.Rows = (*estimateRows)(nil)
