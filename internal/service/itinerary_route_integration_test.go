//go:build integration

package service

// Live-database regression for the ordered-waypoint route contract
// (api_plans/STATUS.md [routing]). It reuses the shape of the
// repository fixture TestSelfLoopAndDanglingVerticesAreNotSnapTargets (a
// self-loop-only vertex and a dangling-endpoint vertex sitting next to a
// routable vertex), but places the network around the reported San Pedro stop
// coordinate (9.9360, -84.0500): a pickup -> waypoint -> dropoff itinerary
// through that stop must compose one road route whose polyline passes through
// the stop's snapped road-edge projection (never the raw off-road pin, and
// with no raw-pin connector), never ErrNoRoute.
//
// Needs PostGIS (`docker compose up -d`). TEMP tables on a single-connection
// handle keep the real import untouched and the graph tiny.

import (
	"context"
	"errors"
	"testing"

	"github.com/jmoiron/sqlx"
	_ "github.com/lib/pq"

	"ride-hailing-api/internal/config"
	"ride-hailing-api/internal/model"
	"ride-hailing-api/internal/repository"
	"ride-hailing-api/internal/routing"
)

const (
	sanPedroStopLat = 9.9360
	sanPedroStopLng = -84.0500
)

func seedSanPedroItineraryRegion(t *testing.T) *sqlx.DB {
	t.Helper()
	db, err := sqlx.Connect("postgres", config.Load().DatabaseURL())
	if err != nil {
		t.Skipf("no database available (need `docker compose up -d`): %v", err)
	}
	t.Cleanup(func() { _ = db.Close() })
	db.SetMaxOpenConns(1)

	exec := func(q string, args ...any) {
		t.Helper()
		if _, err := db.Exec(q, args...); err != nil {
			t.Fatalf("exec %q: %v", q, err)
		}
	}
	exec("CREATE TEMP TABLE road_network_vertices_pgr (" +
		"region_id TEXT NOT NULL, id BIGINT NOT NULL, the_geom GEOMETRY(Point,4326), " +
		"lat DOUBLE PRECISION NOT NULL, lng DOUBLE PRECISION NOT NULL, " +
		"elevation_m DOUBLE PRECISION, elevation_source TEXT, " +
		"PRIMARY KEY (region_id, id))")
	exec("CREATE INDEX ON road_network_vertices_pgr USING GIST (the_geom)")
	exec("CREATE TEMP TABLE road_network_edges_pgr (" +
		"region_id TEXT NOT NULL, id BIGINT NOT NULL, source BIGINT, target BIGINT, " +
		"cost DOUBLE PRECISION, PRIMARY KEY (region_id, id))")
	exec("CREATE TEMP TABLE road_edges (" +
		"region_id TEXT NOT NULL, id BIGINT NOT NULL, source BIGINT, target BIGINT, " +
		"geom GEOMETRY(LineString,4326), length_m DOUBLE PRECISION, cost DOUBLE PRECISION, " +
		"PRIMARY KEY (region_id, id))")
	exec("CREATE TEMP TABLE routing_regions (" +
		"region_id TEXT PRIMARY KEY, level TEXT NOT NULL, name TEXT NOT NULL, " +
		"parent_region TEXT, bbox_lon_min DOUBLE PRECISION, bbox_lat_min DOUBLE PRECISION, " +
		"bbox_lon_max DOUBLE PRECISION, bbox_lat_max DOUBLE PRECISION, " +
		"default_region BOOLEAN, datasource TEXT)")
	exec("INSERT INTO routing_regions (region_id, level, name, parent_region, " +
		"bbox_lon_min, bbox_lat_min, bbox_lon_max, bbox_lat_max, default_region, datasource) " +
		"VALUES ('cr-sj', 'state', 'San Jose', NULL, -84.20, 9.80, -83.90, 10.10, TRUE, NULL)")

	// Routable chain: pickup -> waypoint near San Pedro stop -> dropoff. The
	// waypoint vertex sits ~2 m from the reported stop pin; the self-loop and
	// dangling artifact vertices are deliberately CLOSER to the pin so a snap
	// that failed to filter them would pick the unroutable artifact and fail.
	const region = "cr-sj"
	vertices := []struct {
		id       int64
		lat, lng float64
	}{
		{1, 9.9333, -84.0833},                                        // pickup (Sabana Park)
		{2, sanPedroStopLat + 0.000020, sanPedroStopLng},             // routable stop vertex
		{3, 9.9450, -84.0350},                                        // dropoff
		{40, sanPedroStopLat + 0.000001, sanPedroStopLng + 0.000001}, // self-loop artifact
		{41, sanPedroStopLat + 0.000002, sanPedroStopLng + 0.000002}, // dangling artifact
	}
	for _, v := range vertices {
		exec("INSERT INTO road_network_vertices_pgr (region_id, id, the_geom, lat, lng) "+
			"VALUES ($1, $2, ST_SetSRID(ST_MakePoint($3, $4), 4326), $4, $3)",
			region, v.id, v.lng, v.lat)
	}
	edges := []struct {
		id             int64
		source, target int64
		cost           float64
	}{
		{1, 1, 2, 3700},
		{2, 2, 3, 2500},
		{900, 40, 40, 19},  // self-loop-only artifact
		{901, 41, 999, 10}, // dangling endpoint artifact
	}
	for _, e := range edges {
		exec("INSERT INTO road_network_edges_pgr (region_id, id, source, target, cost) "+
			"VALUES ($1, $2, $3, $4, $5)", region, e.id, e.source, e.target, e.cost)
	}
	// Stored geometry for every routable edge (the fixtures' road routes are
	// straight chords between their vertices).
	exec(`INSERT INTO road_edges (region_id, id, source, target, geom, length_m, cost)
		SELECT e.region_id, e.id, e.source, e.target,
		       ST_SetSRID(ST_MakeLine(s.the_geom, t.the_geom), 4326), e.cost, e.cost
		FROM road_network_edges_pgr e
		JOIN road_network_vertices_pgr s ON s.region_id = e.region_id AND s.id = e.source
		JOIN road_network_vertices_pgr t ON t.region_id = e.region_id AND t.id = e.target
		WHERE e.region_id = $1 AND e.source <> e.target AND e.cost > 0`, region)
	return db
}

