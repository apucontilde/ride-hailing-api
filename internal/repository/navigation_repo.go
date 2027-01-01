package repository

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"math"
	"strings"
	"sync"
	"time"

	"github.com/jmoiron/sqlx"

	"ride-hailing-api/internal/config"
	"ride-hailing-api/internal/model"
	"ride-hailing-api/internal/routing"
)

type RouteResult struct {
	NodeID  int     `db:"node_id"`
	NodeSeq int     `db:"node_seq"`
	Cost    float64 `db:"cost"`
	AggCost float64 `db:"agg_cost"`
	Lat     float64 `db:"lat"`
	Lng     float64 `db:"lng"`
	// AscentM/DescentM/ElevationAware are additive route totals (api_plans
	// [elevation] stage 01). Like AggCost they are only meaningful on the LAST
	// row: the native engine sets them from routing.Path.AscentM/DescentM and
	// from whether the graph was built elevation-aware. pgRouting leaves them
	// zero because the flag is inert there. AscentM/DescentM are RAW metres,
	// never the weighted quantity the search minimized.
	AscentM        float64
	DescentM       float64
	ElevationAware bool
	// DurationS is the additive grade-aware travel time in seconds
	// (api_plans/01_[elevation]_duration_model.md). Like AggCost and the
	// elevation totals it is only meaningful on the LAST row. The native engine
	// sets it from routing.Path.DurationS (flat meters/11 when elevation is
	// off); pgRouting leaves it 0, and the service falls back to
	// distance/avgSpeedMps when a repo (including legacy doubles) supplies 0.
	DurationS float64
}

// NavigationRepository is the region-scoped routing contract. Every route
// resolves coverage and routes inside one registered region; there is no
// unscoped/pre-region entry point (the legacy GetShortestPath path was retired).
type NavigationRepository interface {
	RegisteredRegions() ([]model.RegionRef, error)
	Snap(lat, lng float64, datasource, regionID string) (model.SnapResult, bool)
	RouteInRegion(regionID, datasource string, fromLat, fromLng, toLat, toLng float64) ([]RouteResult, error)
}

// VertexNavigationRepository is the legacy single-source vertex-snap routing
// path retained for repository-level parity tests. The route service no longer
// calls it: every served route uses EdgeSnapRepository + EdgeSnapRouteRepository.
type VertexNavigationRepository interface {
	RouteInRegionVertices(regionID, datasource string, fromVertexID, toVertexID int64) ([]RouteResult, error)
}

// EdgeSnapRepository is the REQUIRED edge-snap capability: it resolves a pin to
// the nearest road-edge projection (perpendicular projection onto the stored
// road geometry polyline from road_edges.geom), with the snap DB error exposed
// instead of flattening it into "not covered". A navigation repository without
// this capability fails closed (500) in the route service; there is no
// vertex/raw fallback.
type EdgeSnapRepository interface {
	SnapEdgeWithError(lat, lng float64, datasource, regionID string) (model.SnapResult, bool, error)
}

// EdgeSnapRouteRepository is the REQUIRED partial-edge routing capability:
// both endpoints are already-resolved edge snap projections in the same
// region, and the engine routes between those exact projections (virtual
// start/goal on the snapped edges, same-edge direct admitted). Missing
// implementation fails closed (500); there is no vertex/raw fallback.
type EdgeSnapRouteRepository interface {
	RouteInRegionEdges(regionID, datasource string, from, to routing.EdgeSnapResult) ([]RouteResult, error)
}

// SnapWithErrorRepository is the older optional snap-error seam. Production
// native/composite repos implement both it and EdgeSnapRepository; the service
// requires the edge-snap one.
type SnapWithErrorRepository interface {
	SnapWithError(lat, lng float64, datasource, regionID string) (model.SnapResult, bool, error)
}

var errRoadNetworkMissing = errors.New("road network not imported")

// errRoadGeometryInvalid marks a fail-closed production geometry-load error:
// a routable pgr edge has no usable matching road_edges geometry row. Covered
// routes answer 500 INTERNAL; the loader never degrades to chords or an
// estimate for this internal data fault.
var errRoadGeometryInvalid = errors.New("road network geometry invalid")

// roadGeometryEndpointToleranceDeg matches the importer geometry integrity
// gate: stored LineString endpoints must match their source/target vertices
// (either orientation) within this small degree tolerance.
const roadGeometryEndpointToleranceDeg = 1e-6

// errRightOfWaySchemaMissing specifically classifies a flag-on graph load that
// could not read oneway/road_class (missing column or unreadable schema).
// It is a routing-layer failure (500), never a silently-undirected fallback or
// an estimate, and carries actionable re-import/restart guidance.
var errRightOfWaySchemaMissing = errors.New("right-of-way edge attributes unavailable")

var (
	_ NavigationRepository    = (*NativeNavigationRepo)(nil)
	_ EdgeSnapRepository      = (*NativeNavigationRepo)(nil)
	_ EdgeSnapRouteRepository = (*NativeNavigationRepo)(nil)
	_ SnapWithErrorRepository = (*NativeNavigationRepo)(nil)
)

