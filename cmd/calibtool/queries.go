package main

// All SQL executed by calibtool lives here. Every statement is a SELECT and
// every one runs inside a READ ONLY transaction; no INSERT/UPDATE/DELETE/DDL
// exists anywhere in the tool.
const (
	countTrackPointsSQL = `SELECT count(*) FROM ride_track_points`

	listRegionsSQL = `
SELECT region_id, bbox_lon_min, bbox_lat_min, bbox_lon_max, bbox_lat_max,
       default_region, COALESCE(datasource, '') AS datasource
FROM routing_regions
ORDER BY region_id`

	listDatasourcesSQL = `
SELECT datasource_id, host, port, dbname, db_user
FROM routing_datasources
ORDER BY datasource_id`

	listRidesSQL = `
SELECT id, actual_duration_s, actual_distance_m, COALESCE(fare_region_id, ''),
       pickup_lat, pickup_lng
FROM rides
WHERE status = 'completed'
  AND ($1::timestamptz IS NULL OR completed_at >= $1)
  AND ($2::timestamptz IS NULL OR completed_at < $2)
ORDER BY id`

	listTrackPointsSQL = `
SELECT t.ride_id, t.id, t.lat, t.lng, t.recorded_at
FROM ride_track_points t
JOIN rides r ON r.id = t.ride_id
WHERE r.status = 'completed'
  AND ($1::timestamptz IS NULL OR r.completed_at >= $1)
  AND ($2::timestamptz IS NULL OR r.completed_at < $2)
ORDER BY t.ride_id, t.recorded_at, t.id`

	loadRegionNodesSQL = `
SELECT id, ST_Y(the_geom) AS lat, ST_X(the_geom) AS lng, elevation_m
FROM road_network_vertices_pgr
WHERE region_id = $1
ORDER BY id`

	loadRegionEdgesSQL = `
SELECT id, source, target, cost
FROM road_network_edges_pgr
WHERE region_id = $1
ORDER BY id`

	loadRegionElevationTagsSQL = `
SELECT DISTINCT elevation_source
FROM road_network_vertices_pgr
WHERE region_id = $1 AND elevation_source IS NOT NULL
ORDER BY 1`
)

var allReadOnlyQueries = []string{
	countTrackPointsSQL,
	listRegionsSQL,
	listDatasourcesSQL,
	listRidesSQL,
	listTrackPointsSQL,
	loadRegionNodesSQL,
	loadRegionEdgesSQL,
	loadRegionElevationTagsSQL,
}