func TestSanPedroStopSelfLoopArtifactItineraryRoute(t *testing.T) {
	db := seedSanPedroItineraryRegion(t)
	svc := NewNavigationService(repository.NewNavigationRepo(db, 50000))

	waypoints := []model.LatLng{
		{Lat: 9.9333, Lng: -84.0833},
		{Lat: sanPedroStopLat, Lng: sanPedroStopLng},
		{Lat: 9.9450, Lng: -84.0350},
	}
	got, err := svc.GetItineraryRouteContext(context.Background(), waypoints)
	if err != nil {
		if errors.Is(err, routing.ErrNoRoute) {
			t.Fatalf("San Pedro stop route must not fail with ErrNoRoute: %v", err)
		}
		t.Fatalf("San Pedro stop route failed: %v", err)
	}
	if got.IsEstimate {
		t.Fatal("a covered San Pedro stop route must not degrade to an estimate")
	}
	// Each leg truncates its partial-edge meters to int: 3699 (pickup -> snapped
	// stop on edge 1) + 2500 (snapped stop -> dropoff) = 6199, not the raw
	// 6200 m vertex-to-vertex sum.
	if got.DistanceMeters != 6199 {
		t.Errorf("distance = %d m, want the summed snapped leg distance 6199 m (3699 + 2500)", got.DistanceMeters)
	}
	if len(got.SnappedWaypoints) != 3 {
		t.Fatalf("snapped_waypoints = %+v, want pickup+stop+dropoff records", got.SnappedWaypoints)
	}
	for i, wp := range waypoints {
		sw := got.SnappedWaypoints[i]
		if sw.RawLat != wp.Lat || sw.RawLng != wp.Lng {
			t.Errorf("snapped waypoint[%d] raw = (%v,%v), want (%v,%v)", i, sw.RawLat, sw.RawLng, wp.Lat, wp.Lng)
		}
		if sw.SnappedLat == nil || sw.SnappedLng == nil {
			t.Fatalf("snapped waypoint[%d] missing snapped coords: %+v", i, sw)
		}
	}
	snappedStop := model.LatLng{
		Lat: *got.SnappedWaypoints[1].SnappedLat,
		Lng: *got.SnappedWaypoints[1].SnappedLng,
	}
	if snappedStop == (model.LatLng{Lat: sanPedroStopLat, Lng: sanPedroStopLng}) {
		t.Fatalf("fixture: stop pin %+v must snap off the raw pin onto the road edge", snappedStop)
	}
	if len(got.Polyline) < 2 {
		t.Fatalf("polyline = %+v, want a routed line", got.Polyline)
	}
	// The polyline must contain the snapped stop projection (not the raw
	// off-road pin), between pickup and dropoff in visit order.
	stopIdx := -1
	for i, p := range got.Polyline {
		if p == (model.LatLng{Lat: sanPedroStopLat, Lng: sanPedroStopLng}) {
			t.Fatalf("polyline %+v must not contain the raw stop pin (%v,%v); it must stay snapped on the road edge",
				got.Polyline, sanPedroStopLat, sanPedroStopLng)
		}
		if stopIdx < 0 && p == snappedStop {
			stopIdx = i
		}
	}
	if stopIdx <= 0 || stopIdx >= len(got.Polyline)-1 {
		t.Fatalf("polyline %+v must contain the snapped stop projection %+v between the endpoints",
			got.Polyline, snappedStop)
	}
	first, last := got.Polyline[0], got.Polyline[len(got.Polyline)-1]
	wantFirst := model.LatLng{
		Lat: *got.SnappedWaypoints[0].SnappedLat,
		Lng: *got.SnappedWaypoints[0].SnappedLng,
	}
	wantLast := model.LatLng{
		Lat: *got.SnappedWaypoints[2].SnappedLat,
		Lng: *got.SnappedWaypoints[2].SnappedLng,
	}
	if first != wantFirst || last != wantLast {
		t.Errorf("polyline endpoints = %+v..%+v, want snapped pickup %+v and dropoff %+v",
			first, last, wantFirst, wantLast)
	}
}