// ValidRegionID reports whether a region id is safe to interpolate into SQL:
// letters, digits, underscore and dash only. Registry ids are operator-provided
// (the importer's --region flag), never user input, but the pgRouting repo
// formats one into the edges_sql statement handed to pgr_dijkstra (the function
// takes a statement, not a bound table), so the id is validated before it can
// break out of a string literal.
func ValidRegionID(regionID string) bool {
	if regionID == "" {
		return false
	}
	for _, c := range regionID {
		inSet := (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') ||
			(c >= '0' && c <= '9') || c == '_' || c == '-'
		if !inSet {
			return false
		}
	}
	return true
}

type roadNode struct {
	ID  int64   `db:"id"`
	Lat float64 `db:"lat"`
	Lng float64 `db:"lng"`
	// EleM is a POINTER on purpose: NULL (no sample) and 0 (sea level) are
	// different facts and the coverage gate needs to tell them apart. sqlx maps
	// a SQL NULL into a nil *float64 and a real value into an allocated one.
	EleM *float64 `db:"elevation_m"`
}

type roadEdge struct {
	ID     int64   `db:"id"`
	Source int64   `db:"source"`
	Target int64   `db:"target"`
	Cost   float64 `db:"cost"`
	// Geometry fields are populated by the region graph loader's single
	// pgr->road_edges join. Pointers distinguish SQL NULL from value so the
	// loader can fail closed with the offending edge id.
	GeometryID  *int64   `db:"geometry_id"`
	GeomJSON    *string  `db:"geom_geojson"`
	GeomType    *string  `db:"geom_type"`
	GeomSRID    *int64   `db:"geom_srid"`
	GeomNPoints *int64   `db:"geom_npoints"`
	SrcLat      *float64 `db:"src_lat"`
	SrcLng      *float64 `db:"src_lng"`
	TgtLat      *float64 `db:"tgt_lat"`
	TgtLng      *float64 `db:"tgt_lng"`
	// Oneway/RoadClass are only selected by the flag-on right-of-way query.
	Oneway    int16 `db:"oneway"`
	RoadClass int16 `db:"road_class"`
}

type roadTurnRestrictionRow struct {
	ID         int64  `db:"id"`
	FromEdgeID int64  `db:"from_edge_id"`
	ViaNodeID  int64  `db:"via_node_id"`
	ToEdgeID   int64  `db:"to_edge_id"`
	Kind       string `db:"kind"`
	Manoeuvre  string `db:"manoeuvre"`
}

type regionRow struct {
	RegionID   string  `db:"region_id"`
	Level      string  `db:"level"`
	Parent     string  `db:"parent_region"`
	Default    bool    `db:"default_region"`
	LonMin     float64 `db:"bbox_lon_min"`
	LatMin     float64 `db:"bbox_lat_min"`
	LonMax     float64 `db:"bbox_lon_max"`
	LatMax     float64 `db:"bbox_lat_max"`
	Datasource string  `db:"datasource"`
}

// regionsSQL reads the routing-regions registry (plan 04). parent_region and
// datasource are nullable by design, so they are COALESCEd to "" — the local
// database and a root region are both "empty", never NULL.
const regionsSQL = `
SELECT region_id,
       level,
       COALESCE(parent_region, '') AS parent_region,
       default_region,
       bbox_lon_min,
       bbox_lat_min,
       bbox_lon_max,
       bbox_lat_max,
       COALESCE(datasource, '') AS datasource
FROM routing_regions
ORDER BY region_id`

// snapRegionSQL is snapSQL scoped to ONE region (api_plans/05). The region
// filter is a parameter, never interpolated. As in snapSQL the ORDER BY <-> term
// is index-assisted ordering only (degrees on a 4326 column); the real distance
// is the geodesic ::geography one. Param order is lng first inside
// ST_MakePoint(lng, lat), matching the column's lon/lat layout.
const snapRegionSQL = `
SELECT v.id,
       v.lat,
       v.lng,
       ST_Distance(
         v.the_geom::geography,
         ST_SetSRID(ST_MakePoint($2, $1), 4326)::geography
       ) AS distance_m
FROM road_network_vertices_pgr v
WHERE v.region_id = $3
  AND EXISTS (
    SELECT 1
    FROM road_network_edges_pgr e
    JOIN road_network_vertices_pgr other
      ON other.region_id = e.region_id
     AND other.id = CASE WHEN e.source = v.id THEN e.target ELSE e.source END
    WHERE e.region_id = $3
      AND e.source <> e.target
      AND e.cost > 0
      AND (e.source = v.id OR e.target = v.id)
  )
ORDER BY v.the_geom <-> ST_SetSRID(ST_MakePoint($2, $1), 4326)
LIMIT 1`

// loadRegisteredRegions is the shared registry reader for every repo.
func loadRegisteredRegions(db *sqlx.DB) ([]model.RegionRef, error) {
	var rows []regionRow
	if err := db.Select(&rows, regionsSQL); err != nil {
		return nil, wrapDB("load routing regions", err)
	}
	regions := make([]model.RegionRef, 0, len(rows))
	for _, row := range rows {
		regions = append(regions, model.RegionRef{
			RegionID:   row.RegionID,
			Level:      row.Level,
			Parent:     row.Parent,
			Default:    row.Default,
			BBox:       [4]float64{row.LonMin, row.LatMin, row.LonMax, row.LatMax},
			Datasource: row.Datasource,
		})
	}
	return regions, nil
}

// WithinSnapRadius is the single definition of "this pin counts as covered":
// the perpendicular edge-projection distance to the nearest routable road edge
// must be within radiusM. Coverage, region resolution, routing and later
// persistence all use the SAME perpendicular-distance definition (the legacy
// SQL vertex-snap compatibility path measures distance to a vertex, but the
// production native/composite snap is edge-based).
//
// Only a positive finite radiusM can cover a pin. A non-positive or non-finite
// radius fails closed as "not covered" (the config layer rejects such values
// at boot, and there is no always-snap opt-in). This makes the honest
// no-coverage answer reachable: a pin beyond the radius is NOT covered, the
// region resolver skips that region, and the route endpoints answer 200 +
// is_estimate instead of snapping to a road tens of km away
// (config.DefaultRoutingSnapRadiusM = 50 km is the shipped default).
func WithinSnapRadius(distanceM, radiusM float64) bool {
	if !(radiusM > 0) || math.IsInf(radiusM, 0) {
		return false
	}
	return distanceM <= radiusM
}

// snapInRegion is the shared region-scoped snap, run against the pool that
// owns the region (api_plans/06 selects it from the region's datasource).
// ok=false means "not covered": no vertex in that region, the nearest one is
// beyond radiusM (a non-positive radius never covers), or the pool itself
// could not answer.
func snapInRegion(db *sqlx.DB, lat, lng float64, regionID string, radiusM float64) (model.SnapResult, bool, error) {
	if db == nil {
		return model.SnapResult{}, false, nil
	}
	var row snapRow
	if err := db.Get(&row, snapRegionSQL, lat, lng, regionID); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return model.SnapResult{}, false, nil
		}
		log.Printf("[routing] snap query failed for region %q at (%.6f,%.6f): %v", regionID, lat, lng, err)
		return model.SnapResult{}, false, err
	}
	if !WithinSnapRadius(row.DistanceM, radiusM) {
		return model.SnapResult{}, false, nil
	}
	return model.SnapResult{
		VertexID:  row.ID,
		DistanceM: row.DistanceM,
		Lat:       row.Lat,
		Lng:       row.Lng,
	}, true, nil
}

// regionGraphEntry is one cached per-region graph plus the datasource it was
// loaded from. Keeping the datasource lets an operator re-point a region at
// another city database and have the next request rebuild instead of routing on
// the stale graph.
type regionGraphEntry struct {
	graph      *routing.Graph
	datasource string
	// weights is the elevation cost model that graph was BUILT with (the
	// coverage-gate result for that region's vertices). It is stored next to the
	// graph so a request routes with the same weights the graph's Node.EleM
	// values were prepared for.
	weights routing.CostWeights
}

// graphLoad is the in-flight marker for one region's first build. Concurrent
// requests for the SAME region share the single load (a city graph is ~150 MB
// and seconds to build); requests for OTHER regions never wait on it, which is
// the "one city never blocks another" property in-process, not just in the DB.
type graphLoad struct {
	done    chan struct{}
	graph   *routing.Graph
	weights routing.CostWeights
	err     error
}

