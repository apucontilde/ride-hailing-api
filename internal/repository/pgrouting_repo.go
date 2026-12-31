package repository

import (
	"database/sql"
	"errors"
	"fmt"
	"time"

	"github.com/jmoiron/sqlx"

	"ride-hailing-api/internal/model"
	"ride-hailing-api/internal/routing"
)

// regionEdgesSQLFmt is the edges_sql scoped to ONE region (api_plans/05).
// pgr_dijkstra takes its edges as a STATEMENT TEXT, not a bound table, so the
// region id has to be interpolated — which is why RouteInRegion validates it
// against ValidRegionID first. Every other value stays a bound parameter.
const regionEdgesSQLFmt = "SELECT id, source, target, cost FROM road_network_edges_pgr WHERE region_id = '%s'"

// regionRouteSQL is routeSQL with a region-scoped vertex join. Vertex ids
// collide ACROSS regions (both are per-extract sequential ids), so the join MUST
// carry the region filter: without it a path in cr-lc could pick up cr-sj's
// coordinates for the same node id.
const regionRouteSQL = `
SELECT p.node AS node_id, p.cost AS cost, p.agg_cost AS agg_cost,
       v.lat AS lat, v.lng AS lng
FROM pgr_dijkstra($1, $2::bigint, $3::bigint, false) AS p
JOIN road_network_vertices_pgr AS v ON v.id = p.node AND v.region_id = $4
ORDER BY p.seq`

type snapRow struct {
	ID        int64   `db:"id"`
	Lat       float64 `db:"lat"`
	Lng       float64 `db:"lng"`
	DistanceM float64 `db:"distance_m"`
}

// PGRoutingRepo implements NavigationRepository over the real pgRouting
// pgr_dijkstra function. It issues fresh queries per call — no in-process
// graph and no cache — scoped to the region the resolver picked and run against
// THAT region's datasource pool (api_plans/04/05/06).
//
// This engine is OPT-IN globally via the shared `pgrouting` feature flag, not
// provisional. `native` is the intentional permanent production default (the
// benchmark evidence is recorded in api_plans/STATUS.md under [routing]
// decisions): the in-process A* engine answers the shared benchmark workset's
// one-hop case in ~1.4 us against pgr_dijkstra's ~224 ms, and matches it on the
// long path while also supporting the elevation cost model (pgr_dijkstra reads
// road_network_edges_pgr.cost, which stays pure meters). What this repo is
// still FOR: operator opt-in with FEATURE_PGROUTING_ENABLED=true, engine-parity
// and validation work, and being the opt-in target the composite repo selects
// for the legacy vertex-based parity seam when the extension exists.
//
// Edge-snapped route contract (resolved owner decision 2026-12-30): pgRouting
// is NOT an edge-snap authority. When pgRouting is selected, Composite
// NavigationRepo.RouteInRegionEdges logs a one-time native-fallback warning and
// serves the route from the native A* partial-edge engine; pgr_with_points
// parity is deferred to a future plan. This repo's vertex Snap/RouteInRegion
// methods remain only as the legacy parity seam and are never called by the
// route service for served routes.
type PGRoutingRepo struct {
	db          *sqlx.DB
	pools       *DatasourcePools
	snapRadiusM float64

	// regionCache holds the operator-owned routing_regions registry snapshot
	// (api_plans/api_plans/STATUS.md [cache]).
	regionCache *snapshotCache[[]model.RegionRef]
}

var _ NavigationRepository = (*PGRoutingRepo)(nil)

// NewPGRoutingRepo builds the pgRouting-backed repo against the LOCAL pool only.
// snapRadiusM must be positive in a validated boot config; a non-positive value
// fails closed (WithinSnapRadius never covers a pin).
func NewPGRoutingRepo(db *sqlx.DB, snapRadiusM float64) *PGRoutingRepo {
	return &PGRoutingRepo{db: db, snapRadiusM: snapRadiusM, regionCache: newRegionRegistryCache()}
}

// NewPGRoutingRepoWithDatasources is NewPGRoutingRepo for the multi-city shape:
// pools resolves each region's datasource to its own pool.
func NewPGRoutingRepoWithDatasources(db *sqlx.DB, pools *DatasourcePools, snapRadiusM float64) *PGRoutingRepo {
	return &PGRoutingRepo{db: db, pools: pools, snapRadiusM: snapRadiusM, regionCache: newRegionRegistryCache()}
}

// RegisteredRegions satisfies the region-scoped NavigationRepository contract
// (structurally — repository never imports service). Like the native repo it
// serves the operator-owned registry from a bounded immutable snapshot; load
// failures are never cached.
func (r *PGRoutingRepo) RegisteredRegions() ([]model.RegionRef, error) {
	return r.regionCache.get(
		"routing_regions",
		func(time.Time) ([]model.RegionRef, time.Time, time.Time, error) {
			regions, err := loadRegisteredRegions(r.db)
			if err != nil {
				return nil, time.Time{}, time.Time{}, err
			}
			return regions, time.Time{}, time.Time{}, nil
		},
		cloneRegionRefs,
		alwaysUsable[[]model.RegionRef],
	)
}

