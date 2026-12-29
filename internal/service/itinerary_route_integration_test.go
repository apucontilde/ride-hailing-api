//go:build integration

package service

// Live-database regression for the ordered-waypoint route contract
// (api_plans/[routing]_waypoint_route_contract.md). It reuses the shape of the
// repository fixture TestSelfLoopAndDanglingVerticesAreNotSnapTargets (a
// self-loop-only vertex and a dangling-endpoint vertex sitting next to a
// routable vertex), but places the network around the reported San Pedro stop
// coordinate (9.9360, -84.0500): a pickup -> waypoint -> dropoff itinerary
// through that stop must compose one road route whose polyline passes through
// the exact stop coordinate, never ErrNoRoute.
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
	if got.DistanceMeters != 6200 {
		t.Errorf("distance = %d m, want the summed 6200 m road route", got.DistanceMeters)
	}
	if len(got.Polyline) < 2 {
		t.Fatalf("polyline = %+v, want a routed line", got.Polyline)
	}
	// The polyline must pass through the exact stop coordinate, between pickup
	// and dropoff in visit order (endpoint pinning per leg).
	stopIdx := -1
	for i, p := range got.Polyline {
		if p.Lat == sanPedroStopLat && p.Lng == sanPedroStopLng {
			stopIdx = i
			break
		}
	}
	if stopIdx <= 0 || stopIdx >= len(got.Polyline)-1 {
		t.Fatalf("polyline %+v must contain the exact San Pedro stop (%v,%v) between the endpoints",
			got.Polyline, sanPedroStopLat, sanPedroStopLng)
	}
	first, last := got.Polyline[0], got.Polyline[len(got.Polyline)-1]
	if first != waypoints[0] || last != waypoints[2] {
		t.Errorf("polyline endpoints = %+v..%+v, want pinned pickup %+v and dropoff %+v",
			first, last, waypoints[0], waypoints[2])
	}
}