// NativeNavigationRepo routes through the in-process A* graph
// (internal/routing), the pre-pgRouting engine. It stays first-class: the
// default engine and the permanent fallback when the per-region `pgrouting`
// feature flag is off or the extension is missing on a region's datasource
// (api_plans/STATUS.md [routing]).
//
// Per city it holds ONE lazily built, cached graph (api_plans/06), and per
// datasource its own pool (see DatasourcePools).
type NativeNavigationRepo struct {
	db *sqlx.DB

	// pools resolves a region's datasource to its pool. nil means "local only",
	// which is what a single-city deployment gets.
	pools *DatasourcePools

	// snapRadiusM is ROUTING_SNAP_RADIUS_M and gates the region-scoped SQL snap
	// the region resolver uses (api_plans/05). It is always positive in a
	// validated boot config; a non-positive value fails closed (no coverage).
	snapRadiusM float64

	// maxRegions is ROUTING_MAX_REGIONS_IN_MEMORY: how many per-region graphs to
	// keep. 0 = keep them all (~150-200 MB per city, the default for a handful
	// of cities); a positive N evicts the least-recently-used region beyond N so
	// a pod can hold a deliberate subset.
	maxRegions int

	mu     sync.Mutex
	graphs map[string]*regionGraphEntry
	// graphOrder is the LRU order of graphs: least recently used first. It
	// always mirrors the keys of graphs.
	graphOrder []string
	// loading holds the per-region build in flight (see graphLoad).
	loading map[string]*graphLoad

	// elev is the elevation cost model requested via config (zero value = flat).
	// elevOn is ROUTING_ELEVATION=on. minCover is the coverage fraction required
	// before the weights are honoured; below it (or with no samples) routing
	// degrades to flat, never garbage (STATUS.md invariant). The *resolved*
	// weights (post-coverage-gate) are stored per graph, next to the cache
	// entry, because coverage is a per-region fact discovered at build time.
	elev     routing.CostWeights
	elevOn   bool
	minCover float64

	// rightOfWay is the boot-time FEATURE_ROUTING_RIGHT_OF_WAY_ENABLED value.
	// It selects the flag-on edge query columns (oneway/road_class), directed
	// adjacency and the default road-class profile. Read when a region graph is
	// built, never per request: toggling the env flag requires a restart because
	// graphs are cached in-process. Off keeps stored-geometry loading but leaves
	// direction/class zero (undirected graph, flat weights).
	rightOfWay bool

	// turnRestrictions is FEATURE_ROUTING_TURN_RESTRICTIONS_ENABLED (global,
	// default on). When true loadRegionGraph reads road_turn_restrictions and
	// builds a state-expanded graph; when false the table is never queried and
	// routing is pre-turn-restriction behaviour.
	turnRestrictions bool

	// regionCache holds the operator-owned routing_regions registry snapshot
	// (api_plans/api_plans/STATUS.md [cache]). It is invalidated by
	// max-age or process restart; the PostGIS snap and live fleet state stay
	// uncached.
	regionCache *snapshotCache[[]model.RegionRef]
}

// NewNavigationRepo builds the native repo against the LOCAL pool only.
// snapRadiusM defaults to config.DefaultRoutingSnapRadiusM when omitted; a
// non-positive explicit value is kept as-is and fails closed (no pin covered).
func NewNavigationRepo(db *sqlx.DB, snapRadiusM ...float64) *NativeNavigationRepo {
	r := newNativeRepo(db, nil, 0)
	r.snapRadiusM = config.DefaultRoutingSnapRadiusM
	if len(snapRadiusM) > 0 {
		r.snapRadiusM = snapRadiusM[0]
	}
	return r
}

// NewNavigationRepoWithDatasources builds the native repo for the multi-city
// shape: pools resolves every region's datasource, maxRegions caps the cached
// per-region graphs (0 = unlimited). maxRegions <= 0 is treated as unlimited.
// snapRadiusM is ROUTING_SNAP_RADIUS_M and gates every snap this repo answers —
// the same semantics as NewNavigationRepo, because this is the constructor the
// engine factory (the only production wiring) uses.
func NewNavigationRepoWithDatasources(db *sqlx.DB, pools *DatasourcePools, snapRadiusM float64, maxRegions int) *NativeNavigationRepo {
	r := newNativeRepo(db, pools, maxRegions)
	r.snapRadiusM = snapRadiusM
	return r
}

func newNativeRepo(db *sqlx.DB, pools *DatasourcePools, maxRegions int) *NativeNavigationRepo {
	if maxRegions < 0 {
		maxRegions = 0
	}
	return &NativeNavigationRepo{
		db:          db,
		pools:       pools,
		maxRegions:  maxRegions,
		graphs:      make(map[string]*regionGraphEntry),
		loading:     make(map[string]*graphLoad),
		regionCache: newRegionRegistryCache(),
	}
}

// configureRightOfWay turns the boot-time global
// FEATURE_ROUTING_RIGHT_OF_WAY_ENABLED into the native loader/graph mode. It is
// called by the engine factory (the only production wiring), like
// configureElevation. Enabled makes a missing oneway/road_class column or table
// a fail-closed graph load error (500 with re-import + restart guidance), never
// an undirected fallback; disabled keeps the old SQL and today's behaviour.
func (r *NativeNavigationRepo) configureRightOfWay(enabled bool) *NativeNavigationRepo {
	r.rightOfWay = enabled
	return r
}

// configureElevation sets the elevation cost model for the native engine. It is
// called by the engine factory (pgrouting_repo.go), which already holds
// *config.Config; the repo itself stays config-free. A zero elev / enabled=false
// reproduces the pre-elevation engine exactly (explicit off). An invalid weight
// set is rejected at this boundary so a misconfigured deploy gets flat routing,
// never a wrong router (mirrors RouteWithWeights' own Validate fallback).
func (r *NativeNavigationRepo) configureElevation(elev routing.CostWeights, enabled bool, minCover float64) *NativeNavigationRepo {
	r.elev = elev
	if enabled && elev.Validate() == nil {
		r.elevOn = true
	} else {
		r.elevOn = false
	}
	r.minCover = minCover
	return r
}

// configureTurnRestrictions sets the global right-of-way stage 02 flag. It is
// called by the engine factory with the shared feature resolver. Disabled
// (explicit opt-out; the flag defaults on) reproduces the pre-turn-restriction
// loader/search exactly and never queries road_turn_restrictions.
func (r *NativeNavigationRepo) configureTurnRestrictions(enabled bool) *NativeNavigationRepo {
	r.turnRestrictions = enabled
	return r
}