// Snap finds the nearest road vertex to a pin inside one region, in the pool
// that region's datasource names. An unresolvable datasource reads as "not
// covered" so the resolver falls through to the next candidate.
func (r *PGRoutingRepo) Snap(lat, lng float64, datasource, regionID string) (model.SnapResult, bool) {
	snap, ok, err := r.SnapWithError(lat, lng, datasource, regionID)
	if err != nil {
		return model.SnapResult{}, false
	}
	return snap, ok
}

// SnapWithError is the legacy vertex-snap compatibility seam for direct
// pgRouting-repo callers. CompositeNavigationRepo.Snap/SnapEdgeWithError
// delegate to the native edge-snap authority instead; the route service never
// uses this vertex snap for served routes.
func (r *PGRoutingRepo) SnapWithError(lat, lng float64, datasource, regionID string) (model.SnapResult, bool, error) {
	return snapInRegion(poolFor(r.db, r.pools, datasource), lat, lng, regionID, r.snapRadiusM)
}

// RouteInRegion runs pgr_dijkstra over ONE region's edges, in that region's own
// pool. It is the only routing entry point on this engine.
func (r *PGRoutingRepo) RouteInRegion(regionID, datasource string, fromLat, fromLng, toLat, toLng float64) ([]RouteResult, error) {
	if !ValidRegionID(regionID) {
		return nil, fmt.Errorf("invalid region id %q", regionID)
	}
	db := poolFor(r.db, r.pools, datasource)
	if db == nil {
		return nil, noPoolErr(datasource)
	}

	start, ok, serr := snapInRegion(db, fromLat, fromLng, regionID, r.snapRadiusM)
	if serr != nil {
		return nil, datasourceErr(datasource, serr)
	}
	if !ok {
		return nil, fmt.Errorf("%w: pickup is not within %.0f m of a road in region %q",
			ErrPinUncovered, r.snapRadiusM, regionID)
	}
	goal, ok, serr := snapInRegion(db, toLat, toLng, regionID, r.snapRadiusM)
	if serr != nil {
		return nil, datasourceErr(datasource, serr)
	}
	if !ok {
		return nil, fmt.Errorf("%w: dropoff is not within %.0f m of a road in region %q",
			ErrPinUncovered, r.snapRadiusM, regionID)
	}
	return routeVerticesInRegion(db, regionID, datasource, start.VertexID, goal.VertexID, start.Lat, start.Lng)
}

// RouteInRegionVertices satisfies VertexNavigationRepository: both vertex IDs
// were resolved through Snap, so pgRouting runs on those exact IDs without a
// second coverage snap. The vertices are re-read from the region's table to
// return coordinates and prove both IDs belong to that region.
func (r *PGRoutingRepo) RouteInRegionVertices(regionID, datasource string, fromVertexID, toVertexID int64) ([]RouteResult, error) {
	if !ValidRegionID(regionID) {
		return nil, fmt.Errorf("invalid region id %q", regionID)
	}
	db := poolFor(r.db, r.pools, datasource)
	if db == nil {
		return nil, noPoolErr(datasource)
	}
	fromLat, fromLng, err := lookupRegionVertex(db, regionID, fromVertexID)
	if err != nil {
		return nil, err
	}
	if fromVertexID == toVertexID {
		return []RouteResult{{
			NodeID:  int(fromVertexID),
			NodeSeq: 0,
			Lat:     fromLat,
			Lng:     fromLng,
		}}, nil
	}
	if _, _, err := lookupRegionVertex(db, regionID, toVertexID); err != nil {
		return nil, err
	}
	return routeVerticesInRegion(db, regionID, datasource, fromVertexID, toVertexID, fromLat, fromLng)
}

func lookupRegionVertex(db *sqlx.DB, regionID string, vertexID int64) (float64, float64, error) {
	var row struct {
		Lat float64 `db:"lat"`
		Lng float64 `db:"lng"`
	}
	if err := db.Get(&row, `
		SELECT lat, lng
		FROM road_network_vertices_pgr
		WHERE region_id = $1 AND id = $2`, regionID, vertexID); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return 0, 0, fmt.Errorf("%w: vertex %d is not in region %q", ErrPinUncovered, vertexID, regionID)
		}
		return 0, 0, err
	}
	return row.Lat, row.Lng, nil
}

func routeVerticesInRegion(db *sqlx.DB, regionID, datasource string, fromVertexID, toVertexID int64, fromLat, fromLng float64) ([]RouteResult, error) {
	if fromVertexID == toVertexID {
		return []RouteResult{{
			NodeID:  int(fromVertexID),
			NodeSeq: 0,
			Lat:     fromLat,
			Lng:     fromLng,
		}}, nil
	}
	var rows []RouteResult
	edgesSQLRegion := fmt.Sprintf(regionEdgesSQLFmt, regionID)
	if err := db.Select(&rows, regionRouteSQL, edgesSQLRegion, fromVertexID, toVertexID, regionID); err != nil {
		return nil, datasourceErr(datasource, err)
	}
	if len(rows) == 0 {
		return nil, routing.ErrNoRoute
	}
	for i := range rows {
		rows[i].NodeSeq = i
	}
	return rows, nil
}
