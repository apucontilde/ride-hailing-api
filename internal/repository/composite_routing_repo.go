package repository

import (
	"fmt"
	"log"
	"sync"
	"time"

	"github.com/jmoiron/sqlx"

	"ride-hailing-api/internal/config"
	"ride-hailing-api/internal/features"
	"ride-hailing-api/internal/model"
	"ride-hailing-api/internal/routing"
)

// extensionCacheTTL bounds how long an extension-availability probe is cached
// per datasource. The pgRouting extension is installed by operators, so a short
// TTL lets a newly installed extension take effect without a restart while
// keeping the hot path from querying pg_extension on every route.
const extensionCacheTTL = 30 * time.Second

// regionNavigationBackend is the shared region-scoped contract satisfied by
// both the native A* engine and the pgRouting engine, so the composite wrapper
// can delegate to either while keeping its tests DB-free.
type regionNavigationBackend interface {
	NavigationRepository
	SnapWithErrorRepository
	VertexNavigationRepository
}

// nativeEdgeBackend is the native repo's full contract: the legacy seams plus
// the REQUIRED edge-snap capability. Only native A* is the edge-snap authority
// (resolved owner decision 2026-12-30); pgRouting never serves partial-edge
// geometry.
type nativeEdgeBackend interface {
	regionNavigationBackend
	EdgeSnapRepository
	EdgeSnapRouteRepository
}

type extensionCacheEntry struct {
	available bool
	expires   time.Time
}

// CompositeNavigationRepo is the region-aware NavigationRepository wrapper
// (api_plans/STATUS.md [routing]). Native A* remains the default
// and permanent fallback:
//   - RegisteredRegions/Snap come from the native repo and preserve their
//     region-registry and snap-radius behavior;
//   - RouteInRegion selects pgRouting per resolved region only when the shared
//     `pgrouting` feature flag resolves true AND the pg_extension exists on the
//     region's datasource pool. Missing extension/flag degrades only that
//     region to native with a warning, never boot failure.
type CompositeNavigationRepo struct {
	native    nativeEdgeBackend
	pgrouting regionNavigationBackend
	flags     features.Resolver

	// pgroutingDB/pools are the connection handles used for the extension
	// availability probe. They are the datasource pool's own handles, never an
	// assumption that the local database has the extension.
	pgroutingDB *sqlx.DB
	pools       *DatasourcePools

	// extensionProbe is a test seam; nil uses the real pg_extension query.
	extensionProbe func(datasource string) bool

	mu             sync.Mutex
	extCache       map[string]extensionCacheEntry
	extWarned      map[string]bool
	edgeSnapWarned map[string]bool
}

var (
	_ NavigationRepository = (*CompositeNavigationRepo)(nil)
	_ interface {
		RegisteredRegions() ([]model.RegionRef, error)
	} = (*CompositeNavigationRepo)(nil)
	_ interface {
		Snap(lat, lng float64, datasource, regionID string) (model.SnapResult, bool)
	} = (*CompositeNavigationRepo)(nil)
	_ interface {
		RouteInRegion(regionID, datasource string, fromLat, fromLng, toLat, toLng float64) ([]RouteResult, error)
	} = (*CompositeNavigationRepo)(nil)
	_ VertexNavigationRepository = (*CompositeNavigationRepo)(nil)
	_ SnapWithErrorRepository    = (*CompositeNavigationRepo)(nil)
	_ EdgeSnapRepository         = (*CompositeNavigationRepo)(nil)
	_ EdgeSnapRouteRepository    = (*CompositeNavigationRepo)(nil)
)

// NewCompositeNavigationRepo wraps the native and pgRouting engines behind the
// global pgrouting feature-flag gate. pgrouting may be nil (tests) in which
// case every region uses native.
func NewCompositeNavigationRepo(native *NativeNavigationRepo, pgrouting *PGRoutingRepo, flags features.Resolver) *CompositeNavigationRepo {
	repo := &CompositeNavigationRepo{
		flags: flags,
	}
	if native != nil {
		repo.native = native
	}
	if pgrouting != nil {
		repo.pgrouting = pgrouting
		repo.pgroutingDB = pgrouting.db
		repo.pools = pgrouting.pools
	}
	return repo
}