// resolveElevation decides the elevation cost model for a freshly loaded node
// set from its coverage, and — only when elevation is LIVE — fixes up unknown
// (NULL) vertices by propagating a known neighbour's elevation, so a NULL
// endpoint never reads as sea level beside a real altitude (which would
// fabricate a clamped cliff in the hot loop; Part 3a). It mutates nodes in
// place to carry the final EleM values and returns the weights to route with
// (the zero value = flat routing).
func (r *NativeNavigationRepo) resolveElevation(nodes []routing.Node, edges []routing.Edge, known map[int64]bool) routing.CostWeights {
	total := len(nodes)
	covered := len(known)
	frac := 0.0
	if total > 0 {
		frac = float64(covered) / float64(total)
	}

	if !r.elevOn {
		log.Printf("[elevation] disabled by config (ROUTING_ELEVATION not on); routing flat")
		return routing.CostWeights{}
	}
	if covered == 0 {
		log.Printf("[elevation] disabled: no elevation samples present; routing flat")
		return routing.CostWeights{}
	}
	if frac < r.minCover {
		log.Printf("[elevation] disabled: coverage %.4f < %.4f; routing flat", frac, r.minCover)
		return routing.CostWeights{}
	}

	fillUnknownElevation(nodes, edges, known)

	log.Printf("[elevation] elevation-aware routing on: %d/%d vertices (%.2f%%), ascent=%.2f descent=%.2f maxGrade=%.2f deadband=%.1fm",
		covered, total, 100*frac, r.elev.AscentW, r.elev.DescentW, r.elev.MaxGrade, r.elev.DeadbandM)
	return r.elev
}

// fillUnknownElevation propagates a known neighbour's elevation into every
// vertex with no sample, so an edge touching an unknown endpoint carries a
// near-zero grade instead of the (clamped) full altitude of its known endpoint.
// Vertices with no known neighbour keep EleM = 0. It is a pure, DB-free helper
// so the NULL-endpoint rule is unit-testable.
func fillUnknownElevation(nodes []routing.Node, edges []routing.Edge, known map[int64]bool) {
	ele := make(map[int64]float64, len(nodes))
	for _, n := range nodes {
		ele[n.ID] = n.EleM
	}
	adj := make(map[int64][]int64, len(edges)*2)
	for _, e := range edges {
		adj[e.Source] = append(adj[e.Source], e.Target)
		adj[e.Target] = append(adj[e.Target], e.Source)
	}
	for i := range nodes {
		if known[nodes[i].ID] {
			continue
		}
		var sum float64
		var n int
		for _, nbID := range adj[nodes[i].ID] {
			if known[nbID] {
				sum += ele[nbID]
				n++
			}
		}
		if n > 0 {
			nodes[i].EleM = sum / float64(n)
		}
	}
}

// regionGraph loads ONE region's subgraph once from the region's OWN pool and
// caches it, so a second city on the
// stack neither sees the first city's vertices nor re-pays the load, and an
// import into that city is picked up the next time the region is asked for (the
// cache only ever remembers SUCCESSFUL loads).
//
// Concurrency: the first request for a region builds while the mutex is free, so
// a slow city never blocks another city's routing; a second request for the SAME
// region waits for that one build instead of duplicating it.
//
// Eviction: when ROUTING_MAX_REGIONS_IN_MEMORY is exceeded the least recently
// used region's graph is dropped (0 = never evict). Evicting only a cache entry
// is always safe — in-flight requests keep the pointer they already hold.
func (r *NativeNavigationRepo) regionGraph(regionID, datasource string) (*routing.Graph, routing.CostWeights, error) {
	r.mu.Lock()
	if entry, ok := r.graphs[regionID]; ok && entry.datasource == datasource {
		r.touchRegionLocked(regionID)
		g := entry.graph
		w := entry.weights
		r.mu.Unlock()
		return g, w, nil
	}
	if load, ok := r.loading[regionID]; ok {
		// Someone else is already building this region: wait for their result.
		r.mu.Unlock()
		<-load.done
		return load.graph, load.weights, load.err
	}
	load := &graphLoad{done: make(chan struct{})}
	if r.loading == nil {
		r.loading = make(map[string]*graphLoad)
	}
	r.loading[regionID] = load
	r.mu.Unlock()

	graph, weights, err := r.loadRegionGraph(regionID, datasource)

	r.mu.Lock()
	if err == nil {
		if r.graphs == nil {
			r.graphs = make(map[string]*regionGraphEntry)
		}
		r.graphs[regionID] = &regionGraphEntry{graph: graph, datasource: datasource, weights: weights}
		r.touchRegionLocked(regionID)
		r.evictRegionsLocked()
	}
	load.graph, load.weights, load.err = graph, weights, err
	delete(r.loading, regionID)
	r.mu.Unlock()
	close(load.done) // published last: waiters see the fields written above
	return graph, weights, err
}

// loadRegionGraph builds one region's graph from its own pool. Failures are NOT
// cached, so an import (or a datasource that comes back up) takes effect on the
// next request without a restart.
func (r *NativeNavigationRepo) loadRegionGraph(regionID, datasource string) (*routing.Graph, routing.CostWeights, error) {
	db := poolFor(r.db, r.pools, datasource)
	if db == nil {
		return nil, routing.CostWeights{}, noPoolErr(datasource)
	}

	nodes, known, err := loadRegionNodes(db, regionID)
	if err != nil {
		return nil, routing.CostWeights{}, datasourceErr(datasource, err)
	}
	if len(nodes) == 0 {
		return nil, routing.CostWeights{}, fmt.Errorf("%w for region %q: run scripts/import-road-network.sh --region %s", errRoadNetworkMissing, regionID, regionID)
	}
	edges, err := loadRegionEdges(db, regionID, r.rightOfWay)
	if err != nil {
		if errors.Is(err, errRoadGeometryInvalid) || errors.Is(err, errRightOfWaySchemaMissing) {
			// Geometry integrity and missing right-of-way schema are internal
			// data faults, never a datasource data gap: fail closed (500) even
			// when the region lives on a remote datasource pool.
			return nil, routing.CostWeights{}, err
		}
		return nil, routing.CostWeights{}, datasourceErr(datasource, err)
	}

	beforePrune := len(nodes)
	nodes, known = pruneUnroutableNodes(nodes, known, edges)
	if dropped := beforePrune - len(nodes); dropped > 0 {
		log.Printf("[routing] region %q pruned %d unroutable vertices", regionID, dropped)
	}
	if len(nodes) == 0 {
		return nil, routing.CostWeights{}, fmt.Errorf("%w for region %q (no routable edges): run scripts/import-road-network.sh --region %s", errRoadNetworkMissing, regionID, regionID)
	}

	weights := r.resolveElevation(nodes, edges, known)
	if r.rightOfWay {
		weights = weights.WithClassFactors(routing.DefaultRoadClassFactors)
		log.Printf("[routing] region %q right-of-way on: directed adjacency + road-class preference profile", regionID)
	}

	if !r.turnRestrictions {
		return routing.NewGraph(nodes, edges), weights, nil
	}
	restrictions, err := loadRegionTurnRestrictions(db, regionID, nodes, edges)
	if err != nil {
		// Turn-restriction integrity/loader failures are routing-layer
		// failures: fail closed (500), never an estimate on a remote pool.
		return nil, routing.CostWeights{}, err
	}
	if len(restrictions) == 0 {
		return routing.NewGraph(nodes, edges), weights, nil
	}
	log.Printf("[routing] region %q loaded %d turn restriction(s) (FEATURE_ROUTING_TURN_RESTRICTIONS_ENABLED on)", regionID, len(restrictions))
	return routing.NewGraphWithOptions(nodes, edges, routing.WithTurnRestrictions(restrictions)), weights, nil
}

// pruneUnroutableNodes drops vertices without a usable incident edge using the
// routing package's single RoutableNodeIDs predicate (self-loops, non-positive
// cost and unknown endpoints are excluded) and filters the elevation `known`
// set alongside so coverage math only counts surviving routable vertices.
func pruneUnroutableNodes(
	nodes []routing.Node,
	known map[int64]bool,
	edges []routing.Edge,
) ([]routing.Node, map[int64]bool) {
	routable := routing.RoutableNodeIDs(nodes, edges)
	out := make([]routing.Node, 0, len(routable))
	outKnown := make(map[int64]bool, len(known))
	for _, n := range nodes {
		if !routable[n.ID] {
			continue
		}
		out = append(out, n)
		if known[n.ID] {
			outKnown[n.ID] = true
		}
	}
	return out, outKnown
}

// touchRegionLocked marks regionID as most recently used. Caller holds r.mu.
func (r *NativeNavigationRepo) touchRegionLocked(regionID string) {
	for i, id := range r.graphOrder {
		if id == regionID {
			r.graphOrder = append(r.graphOrder[:i], r.graphOrder[i+1:]...)
			break
		}
	}
	r.graphOrder = append(r.graphOrder, regionID)
}

// evictRegionsLocked drops least-recently-used graphs until the cache fits the
// ROUTING_MAX_REGIONS_IN_MEMORY budget. Caller holds r.mu.
func (r *NativeNavigationRepo) evictRegionsLocked() {
	if r.maxRegions <= 0 {
		return
	}
	for len(r.graphOrder) > r.maxRegions {
		victim := r.graphOrder[0]
		r.graphOrder = r.graphOrder[1:]
		delete(r.graphs, victim)
		log.Printf("[routing] region graph %q evicted (ROUTING_MAX_REGIONS_IN_MEMORY=%d)", victim, r.maxRegions)
	}
}

// CachedRegionIDs returns the region ids whose graph is currently in memory,
// least recently used first. It is introspection: eviction tests and operational
// debugging ("which cities does this pod hold?") read it, the request path does
// not.
func (r *NativeNavigationRepo) CachedRegionIDs() []string {
	r.mu.Lock()
	defer r.mu.Unlock()
	return append([]string(nil), r.graphOrder...)
}

// loadRegionNodes/loadRegionEdges read one region's subgraph from the pool that
// owns it. region_id is a bound parameter, never interpolated.
func loadRegionNodes(db *sqlx.DB, regionID string) ([]routing.Node, map[int64]bool, error) {
	query := `
		SELECT
			id,
			ST_Y(the_geom) AS lat,
			ST_X(the_geom) AS lng,
			elevation_m
		FROM road_network_vertices_pgr
		WHERE region_id = $1
	`
	var rows []roadNode
	if err := db.Select(&rows, query, regionID); err != nil {
		return nil, nil, wrapDB("load road network vertices for region: "+regionID, err)
	}
	nodes, known := toRoutingNodes(rows)
	return nodes, known, nil
}

// toRoutingNodes converts scanned roadNode rows into routing.Node values and
// returns the set of vertex ids whose elevation_m was a real sample (non-NULL).
// A NULL sample maps to EleM 0 — routing.Node.EleM's "unknown" value — while the
// coverage gate uses `known` to tell "no sample" apart from "sea level".
func toRoutingNodes(rows []roadNode) ([]routing.Node, map[int64]bool) {
	nodes := make([]routing.Node, 0, len(rows))
	known := make(map[int64]bool, len(rows))
	for _, row := range rows {
		var ele float64
		if row.EleM != nil {
			ele = *row.EleM
			known[row.ID] = true
		}
		nodes = append(nodes, routing.Node{ID: row.ID, Lat: row.Lat, Lng: row.Lng, EleM: ele})
	}
	return nodes, known
}

// loadRegionEdges loads one region's routable edges together with their stored
// road geometry (road_edges.geom) in ONE query (no per-edge N+1). The join key
// is the canonical (region_id, id, source, target) identity that the importer
// preserves from ways.gid.
//
// Fail-closed contract: any routable pgr edge whose road_edges row is missing,
// NULL/empty, not a LineString in SRID 4326, has fewer than two distinct
// points, or whose endpoints do not match the source/target vertices (either
// orientation) returns an error naming the offending edge id with an
// actionable re-import hint. No chord fallback is ever produced in production.
// Non-routable rows (self-loops, non-positive cost, or a missing endpoint
// vertex) are excluded by the query just as the graph's routable predicate
// excludes them.
//
// The right-of-way flag only gates reading oneway/road_class: flag-off still
// loads stored geometry (fail-closed) but leaves direction/class at their
// zero values (undirected, flat weights); flag-on selects those columns and
// turns a missing oneway/road_class column into errRightOfWaySchemaMissing
// (actionable re-import/restart message), never a silently-undirected graph.
func loadRegionEdges(db *sqlx.DB, regionID string, rightOfWay bool) ([]routing.Edge, error) {
	// Deterministic edge order + stable per-region edge ID so snap tie-breaks
	// and graph adjacency are reproducible. ORDER BY e.id preserves the exact
	// pgr edge key through partial-edge routing.
	rightOfWayColumns := ""
	if rightOfWay {
		rightOfWayColumns = ",\n\t\t       e.oneway, e.road_class"
	}
	query := `
		SELECT e.id, e.source, e.target, e.cost` + rightOfWayColumns + `,
		       r.id AS geometry_id,
		       ST_AsGeoJSON(r.geom) AS geom_geojson,
		       GeometryType(r.geom) AS geom_type,
		       ST_SRID(r.geom) AS geom_srid,
		       ST_NPoints(r.geom) AS geom_npoints,
		       ST_Y(vs.the_geom) AS src_lat,
		       ST_X(vs.the_geom) AS src_lng,
		       ST_Y(vt.the_geom) AS tgt_lat,
		       ST_X(vt.the_geom) AS tgt_lng
		FROM road_network_edges_pgr e
		JOIN road_network_vertices_pgr vs
		  ON vs.region_id = e.region_id AND vs.id = e.source
		JOIN road_network_vertices_pgr vt
		  ON vt.region_id = e.region_id AND vt.id = e.target
		LEFT JOIN road_edges r
		  ON r.region_id = e.region_id AND r.id = e.id
		 AND r.source = e.source AND r.target = e.target
		WHERE e.region_id = $1
		  AND e.source <> e.target
		  AND e.cost > 0
		ORDER BY e.id
	`
	var rows []roadEdge
	if err := db.Select(&rows, query, regionID); err != nil {
		if rightOfWay && isRightOfWaySchemaError(err) {
			return nil, fmt.Errorf("%w for region %q: run scripts/import-road-network.sh --region %s --force and restart the API: %w",
				errRightOfWaySchemaMissing, regionID, regionID, err)
		}
		return nil, wrapDB("load road network edges with geometry for region: "+regionID, err)
	}
	return toRoutingEdges(rows, regionID, rightOfWay)
}