// NewRoutingRepository is the engine factory. Native A* is the default and
// permanent fallback; pgRouting is opt-in per region through the shared
// `pgrouting` feature flag and the extension check in CompositeNavigationRepo.
// It builds its own datasource pool registry over db; internal/router passes
// its own via NewRoutingRepositoryWithPools when it wants to share one.
func NewRoutingRepository(db *sqlx.DB, cfg *config.Config) NavigationRepository {
	return NewRoutingRepositoryWithPools(db, NewDatasourcePoolsFromConfig(db, cfg), cfg)
}

// NewRoutingRepositoryWithPools is the engine factory with the per-datasource
// pools supplied by the caller (api_plans/06). pools may be nil, which pins
// every region to the local database.
func NewRoutingRepositoryWithPools(db *sqlx.DB, pools *DatasourcePools, cfg *config.Config) NavigationRepository {
	var defaults config.FeatureFlags
	if cfg != nil {
		defaults = cfg.Features
	}
	return NewRoutingRepositoryWithFlags(db, pools, cfg, features.NewFlags(defaults))
}

// NewRoutingRepositoryWithFlags is the production wiring seam that shares the
// same feature resolver with the handlers (tips guard + /version payload).
func NewRoutingRepositoryWithFlags(db *sqlx.DB, pools *DatasourcePools, cfg *config.Config, flags features.Resolver) NavigationRepository {
	var snapRadiusM float64
	var maxRegions int
	if cfg != nil {
		snapRadiusM = cfg.RoutingSnapRadiusM
		maxRegions = cfg.RoutingMaxRegionsInMemory
	}

	native := NewNavigationRepoWithDatasources(db, pools, snapRadiusM, maxRegions)
	if cfg != nil {
		e := cfg.RoutingElevation
		native = native.configureElevation(routing.CostWeights{
			AscentW:   e.AscentWeight,
			DescentW:  e.DescentWeight,
			MaxGrade:  e.MaxGrade,
			DeadbandM: e.DeadbandM,
		}, e.Enabled, e.MinCoverage)
	}
	rightOfWay := false
	if cfg != nil {
		rightOfWay = cfg.Features.RoutingRightOfWayEnabled
	}
	if flags != nil {
		rightOfWay = flags.IsEnabled(features.FeatureRoutingRightOfWay)
	}
	native = native.configureRightOfWay(rightOfWay)
	turnRestrictions := false
	if cfg != nil {
		turnRestrictions = cfg.Features.TurnRestrictionsEnabled
	}
	if flags != nil {
		turnRestrictions = flags.IsEnabled(features.FeatureTurnRestrictions)
	}
	native = native.configureTurnRestrictions(turnRestrictions)
	pgrouting := NewPGRoutingRepoWithDatasources(db, pools, snapRadiusM)
	return NewCompositeNavigationRepo(native, pgrouting, flags)
}

func (r *CompositeNavigationRepo) RegisteredRegions() ([]model.RegionRef, error) {
	return r.native.RegisteredRegions()
}

func (r *CompositeNavigationRepo) Snap(lat, lng float64, datasource, regionID string) (model.SnapResult, bool) {
	return r.native.Snap(lat, lng, datasource, regionID)
}

// SnapWithError satisfies SnapWithErrorRepository (registry/snap stay native).
func (r *CompositeNavigationRepo) SnapWithError(lat, lng float64, datasource, regionID string) (model.SnapResult, bool, error) {
	return r.native.SnapWithError(lat, lng, datasource, regionID)
}

// SnapEdgeWithError satisfies EdgeSnapRepository; the native edge-snap
// authority is the single snap for every route endpoint.
func (r *CompositeNavigationRepo) SnapEdgeWithError(lat, lng float64, datasource, regionID string) (model.SnapResult, bool, error) {
	return r.native.SnapEdgeWithError(lat, lng, datasource, regionID)
}

// RouteInRegionEdges satisfies EdgeSnapRouteRepository. There is ONE
// edge-snap routing authority: native A*. When pgRouting is selected for a
// region (global flag on AND the extension exists on that datasource) we keep
// the existing extension-probe cache/warning semantics and log a one-time
// fallback warning, but still serve the route from the native partial-edge A*
// engine rather than claiming pgRouting partial-edge geometry (pgr_with_points
// parity is deferred). When the extension is missing or the flag is off the
// legacy usePGRouting path already warns and returns false, so this is also
// native.
func (r *CompositeNavigationRepo) RouteInRegionEdges(regionID, datasource string, from, to routing.EdgeSnapResult) ([]RouteResult, error) {
	if r == nil || r.native == nil {
		return nil, fmt.Errorf("navigation repo is not configured: edge-snap routing requires the native engine")
	}
	if r.usePGRouting(regionID, datasource) {
		r.warnEdgeSnapNativeFallback(regionID, datasource)
	}
	return r.native.RouteInRegionEdges(regionID, datasource, from, to)
}