// isRightOfWaySchemaError classifies a query failure as the flag-on missing
// oneway/road_class schema (undefined column on those names) rather than a
// geometry/road_edges fault, so the two fail-closed errors keep their distinct
// actionable guidance.
func isRightOfWaySchemaError(err error) bool {
	if err == nil {
		return false
	}
	msg := err.Error()
	return strings.Contains(msg, "oneway") || strings.Contains(msg, "road_class")
}

// toRoutingEdges validates/maps scanned rows into engine edges. Flag-off never
// copies oneway/road_class (the query does not select them), preserving the
// exact pre-right-of-way edge semantics; flag-on maps both additive fields
// after the geometry validation succeeds.
func toRoutingEdges(rows []roadEdge, regionID string, rightOfWay bool) ([]routing.Edge, error) {
	edges := make([]routing.Edge, 0, len(rows))
	for _, row := range rows {
		edge, err := roadEdgeToRoutingEdge(regionID, row)
		if err != nil {
			return nil, err
		}
		if rightOfWay {
			edge.Oneway = int8(row.Oneway)
			edge.Class = uint8(row.RoadClass)
		}
		edges = append(edges, edge)
	}
	return edges, nil
}

// roadEdgeToRoutingEdge validates one joined pgr+geometry row and converts it
// to a routing.Edge carrying the stored polyline in normalized source->target
// orientation. Every failure wraps errRoadGeometryInvalid and includes the
// region/edge id and re-import hint.
func roadEdgeToRoutingEdge(regionID string, row roadEdge) (routing.Edge, error) {
	hint := fmt.Sprintf(
		"re-import the region with scripts/import-road-network.sh --region %s --force, then re-run scripts/import-elevation.sh --region %s and restart the API (the in-process graph cache is only rebuilt on restart)",
		regionID, regionID,
	)
	fail := func(format string, args ...any) error {
		return fmt.Errorf("%w: region %q road edge id %d (source %d -> target %d): %s; %s",
			errRoadGeometryInvalid, regionID, row.ID, row.Source, row.Target,
			fmt.Sprintf(format, args...), hint)
	}
	if math.IsNaN(row.Cost) || math.IsInf(row.Cost, 0) || row.Cost <= 0 {
		return routing.Edge{}, fail("edge cost %v is not a positive finite meter length", row.Cost)
	}
	if row.GeometryID == nil {
		return routing.Edge{}, fail("no matching road_edges row on (region_id,id,source,target)")
	}
	if row.GeomJSON == nil || strings.TrimSpace(*row.GeomJSON) == "" {
		return routing.Edge{}, fail("road_edges.geom is NULL or empty")
	}
	if row.GeomType == nil || !strings.EqualFold(*row.GeomType, "LINESTRING") {
		typeName := "<null>"
		if row.GeomType != nil {
			typeName = *row.GeomType
		}
		return routing.Edge{}, fail("geometry type is %q, want LineString in SRID 4326", typeName)
	}
	if row.GeomSRID == nil || *row.GeomSRID != 4326 {
		srid := "<null>"
		if row.GeomSRID != nil {
			srid = fmt.Sprint(*row.GeomSRID)
		}
		return routing.Edge{}, fail("geometry SRID is %s, want 4326", srid)
	}
	if row.GeomNPoints == nil || *row.GeomNPoints < 2 {
		return routing.Edge{}, fail("geometry has fewer than 2 points")
	}
	if row.SrcLat == nil || row.SrcLng == nil || row.TgtLat == nil || row.TgtLng == nil {
		return routing.Edge{}, fail("source/target vertex coordinates are missing")
	}

	var line struct {
		Type        string      `json:"type"`
		Coordinates [][]float64 `json:"coordinates"`
	}
	if err := json.Unmarshal([]byte(*row.GeomJSON), &line); err != nil {
		return routing.Edge{}, fail("invalid GeoJSON geometry: %v", err)
	}
	if !strings.EqualFold(line.Type, "LineString") {
		return routing.Edge{}, fail("GeoJSON geometry type is %q, want LineString", line.Type)
	}
	if len(line.Coordinates) < 2 {
		return routing.Edge{}, fail("geometry has %d coordinate(s), want at least 2", len(line.Coordinates))
	}
	pts := make([]routing.Point, 0, len(line.Coordinates))
	for i, pair := range line.Coordinates {
		if len(pair) != 2 {
			return routing.Edge{}, fail("geometry coordinate %d has %d ordinate(s), want [lng,lat]", i, len(pair))
		}
		lng, lat := pair[0], pair[1]
		if math.IsNaN(lat) || math.IsInf(lat, 0) || math.IsNaN(lng) || math.IsInf(lng, 0) ||
			lat < -90 || lat > 90 || lng < -180 || lng > 180 {
			return routing.Edge{}, fail("geometry coordinate %d (%v,%v) is non-finite or out of range", i, lat, lng)
		}
		p := routing.Point{Lat: lat, Lng: lng}
		if len(pts) > 0 && pts[len(pts)-1] == p {
			continue
		}
		pts = append(pts, p)
	}
	if len(pts) < 2 {
		return routing.Edge{}, fail("zero-length geometry (fewer than 2 distinct points)")
	}

	src := routing.Point{Lat: *row.SrcLat, Lng: *row.SrcLng}
	tgt := routing.Point{Lat: *row.TgtLat, Lng: *row.TgtLng}
	near := func(a, b routing.Point) bool {
		return math.Abs(a.Lat-b.Lat) <= roadGeometryEndpointToleranceDeg &&
			math.Abs(a.Lng-b.Lng) <= roadGeometryEndpointToleranceDeg
	}
	first, last := pts[0], pts[len(pts)-1]
	forwardMatch := near(first, src) && near(last, tgt)
	reverseMatch := near(first, tgt) && near(last, src)
	switch {
	case reverseMatch && !forwardMatch:
		for i, j := 0, len(pts)-1; i < j; i, j = i+1, j-1 {
			pts[i], pts[j] = pts[j], pts[i]
		}
	case !forwardMatch:
		return routing.Edge{}, fail(
			"geometry endpoints (%.6f,%.6f)->(%.6f,%.6f) do not match source (%.6f,%.6f) / target (%.6f,%.6f) vertices",
			first.Lat, first.Lng, last.Lat, last.Lng, src.Lat, src.Lng, tgt.Lat, tgt.Lng)
	}
	// Anchor the validated endpoints to the exact graph vertex coordinates so
	// adjacent edges stitch without sub-tolerance gaps.
	pts[0] = src
	pts[len(pts)-1] = tgt

	return routing.Edge{
		ID:       row.ID,
		Source:   row.Source,
		Target:   row.Target,
		Cost:     row.Cost,
		Geometry: pts,
	}, nil
}

// loadRegionTurnRestrictions reads and validates one region's via-node turn
// restrictions (right-of-way stage 02). Validation is fail-closed (plan
// decision 5): a row whose from/to edge is unknown or non-routable, or whose
// via node is unknown or not an endpoint of BOTH edges, aborts graph load with
// the offending row id, region and re-import hint. Silently dropping such a
// row would serve an illegal turn. A missing table/column is also a graph-load
// error (flag on requires migration 054).
func loadRegionTurnRestrictions(db *sqlx.DB, regionID string, nodes []routing.Node, edges []routing.Edge) ([]routing.TurnRestriction, error) {
	query := `
		SELECT id, from_edge_id, via_node_id, to_edge_id, kind,
		       COALESCE(manoeuvre, '') AS manoeuvre
		FROM road_turn_restrictions
		WHERE region_id = $1
		ORDER BY id
	`
	var rows []roadTurnRestrictionRow
	if err := db.Select(&rows, query, regionID); err != nil {
		return nil, fmt.Errorf(
			"load road turn restrictions for region %q: %w (apply migrations and re-import: scripts/import-road-network.sh --region %s --force)",
			regionID, err, regionID)
	}
	return validateTurnRestrictions(regionID, rows, nodes, edges)
}

// validateTurnRestrictions is the pure validation/translation step of the
// loader, kept DB-free so it is unit-testable with fixtures.
func validateTurnRestrictions(
	regionID string,
	rows []roadTurnRestrictionRow,
	nodes []routing.Node,
	edges []routing.Edge,
) ([]routing.TurnRestriction, error) {
	nodeSet := make(map[int64]bool, len(nodes))
	for _, n := range nodes {
		nodeSet[n.ID] = true
	}
	type endpoints struct{ source, target int64 }
	edgeSet := make(map[int64]endpoints, len(edges))
	for _, e := range edges {
		if !routing.IsRoutableEdge(e) {
			continue
		}
		if !nodeSet[e.Source] || !nodeSet[e.Target] {
			continue
		}
		edgeSet[e.ID] = endpoints{source: e.Source, target: e.Target}
	}

	invalid := func(rowID int64, reason string) error {
		return fmt.Errorf(
			"invalid turn restriction row %d for region %q: %s (re-import: scripts/import-road-network.sh --region %s --force)",
			rowID, regionID, reason, regionID)
	}

	out := make([]routing.TurnRestriction, 0, len(rows))
	for _, row := range rows {
		if row.Kind != routing.TurnRestrictionNo && row.Kind != routing.TurnRestrictionOnly {
			return nil, invalid(row.ID, fmt.Sprintf("unknown kind %q (want %q or %q)", row.Kind, routing.TurnRestrictionNo, routing.TurnRestrictionOnly))
		}
		if !nodeSet[row.ViaNodeID] {
			return nil, invalid(row.ID, fmt.Sprintf("via node %d is not a routable vertex in this region", row.ViaNodeID))
		}
		from, ok := edgeSet[row.FromEdgeID]
		if !ok {
			return nil, invalid(row.ID, fmt.Sprintf("from edge %d is missing or not routable in this region", row.FromEdgeID))
		}
		to, ok := edgeSet[row.ToEdgeID]
		if !ok {
			return nil, invalid(row.ID, fmt.Sprintf("to edge %d is missing or not routable in this region", row.ToEdgeID))
		}
		if from.source != row.ViaNodeID && from.target != row.ViaNodeID {
			return nil, invalid(row.ID, fmt.Sprintf("via node %d is not an endpoint of from edge %d (%d->%d)", row.ViaNodeID, row.FromEdgeID, from.source, from.target))
		}
		if to.source != row.ViaNodeID && to.target != row.ViaNodeID {
			return nil, invalid(row.ID, fmt.Sprintf("via node %d is not an endpoint of to edge %d (%d->%d)", row.ViaNodeID, row.ToEdgeID, to.source, to.target))
		}
		out = append(out, routing.TurnRestriction{
			FromEdgeID: row.FromEdgeID,
			ViaNodeID:  row.ViaNodeID,
			ToEdgeID:   row.ToEdgeID,
			Kind:       row.Kind,
		})
	}
	return out, nil
}