func (r *CompositeNavigationRepo) warnEdgeSnapNativeFallback(regionID, datasource string) {
	key := regionID + "\x00" + datasource
	r.mu.Lock()
	if r.edgeSnapWarned == nil {
		r.edgeSnapWarned = make(map[string]bool)
	}
	if r.edgeSnapWarned[key] {
		r.mu.Unlock()
		return
	}
	r.edgeSnapWarned[key] = true
	r.mu.Unlock()
	log.Printf("[routing] pgRouting is selected for region %q on datasource %q; edge-snapped partial-edge routing uses the native A* fallback authority (pgr_with_points parity deferred)",
		regionID, datasource)
}

func (r *CompositeNavigationRepo) RouteInRegion(regionID, datasource string, fromLat, fromLng, toLat, toLng float64) ([]RouteResult, error) {
	if r.usePGRouting(regionID, datasource) {
		return r.pgrouting.RouteInRegion(regionID, datasource, fromLat, fromLng, toLat, toLng)
	}
	return r.native.RouteInRegion(regionID, datasource, fromLat, fromLng, toLat, toLng)
}

// RouteInRegionVertices satisfies VertexNavigationRepository.
func (r *CompositeNavigationRepo) RouteInRegionVertices(regionID, datasource string, fromVertexID, toVertexID int64) ([]RouteResult, error) {
	if r.usePGRouting(regionID, datasource) {
		return r.pgrouting.RouteInRegionVertices(regionID, datasource, fromVertexID, toVertexID)
	}
	return r.native.RouteInRegionVertices(regionID, datasource, fromVertexID, toVertexID)
}

func (r *CompositeNavigationRepo) usePGRouting(regionID, datasource string) bool {
	if r == nil || r.native == nil || r.pgrouting == nil || r.flags == nil {
		return false
	}
	if !r.flags.IsEnabled(features.FeaturePGRouting) {
		return false
	}
	if r.extensionAvailable(datasource) {
		return true
	}
	r.warnFallback(regionID, datasource)
	return false
}

func (r *CompositeNavigationRepo) extensionAvailable(datasource string) bool {
	now := time.Now()
	r.mu.Lock()
	if entry, ok := r.extCache[datasource]; ok && now.Before(entry.expires) {
		available := entry.available
		r.mu.Unlock()
		return available
	}
	r.mu.Unlock()

	available := r.checkExtension(datasource)

	r.mu.Lock()
	if r.extCache == nil {
		r.extCache = make(map[string]extensionCacheEntry)
	}
	r.extCache[datasource] = extensionCacheEntry{
		available: available,
		expires:   time.Now().Add(extensionCacheTTL),
	}
	r.mu.Unlock()
	return available
}

func (r *CompositeNavigationRepo) checkExtension(datasource string) bool {
	if r.extensionProbe != nil {
		return r.extensionProbe(datasource)
	}
	db := poolFor(r.pgroutingDB, r.pools, datasource)
	if db == nil {
		return false
	}
	var present bool
	if err := db.Get(&present, "SELECT EXISTS(SELECT 1 FROM pg_extension WHERE extname = 'pgrouting')"); err != nil {
		log.Printf("[routing] pgRouting extension check failed for datasource %q: %v", datasource, err)
		return false
	}
	return present
}

func (r *CompositeNavigationRepo) warnFallback(regionID, datasource string) {
	key := regionID + "\x00" + datasource
	r.mu.Lock()
	if r.extWarned == nil {
		r.extWarned = make(map[string]bool)
	}
	if r.extWarned[key] {
		r.mu.Unlock()
		return
	}
	r.extWarned[key] = true
	r.mu.Unlock()
	log.Printf("[routing] pgRouting is enabled for region %q but the extension is unavailable on datasource %q; falling back to native A* engine",
		regionID, datasource)
}