// RegisteredRegions satisfies the region-scoped NavigationRepository contract
// (structurally — repository never imports service).
//
// The routing_regions registry is operator-owned (written only by
// scripts/import-road-network.sh or an operator), so it is served from an
// immutable in-process snapshot bounded by regionRegistryCacheMaxAge. A load
// failure is never cached. The returned slice is a fresh copy so callers cannot
// mutate the snapshot.
func (r *NativeNavigationRepo) RegisteredRegions() ([]model.RegionRef, error) {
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

// Snap finds the nearest road-edge projection to a pin inside one region, in
// the pool that region's datasource names. An unresolvable datasource is "not
// covered" rather than an error: the resolver then tries the next candidate,
// and if none covers the pin the request degrades to a straight-line estimate.
func (r *NativeNavigationRepo) Snap(lat, lng float64, datasource, regionID string) (model.SnapResult, bool) {
	snap, ok, err := r.SnapEdgeWithError(lat, lng, datasource, regionID)
	if err != nil {
		return model.SnapResult{}, false
	}
	return snap, ok
}

// SnapWithError satisfies SnapWithErrorRepository; it delegates to the same
// edge-snap authority as SnapEdgeWithError.
func (r *NativeNavigationRepo) SnapWithError(lat, lng float64, datasource, regionID string) (model.SnapResult, bool, error) {
	return r.SnapEdgeWithError(lat, lng, datasource, regionID)
}

// SnapEdgeWithError satisfies EdgeSnapRepository for the native repo. It snaps
// against the same in-memory graph routing uses (single-source edge snapping),
// so coverage, region resolution and routing can never disagree on the edge or
// the perpendicular-distance radius formula.
//
// Error split: an unreachable remote datasource is a data gap (not covered, the
// service serves a raw-pin estimate); a region with no imported road network is
// a routing-layer failure and must propagate as an internal error (HTTP 500),
// never flatten into "not covered".
func (r *NativeNavigationRepo) SnapEdgeWithError(lat, lng float64, datasource, regionID string) (model.SnapResult, bool, error) {
	if db := poolFor(r.db, r.pools, datasource); db == nil {
		return model.SnapResult{}, false, nil
	}
	g, _, err := r.regionGraph(regionID, datasource)
	if err != nil {
		if errors.Is(err, ErrDatasourceUnavailable) {
			return model.SnapResult{}, false, nil
		}
		return model.SnapResult{}, false, err
	}
	best, ok := g.NearestEdge(lat, lng)
	if !ok {
		return model.SnapResult{}, false, nil
	}
	if !WithinSnapRadius(best.PerpendicularDistanceM, r.snapRadiusM) {
		return model.SnapResult{}, false, nil
	}
	vertexID := best.Source
	dSrc := routing.HaversineMeters(best.Lat, best.Lng, best.SourceLat, best.SourceLng)
	if dTgt := routing.HaversineMeters(best.Lat, best.Lng, best.TargetLat, best.TargetLng); dTgt < dSrc {
		vertexID = best.Target
	}
	return model.SnapResult{
		VertexID:  vertexID,
		DistanceM: best.PerpendicularDistanceM,
		Lat:       best.Lat,
		Lng:       best.Lng,
		Edge:      best,
	}, true, nil
}

// RouteInRegion routes against one region's subgraph only, loaded from that
// region's own datasource pool. A datasource that cannot be reached returns an
// ErrDatasourceUnavailable-wrapped error, which the service degrades to an
// estimate rather than a 500.
//
// This is the legacy vertex-snap coordinate seam kept for repository parity
// tests; the route service uses RouteInRegionEdges with already-resolved edge
// snap projections. Coverage is not re-decided here (neither legacy nor
// edge-snap path re-measures the service's snap decision).
func (r *NativeNavigationRepo) RouteInRegion(regionID, datasource string, fromLat, fromLng, toLat, toLng float64) ([]RouteResult, error) {
	g, weights, err := r.regionGraph(regionID, datasource)
	if err != nil {
		return nil, err
	}
	return routeResults(g, weights, fromLat, fromLng, toLat, toLng)
}

// RouteInRegionVertices satisfies VertexNavigationRepository: both vertex IDs
// were resolved through Snap, so A* routes between those exact nodes. This is
// the legacy vertex-snap seam retained for parity tests; the route service
// uses RouteInRegionEdges.
func (r *NativeNavigationRepo) RouteInRegionVertices(regionID, datasource string, fromVertexID, toVertexID int64) ([]RouteResult, error) {
	g, weights, err := r.regionGraph(regionID, datasource)
	if err != nil {
		return nil, err
	}
	return routeResultsByVertices(g, weights, fromVertexID, toVertexID)
}

// RouteInRegionEdges satisfies EdgeSnapRouteRepository: both endpoints are
// exact edge-snap projections resolved by SnapEdgeWithError, so A* routes
// between virtual start/goal nodes on those projected edges (partial-edge A*,
// same-edge direct admitted) and returns the snapped road polyline. A covered
// but disconnected graph still returns routing.ErrNoRoute (the service keeps it
// as 500, never an estimate).
func (r *NativeNavigationRepo) RouteInRegionEdges(regionID, datasource string, from, to routing.EdgeSnapResult) ([]RouteResult, error) {
	g, weights, err := r.regionGraph(regionID, datasource)
	if err != nil {
		return nil, err
	}
	return routeResultsByEdges(g, weights, from, to)
}

// routeResults runs vertex-snap A* on a graph and shapes the node list (legacy
// seam): NodeSeq is the path order and the LAST node carries the total
// accumulated cost — the route distance in METERS, never the weighted search
// cost (STATUS.md invariant: fare, duration and total_distance_m all derive
// from Meters). weights is the elevation model the graph was built with (zero =
// flat). A* that genuinely finds no path returns routing.ErrNoRoute unchanged.
// Served routes go through RouteInRegionEdges / routeResultsByEdges instead.
func routeResults(g *routing.Graph, weights routing.CostWeights, fromLat, fromLng, toLat, toLng float64) ([]RouteResult, error) {
	p, err := g.RouteWithWeights(fromLat, fromLng, toLat, toLng, weights)
	if err != nil {
		return nil, err
	}
	return shapeRouteResults(g, p, weights)
}

func routeResultsByVertices(g *routing.Graph, weights routing.CostWeights, fromVertexID, toVertexID int64) ([]RouteResult, error) {
	p, err := g.RouteWithWeightsIDs(fromVertexID, toVertexID, weights)
	if err != nil {
		return nil, err
	}
	return shapeRouteResults(g, p, weights)
}

func routeResultsByEdges(g *routing.Graph, weights routing.CostWeights, from, to routing.EdgeSnapResult) ([]RouteResult, error) {
	p, err := g.RouteEdgeSnapped(from, to, weights)
	if err != nil {
		return nil, err
	}
	return shapeEdgeRouteResults(p, weights)
}

// shapeEdgeRouteResults turns an edge-snapped Path into the RouteResult rows
// the service consumes. Rows mirror the snapped road polyline (first row is
// the snapped start projection, last row the snapped end projection; virtual
// points carry NodeID 0), and the LAST row carries the same additive totals as
// shapeRouteResults (Meters as AggCost, grade-aware DurationS, raw
// AscentM/DescentM, ElevationAware).
func shapeEdgeRouteResults(p *routing.Path, weights routing.CostWeights) ([]RouteResult, error) {
	if p == nil || len(p.Polyline) == 0 {
		return nil, routing.ErrNoRoute
	}
	results := make([]RouteResult, 0, len(p.Polyline))
	for i, pt := range p.Polyline {
		results = append(results, RouteResult{
			NodeSeq: i,
			Lat:     pt.Lat,
			Lng:     pt.Lng,
		})
	}
	applyPathTotals(&results[len(results)-1], p, weights)
	return results, nil
}

func applyPathTotals(last *RouteResult, p *routing.Path, weights routing.CostWeights) {
	last.AggCost = p.Meters
	last.DurationS = p.DurationS
	last.ElevationAware = weights.HasElevation()
	if last.ElevationAware {
		last.AscentM = p.AscentM
		last.DescentM = p.DescentM
	}
}

func shapeRouteResults(g *routing.Graph, p *routing.Path, weights routing.CostWeights) ([]RouteResult, error) {
	results := make([]RouteResult, 0, len(p.Nodes))
	for i, id := range p.Nodes {
		n, ok := g.NodeByID(id)
		if !ok {
			return nil, fmt.Errorf("route references unknown node %d", id)
		}
		results = append(results, RouteResult{
			NodeID:  int(n.ID),
			NodeSeq: i,
			Lat:     n.Lat,
			Lng:     n.Lng,
		})
	}
	if len(results) > 0 {
		last := &results[len(results)-1]
		last.AggCost = p.Meters
		// Grade-aware duration is additive on the last row like AggCost; it is
		// accumulated along the same edge walk as Meters (flat when elevations
		// are absent/off because CostWeights{} clamps every grade to 0).
		last.DurationS = p.DurationS
		// Elevation totals are additive, last-row fields (like AggCost). They
		// are the RAW ascent/descent the path actually climbed, not the
		// weighted cost, so a client can show a "flat route" badge; the
		// per-response flag says whether elevation was live for THIS graph
		// (coverage is per-region, so it is not a server-wide setting). When
		// elevation is off the graph still carries Node.EleM, so Path would
		// report raw deltas — report 0 instead, because the contract is
		// "false/0 when elevation routing is off". HasElevation (not a whole
		// CostWeights comparison) keeps a class-only right-of-way profile from
		// falsely claiming ElevationAware.
		last.ElevationAware = weights.HasElevation()
		if last.ElevationAware {
			last.AscentM = p.AscentM
			last.DescentM = p.DescentM
		}
	}
	return results, nil
}
