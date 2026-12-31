package service

import (
	"context"
	"errors"
	"fmt"
	"log"
	"math"
	"os"
	"slices"
	"sort"
	"sync"

	"ride-hailing-api/internal/model"
	"ride-hailing-api/internal/repository"
	"ride-hailing-api/internal/routing"
)

// avgSpeedMps is the flat reference speed (~40 km/h). Native elevation-aware
// routes supply their grade-aware DurationS; this constant remains the flat
// model v0, the documented fallback when a repository supplies no duration
// (0, e.g. pgRouting or simple doubles), and the speed for straight-line
// estimates.
const avgSpeedMps = routing.DurationModelV0Mps

type RouteInfo struct {
	DistanceMeters int
	DurationSecs   int
	Polyline       []model.LatLng
	// IsEstimate is true when no region covered the pins and the response is a
	// straight-line estimate instead of a road-following route (api_plans/05).
	// The field is additive: existing clients keep reading the other three.
	IsEstimate bool
	// RegionID is the resolved region that OWNS this route (api_plans/STATUS.md
	// [fare]): the region the fare layer must price
	// against. It is set from fromRegion.RegionID on every routed result and is
	// EMPTY on estimateRoute — an uncovered or cross-region pin has no owning
	// region, and an estimate must never invent one. A consumer that sees ""
	// falls back to the registry's default_region = TRUE row (never to another
	// region's card).
	RegionID string
	// AscentM/DescentM are the RAW metres the route climbed/descended
	// (api_plans [elevation] stage 01), 0 when elevation routing is off or the
	// region has no coverage. ElevationAware is per-response: with the
	// coverage gate, elevation can be live for one region and off for another
	// in the same process, so a client needs to know whether the numbers mean
	// anything.
	AscentM        float64
	DescentM       float64
	ElevationAware bool
	// Legs is the per-leg breakdown of a multi-waypoint itinerary, in visit
	// order (api_plans/STATUS.md [fare] §3.2). It is additive and is
	// populated only by GetItineraryRoute for a multi-leg request; GetRoute
	// leaves it nil, and the fare layer then synthesizes a single leg from the
	// aggregate. Its length is len(waypoints)-1, or 0 on the two-point path.
	Legs []RouteLeg
	// SnappedWaypoints is the ordered raw+snapped waypoint record for every
	// request waypoint (pickup, stops..., dropoff). Ready road routes carry the
	// projected road-edge coordinates; estimates carry raw coordinates with nil
	// snapped fields (never a fabricated snap). Additive wire field
	// `snapped_waypoints` (RESOLVED 2026-12-30); callers such as ride booking
	// consume the same route outcome instead of re-snapping.
	SnappedWaypoints []WaypointSnap
}

// WaypointSnap is one request waypoint with its optional road-edge projection.
// SnappedLat/SnappedLng are nil on estimates/estimates legs and non-nil on a
// covered single-region road route.
type WaypointSnap struct {
	RawLat     float64
	RawLng     float64
	SnappedLat *float64
	SnappedLng *float64
}

func snappedCoordPtr(v float64) *float64 { return &v }

// RouteLeg is one consecutive-waypoint slice of an itinerary route: the summed
// geometry is the aggregate, the per-leg distances/durations are the additive
// breakdown the fare layer exposes (api_plans/STATUS.md [fare] §3.2).
type RouteLeg struct {
	DistanceMeters int
	DurationSecs   int
	AscentM        float64
	DescentM       float64
}

type NavigationService struct {
	navRepo repository.NavigationRepository

	// defaultRegionID is ROUTING_DEFAULT_REGION: the registry row to fall back
	// to when no candidate covers a pin. "" = use the registry's
	// default_region = TRUE row.
	defaultRegionID string

	// The routing_regions registry is tiny and operator-owned, and the same
	// pins recur across vehicle classes and itinerary legs. This bounded cache
	// holds the proximity-ordered candidate slice derived from the current
	// registry snapshot (api_plans/api_plans/STATUS.md [cache] D2): the
	// sort is done once per pin until the registry changes. Entries are
	// validated against the registry rows themselves, so a refreshed repository
	// snapshot is picked up immediately. Zero value is ready to use.
	proximityMu      sync.Mutex
	proximityEntries map[proximityPin]*proximityOrderEntry
	proximityOrder   []proximityPin

	// routeObserver is the optional observability hook receiving the outcome
	// of each GetRoute call ("route", "estimate" or "error").
	routeObserver func(outcome string)
	// itineraryObserver receives ONE outcome per GetItineraryRoute call
	// ("route", "estimate", "error" or "empty"); per-leg route outcomes still
	// flow through routeObserver.
	itineraryObserver func(outcome string)
}

// SetRouteObserver wires the routing outcome metrics hook.
func (s *NavigationService) SetRouteObserver(observer func(outcome string)) {
	if s != nil {
		s.routeObserver = observer
	}
}

func (s *NavigationService) observeRoute(outcome string) {
	if s != nil && s.routeObserver != nil {
		s.routeObserver(outcome)
	}
}

// SetItineraryObserver wires the itinerary outcome metrics hook: one call per
// GetItineraryRoute invocation, in addition to the per-leg GetRoute outcomes.
func (s *NavigationService) SetItineraryObserver(observer func(outcome string)) {
	if s != nil {
		s.itineraryObserver = observer
	}
}

func (s *NavigationService) observeItinerary(outcome string) {
	if s != nil && s.itineraryObserver != nil {
		s.itineraryObserver(outcome)
	}
}

func routeOutcomeOf(info *RouteInfo, err error) string {
	switch {
	case err != nil:
		return "error"
	case info != nil && info.IsEstimate:
		return "estimate"
	case info == nil:
		return "empty"
	default:
		return "route"
	}
}

// maxProximityOrderEntries bounds the per-process pin -> ordered-regions memo
// so arbitrary request coordinates cannot grow memory without limit.
const maxProximityOrderEntries = 512

type proximityPin struct {
	lat float64
	lng float64
}

type proximityOrderEntry struct {
	regions []model.RegionRef
	ordered []model.RegionRef
}

func NewNavigationService(navRepo repository.NavigationRepository) *NavigationService {
	return &NavigationService{
		navRepo:         navRepo,
		defaultRegionID: os.Getenv("ROUTING_DEFAULT_REGION"),
	}
}

// GetRoute returns the road-following route between two pins, or a
// straight-line estimate when the pins are outside every imported region.
//
// Every endpoint is snapped ONCE to the nearest routable road-edge projection
// through the required EdgeSnapRepository capability, then routed between
// those exact projections through the required EdgeSnapRouteRepository
// (partial-edge A*; same-edge direct admitted). A repository missing either
// capability fails closed as an internal error (HTTP 500) — there is no
// vertex-only or raw-pin fallback. Route polylines start/end at the snapped
// projections with no off-road connector; estimates keep raw straight-line
// geometry between the RAW request pins.
//
// Resolution order (api_plans/05): the pickup and dropoff must resolve through
// the routing_regions registry to the SAME region; then routing runs
// region-scoped against exactly that region (and its datasource). There is no
// unscoped/pre-region fallback: a repository contract always provides region
// resolution, and an unreadable registry fails closed as an internal error
// (HTTP 500) rather than silently flattening every route into an estimate or
// routing outside a region.
//
// With api_plans/06 the region also names a datasource (its own city database),
// and a datasource that is down degrades this ONE trip to an estimate instead of
// failing the request (see ErrDatasourceUnavailable).
//
// Coverage/data-gap answers degrade to an estimate: an uncovered pin, a
// cross-region pair, a datasource outage, or a radius-band disagreement never
// becomes a 500. A pin this method accepted through SnapEdgeWithError is
// routed from that exact edge projection. A genuine disconnected graph (two
// routable components with no path between them) still surfaces
// routing.ErrNoRoute as an honest routing failure — it is NOT flattened to a
// straight-line estimate.
func (s *NavigationService) GetRoute(fromLat, fromLng, toLat, toLng float64) (*RouteInfo, error) {
	return s.GetRouteContext(context.Background(), fromLat, fromLng, toLat, toLng)
}

// GetRouteContext is GetRoute with a caller context. The context is checked
// before routing and before the repository call so a canceled request or an
// expired timeout stops immediately instead of doing graph work for a response
// nobody can consume.
func (s *NavigationService) GetRouteContext(ctx context.Context, fromLat, fromLng, toLat, toLng float64) (info *RouteInfo, err error) {
	if ctx == nil {
		ctx = context.Background()
	}
	defer func() {
		s.observeRoute(routeOutcomeOf(info, err))
	}()
	if cerr := ctx.Err(); cerr != nil {
		return nil, fmt.Errorf("route context canceled: %w", cerr)
	}
	_, routeRepo, capErr := s.edgeSnapRepos()
	if capErr != nil {
		return nil, capErr
	}
	fromRegion, fromSnap, err := s.resolveRegion(fromLat, fromLng)
	if err != nil {
		// The registry itself is unreadable (e.g. a database whose migrations
		// predate the region schema) or the edge-snap capability is missing /
		// failed. Fail closed as an internal error rather than silently routing
		// outside a region or flattening every route to an estimate.
		return nil, fmt.Errorf("resolve pickup region: %w", err)
	}
	if fromRegion == nil {
		return estimateRoute(fromLat, fromLng, toLat, toLng), nil
	}

	toRegion, toSnap, err := s.resolveRegion(toLat, toLng)
	if err != nil {
		return nil, fmt.Errorf("resolve dropoff region: %w", err)
	}
	// Uncovered dropoff, or a dropoff owned by another region: the trip is not
	// a within-region hop. Cross-region planning is the deferred intercity seam
	// (plan 07), so an estimate is the honest answer. The estimate carries the
	// RAW request pins, never a partial/fabricated snap.
	if toRegion == nil || toRegion.RegionID != fromRegion.RegionID {
		return estimateRoute(fromLat, fromLng, toLat, toLng), nil
	}

	if cerr := ctx.Err(); cerr != nil {
		return nil, fmt.Errorf("route context canceled: %w", cerr)
	}
	nodes, rerr := routeRepo.RouteInRegionEdges(fromRegion.RegionID, fromRegion.Datasource, fromSnap.Edge, toSnap.Edge)
	if rerr != nil {
		if routingDataGap(rerr) {
			if errors.Is(rerr, repository.ErrDatasourceUnavailable) {
				// Another city's database is down (api_plans/06). That is a
				// data gap for THAT city, not a broken request, so it degrades
				// to the same straight-line estimate an uncovered pin gets:
				// HTTP 200, is_estimate, no other region affected.
				log.Printf("[navigation] routing datasource unavailable for region %q, serving an estimate: %v", fromRegion.RegionID, rerr)
			} else {
				// A coverage error from the region path is a DATA gap; never a 500.
				log.Printf("[navigation] pin beyond the snap radius in region %q, serving an estimate: %v", fromRegion.RegionID, rerr)
			}
			return estimateRoute(fromLat, fromLng, toLat, toLng), nil
		}
		return nil, fmt.Errorf(
			"route in region %q datasource=%q from=(%.6f,%.6f) edge=%d vertex=%d dist=%.1fm to=(%.6f,%.6f) edge=%d vertex=%d dist=%.1fm: %w",
			fromRegion.RegionID, fromRegion.Datasource,
			fromLat, fromLng, fromSnap.Edge.EdgeID, fromSnap.VertexID, fromSnap.DistanceM,
			toLat, toLng, toSnap.Edge.EdgeID, toSnap.VertexID, toSnap.DistanceM,
			rerr,
		)
	}
	info, err = routeInfo(fromLat, fromLng, toLat, toLng, nodes)
	if err != nil {
		return nil, err
	}
	// The region the resolver picked is the ONLY region the fare layer may
	// price against. It is set here, on the region-scoped path, so the fare
	// never re-resolves the pin (a second bbox/snapping decision could
	// disagree). estimateRoute deliberately leaves it empty.
	info.RegionID = fromRegion.RegionID
	info.SnappedWaypoints = []WaypointSnap{
		snappedWaypoint(fromLat, fromLng, fromSnap),
		snappedWaypoint(toLat, toLng, toSnap),
	}
	return info, nil
}

// edgeSnapRepos returns the REQUIRED edge-snap capabilities. A repository that
// lacks either fails closed (HTTP 500) — never a vertex-only or raw fallback.
func (s *NavigationService) edgeSnapRepos() (repository.EdgeSnapRepository, repository.EdgeSnapRouteRepository, error) {
	if s == nil || s.navRepo == nil {
		return nil, nil, fmt.Errorf("navigation repository is not configured")
	}
	snapRepo, ok := s.navRepo.(repository.EdgeSnapRepository)
	if !ok {
		return nil, nil, fmt.Errorf("navigation repository %T does not implement required edge-snap capability", s.navRepo)
	}
	routeRepo, ok := s.navRepo.(repository.EdgeSnapRouteRepository)
	if !ok {
		return nil, nil, fmt.Errorf("navigation repository %T does not implement required edge-snap routing capability", s.navRepo)
	}
	return snapRepo, routeRepo, nil
}

func snappedWaypoint(rawLat, rawLng float64, snap model.SnapResult) WaypointSnap {
	lat, lng := snap.Edge.Lat, snap.Edge.Lng
	if !snap.Edge.Valid {
		lat, lng = snap.Lat, snap.Lng
	}
	return WaypointSnap{
		RawLat:     rawLat,
		RawLng:     rawLng,
		SnappedLat: snappedCoordPtr(lat),
		SnappedLng: snappedCoordPtr(lng),
	}
}

// GetItineraryRoute composes an ordered waypoint itinerary
// [pickup, stop1, …, stopN, dropoff] (len >= 2) from consecutive legs
// (api_plans/STATUS.md [fare] §3.2). Routing exposes no via-point API, so the
// itinerary route is a sum of its legs. Every waypoint is snapped ONCE to its
// nearest road-edge projection and each leg reuses the same snapped endpoint as
// the next leg's start, so legs join on the road; RouteInfo.SnappedWaypoints
// carries the ordered raw+snapped waypoint records.
//
// The region rule is chosen once for the WHOLE itinerary, never per leg:
//
//   - every leg resolved to the SAME region → the aggregate keeps that
//     RegionID and IsEstimate=false. ElevationAware is true only when EVERY leg
//     is elevation-aware; otherwise the aggregate fails flat
//     (AscentM=DescentM=0, ElevationAware=false), because mixing real ascent
//     with a flat leg would fabricate a climb.
//   - any leg is itself an estimate, or the legs resolved to different regions
//     → the whole itinerary is a straight-line estimate through the RAW request
//     waypoints: distance is the sum of the consecutive haversines, duration is
//     distance/avgSpeedMps, the elevation totals are 0/false, RegionID is empty
//     (so the fare layer uses the default card), and IsEstimate is true. A real
//     region-A leg is NEVER summed with another region's data and priced
//     against region A's card.
//
// Coverage/region is pre-checked across EVERY waypoint before any covered leg
// is routed: if any waypoint is uncovered or the waypoints resolve to different
// regions, the whole itinerary immediately answers the raw-pin straight-line
// estimate (with one estimate outcome observation per leg) without calling the
// router for covered legs. A later disconnected covered leg can therefore never
// turn an already-mixed itinerary into ErrNoRoute (HTTP 500).
//
// A genuine routing failure on a fully covered same-region itinerary propagates
// unchanged (HTTP 500), as a single GetRoute would. A zero-length leg (a
// repeated waypoint) produces zero length; consecutive duplicate polyline
// points are deduplicated, and a route whose geometry collapses to a single
// point still emits a degenerate two-point polyline so strict clients accept it.
//
// len == 2 delegates straight to GetRoute, so the single-leg path stays
// byte-for-byte identical; Legs is left nil and the fare layer synthesizes the
// one leg from the aggregate.
func (s *NavigationService) GetItineraryRoute(waypoints []model.LatLng) (*RouteInfo, error) {
	return s.GetItineraryRouteContext(context.Background(), waypoints)
}

// GetItineraryRouteContext is GetItineraryRoute with a caller context: the
// context is checked while snapping each waypoint and before every leg so a
// canceled request or an expired timeout stops instead of continuing the
// itinerary. It also emits exactly one itinerary outcome observation
// (route/estimate/error/empty) per call, in addition to the per-leg route
// observations (route/estimate/error).
func (s *NavigationService) GetItineraryRouteContext(ctx context.Context, waypoints []model.LatLng) (info *RouteInfo, err error) {
	if ctx == nil {
		ctx = context.Background()
	}
	defer func() {
		s.observeItinerary(routeOutcomeOf(info, err))
	}()
	if len(waypoints) < 2 {
		return nil, fmt.Errorf("itinerary needs at least two waypoints")
	}
	if len(waypoints) == 2 {
		return s.GetRouteContext(ctx, waypoints[0].Lat, waypoints[0].Lng, waypoints[1].Lat, waypoints[1].Lng)
	}
	_, routeRepo, capErr := s.edgeSnapRepos()
	if capErr != nil {
		return nil, capErr
	}

	// Snap EACH waypoint once (pickup, ordered stops, dropoff). A leg reuses
	// the same snapped projection as the previous leg's endpoint so consecutive
	// legs join on the road exactly.
	snaps := make([]model.SnapResult, len(waypoints))
	regions := make([]*model.RegionRef, len(waypoints))
	for i, wp := range waypoints {
		if cerr := ctx.Err(); cerr != nil {
			return nil, fmt.Errorf("itinerary waypoint %d/%d context canceled: %w",
				i+1, len(waypoints), cerr)
		}
		ref, snap, rerr := s.resolveRegion(wp.Lat, wp.Lng)
		if rerr != nil {
			return nil, fmt.Errorf("itinerary waypoint %d/%d at=(%.6f,%.6f): %w",
				i+1, len(waypoints), wp.Lat, wp.Lng, rerr)
		}
		regions[i] = ref
		snaps[i] = snap
	}

	// Pre-check ALL waypoint coverage/regions before routing any covered leg.
	// An uncovered or cross-region waypoint makes the whole itinerary a raw-pin
	// estimate immediately, so a covered-but-disconnected later leg cannot fail
	// the request with ErrNoRoute.
	if itineraryNeedsEstimate(regions) {
		for i := 0; i+1 < len(waypoints); i++ {
			s.observeRoute("estimate")
		}
		return itineraryEstimate(waypoints), nil
	}

	legs := make([]RouteLeg, 0, len(waypoints)-1)
	legRegions := make([]string, 0, len(waypoints)-1)
	totalDistance, totalDuration := 0, 0
	var totalAscent, totalDescent float64
	allElevationAware := true
	anyEstimate := false
	var polyline []model.LatLng

	for i := 0; i+1 < len(waypoints); i++ {
		from, to := waypoints[i], waypoints[i+1]
		if cerr := ctx.Err(); cerr != nil {
			return nil, fmt.Errorf("itinerary leg %d/%d context canceled: %w",
				i+1, len(waypoints)-1, cerr)
		}
		region := regions[i]
		nodes, rerr := routeRepo.RouteInRegionEdges(region.RegionID, region.Datasource, snaps[i].Edge, snaps[i+1].Edge)
		if rerr != nil {
			if routingDataGap(rerr) {
				if errors.Is(rerr, repository.ErrDatasourceUnavailable) {
					log.Printf("[navigation] itinerary leg %d/%d routing datasource unavailable for region %q, serving an estimate: %v",
						i+1, len(waypoints)-1, region.RegionID, rerr)
				} else {
					log.Printf("[navigation] itinerary leg %d/%d pin beyond the snap radius in region %q, serving an estimate: %v",
						i+1, len(waypoints)-1, region.RegionID, rerr)
				}
				s.observeRoute("estimate")
				anyEstimate = true
				continue
			}
			s.observeRoute("error")
			return nil, fmt.Errorf(
				"itinerary leg %d/%d route in region %q datasource=%q from=(%.6f,%.6f) edge=%d vertex=%d dist=%.1fm to=(%.6f,%.6f) edge=%d vertex=%d dist=%.1fm: %w",
				i+1, len(waypoints)-1, region.RegionID, region.Datasource,
				from.Lat, from.Lng, snaps[i].Edge.EdgeID, snaps[i].VertexID, snaps[i].DistanceM,
				to.Lat, to.Lng, snaps[i+1].Edge.EdgeID, snaps[i+1].VertexID, snaps[i+1].DistanceM,
				rerr,
			)
		}
		legInfo, lerr := routeInfo(from.Lat, from.Lng, to.Lat, to.Lng, nodes)
		if lerr != nil {
			s.observeRoute("error")
			return nil, fmt.Errorf("itinerary leg %d/%d from=(%.6f,%.6f) to=(%.6f,%.6f): %w",
				i+1, len(waypoints)-1, from.Lat, from.Lng, to.Lat, to.Lng, lerr)
		}
		s.observeRoute("route")
		legs = append(legs, RouteLeg{
			DistanceMeters: legInfo.DistanceMeters,
			DurationSecs:   legInfo.DurationSecs,
			AscentM:        legInfo.AscentM,
			DescentM:       legInfo.DescentM,
		})
		legRegions = append(legRegions, region.RegionID)
		totalDistance += legInfo.DistanceMeters
		totalDuration += legInfo.DurationSecs
		totalAscent += legInfo.AscentM
		totalDescent += legInfo.DescentM
		if !legInfo.ElevationAware {
			allElevationAware = false
		}
		for _, p := range legInfo.Polyline {
			polyline = appendPoint(polyline, p)
		}
	}

	// Any estimated/mixed-region leg collapses the WHOLE itinerary to one
	// straight-line estimate through the RAW request waypoints.
	if anyEstimate {
		return itineraryEstimate(waypoints), nil
	}
	regionID := legRegions[0]
	mixedRegions := false
	for _, r := range legRegions[1:] {
		if r != regionID {
			mixedRegions = true
			break
		}
	}
	if mixedRegions {
		return itineraryEstimate(waypoints), nil
	}

	if !allElevationAware {
		// Fail flat: a partial-coverage itinerary reports no climb rather than a
		// real ascent summed with a flat leg.
		totalAscent, totalDescent = 0, 0
		for i := range legs {
			legs[i].AscentM, legs[i].DescentM = 0, 0
		}
	}

	snappedWaypoints := make([]WaypointSnap, 0, len(waypoints))
	for i, wp := range waypoints {
		snappedWaypoints = append(snappedWaypoints, snappedWaypoint(wp.Lat, wp.Lng, snaps[i]))
	}

	return &RouteInfo{
		DistanceMeters:   totalDistance,
		DurationSecs:     totalDuration,
		Polyline:         ensureTwoPointPolyline(polyline),
		IsEstimate:       false,
		RegionID:         regionID,
		AscentM:          totalAscent,
		DescentM:         totalDescent,
		ElevationAware:   allElevationAware,
		Legs:             legs,
		SnappedWaypoints: snappedWaypoints,
	}, nil
}

// itineraryNeedsEstimate reports whether ANY waypoint is uncovered or the
// waypoints resolve to different regions; the whole itinerary must then be a
// raw-pin straight-line estimate before any covered leg is routed.
func itineraryNeedsEstimate(regions []*model.RegionRef) bool {
	if len(regions) == 0 {
		return false
	}
	first := regions[0]
	if first == nil {
		return true
	}
	for _, ref := range regions[1:] {
		if ref == nil || ref.RegionID != first.RegionID {
			return true
		}
	}
	return false
}

// itineraryEstimate is the whole-itinerary straight-line answer for a
// mixed/partly-uncovered itinerary: one RouteLeg per consecutive waypoint pair
// (the sum of the haversines, the estimateRoute rule), duration distance /
// avgSpeedMps per leg, and a straight polyline through every waypoint. The
// aggregate distance/duration are the SUM of the produced legs, so the §3.3
// identity Σ legs[].distance_fare == estimate.distance_fare (and the time
// analog) holds and len(Legs) == len(waypoints)-1 == stops+1. The estimate
// deliberately invents no region and claims no elevation.
func itineraryEstimate(waypoints []model.LatLng) *RouteInfo {
	var polyline []model.LatLng
	legs := make([]RouteLeg, 0, len(waypoints)-1)
	totalDistance, totalDuration := 0, 0
	for i := 0; i+1 < len(waypoints); i++ {
		from, to := waypoints[i], waypoints[i+1]
		legDistance := int(math.Round(routing.HaversineMeters(from.Lat, from.Lng, to.Lat, to.Lng)))
		legDuration := legDistance / avgSpeedMps
		legs = append(legs, RouteLeg{
			DistanceMeters: legDistance,
			DurationSecs:   legDuration,
		})
		totalDistance += legDistance
		totalDuration += legDuration
		polyline = appendPoint(polyline, from)
		polyline = appendPoint(polyline, to)
	}
	snappedWaypoints := make([]WaypointSnap, 0, len(waypoints))
	for _, wp := range waypoints {
		snappedWaypoints = append(snappedWaypoints, WaypointSnap{RawLat: wp.Lat, RawLng: wp.Lng})
	}
	return &RouteInfo{
		DistanceMeters:   totalDistance,
		DurationSecs:     totalDuration,
		Polyline:         ensureTwoPointPolyline(polyline),
		IsEstimate:       true,
		Legs:             legs,
		SnappedWaypoints: snappedWaypoints,
	}
}

// routingDataGap reports whether a routing error is a DATA gap — the pins or
// the city database are simply not covered — rather than a routing failure. A
// data gap degrades to the straight-line estimate (HTTP 200 + is_estimate);
// everything else stays an error, so a covered-but-unroutable pair (no path in
// the graph, an internal engine fault) is never silently flattened into a
// straight line that the rider app would draw as a real road route.
func routingDataGap(err error) bool {
	return errors.Is(err, repository.ErrPinUncovered) || errors.Is(err, repository.ErrDatasourceUnavailable)
}

// ResolveRegion returns the single region that serves a pin plus its road-edge
// snap projection (coverage distance is the perpendicular edge-projection
// distance). ok=false means no registered region covers the pin (or the
// registry could not be read / the repository lacks edge-snap capability); the
// route endpoints use resolveRegion directly so a failure fails closed instead
// of reading as no coverage.
//
// Snap-first by design: candidates (every registry row) are tried in order of
// how close their bbox center is to the pin, and the first real snap wins — so
// a pin a few meters outside a region's admin box still routes instead of
// reading as "not covered". Only when every candidate misses does the default
// region (ROUTING_DEFAULT_REGION, else the registry's default_region row) get
// a second chance. There is deliberately NO parent-chain escalation: the
// hierarchy is the deferred intercity seam (plan 07).
func (s *NavigationService) ResolveRegion(lat, lng float64) (model.RegionRef, model.SnapResult, bool) {
	ref, snap, err := s.resolveRegion(lat, lng)
	if err != nil || ref == nil {
		return model.RegionRef{}, model.SnapResult{}, false
	}
	return *ref, snap, true
}

// resolveRegion is ResolveRegion plus the registry read error and a nil ref
// for "no coverage" — GetRoute needs the error to tell a broken registry from
// an uncovered pin and fails closed on it.
func (s *NavigationService) resolveRegion(lat, lng float64) (*model.RegionRef, model.SnapResult, error) {
	if s == nil || s.navRepo == nil {
		return nil, model.SnapResult{}, fmt.Errorf("navigation repository is not configured")
	}
	snapRepo, ok := s.navRepo.(repository.EdgeSnapRepository)
	if !ok {
		return nil, model.SnapResult{}, fmt.Errorf("navigation repository %T does not implement required edge-snap capability", s.navRepo)
	}
	regions, err := s.navRepo.RegisteredRegions()
	if err != nil {
		return nil, model.SnapResult{}, err
	}

	candidates := s.orderedRegionsByProximity(regions, lat, lng)
	attempted := make(map[string]bool, len(candidates))
	snapRegion := func(ref model.RegionRef) (model.SnapResult, bool, error) {
		return snapRepo.SnapEdgeWithError(lat, lng, ref.Datasource, ref.RegionID)
	}
	accept := func(ref model.RegionRef) (*model.RegionRef, model.SnapResult, bool, error) {
		snap, snapped, serr := snapRegion(ref)
		if serr != nil {
			return nil, model.SnapResult{}, false, fmt.Errorf("snap in region %q: %w", ref.RegionID, serr)
		}
		if !snapped {
			return nil, model.SnapResult{}, false, nil
		}
		if !snap.Edge.Valid {
			return nil, model.SnapResult{}, false, fmt.Errorf("snap in region %q returned an invalid edge snap", ref.RegionID)
		}
		return &ref, snap, true, nil
	}
	for i := range candidates {
		ref := candidates[i]
		attempted[ref.RegionID] = true
		accepted, snap, snapped, serr := accept(ref)
		if serr != nil {
			return nil, model.SnapResult{}, serr
		}
		if snapped {
			return accepted, snap, nil
		}
	}

	// No candidate covered the pin: give the default region its own attempt.
	fallback, ok := s.defaultRegion(candidates)
	if ok && !attempted[fallback.RegionID] {
		accepted, snap, snapped, serr := accept(fallback)
		if serr != nil {
			return nil, model.SnapResult{}, serr
		}
		if snapped {
			return accepted, snap, nil
		}
	}
	return nil, model.SnapResult{}, nil
}

// defaultRegion picks the fallback row: the ROUTING_DEFAULT_REGION id when it
// is registered, else the registry's default_region = TRUE row. An env id that
// the registry does not know falls through to the flag rather than disabling
// coverage altogether.
func (s *NavigationService) defaultRegion(candidates []model.RegionRef) (model.RegionRef, bool) {
	if s.defaultRegionID != "" {
		for _, ref := range candidates {
			if ref.RegionID == s.defaultRegionID {
				return ref, true
			}
		}
	}
	for _, ref := range candidates {
		if ref.Default {
			return ref, true
		}
	}
	return model.RegionRef{}, false
}

// orderedRegionsByProximity memoizes orderRegionsByProximity per pin for the
// current registry snapshot. The returned slice is shared read-only; callers
// must not mutate it.
func (s *NavigationService) orderedRegionsByProximity(regions []model.RegionRef, lat, lng float64) []model.RegionRef {
	pin := proximityPin{lat: lat, lng: lng}
	s.proximityMu.Lock()
	if entry, ok := s.proximityEntries[pin]; ok && slices.Equal(entry.regions, regions) {
		ordered := entry.ordered
		s.proximityMu.Unlock()
		return ordered
	}
	s.proximityMu.Unlock()

	ordered := orderRegionsByProximity(regions, lat, lng)
	snapshot := make([]model.RegionRef, len(regions))
	copy(snapshot, regions)

	s.proximityMu.Lock()
	defer s.proximityMu.Unlock()
	if s.proximityEntries == nil {
		s.proximityEntries = make(map[proximityPin]*proximityOrderEntry)
	}
	if entry, ok := s.proximityEntries[pin]; ok && slices.Equal(entry.regions, regions) {
		return entry.ordered
	}
	if _, exists := s.proximityEntries[pin]; !exists {
		s.proximityOrder = append(s.proximityOrder, pin)
	}
	s.proximityEntries[pin] = &proximityOrderEntry{regions: snapshot, ordered: ordered}
	for len(s.proximityEntries) > maxProximityOrderEntries && len(s.proximityOrder) > 0 {
		victim := s.proximityOrder[0]
		s.proximityOrder = s.proximityOrder[1:]
		if victim == pin {
			continue
		}
		delete(s.proximityEntries, victim)
	}
	return ordered
}

// orderRegionsByProximity sorts the registry rows by the distance from the
// pin to each region's bbox center, nearest first. The sort is stable, so
// equidistant regions keep the registry's own (region_id) order. Distances are
// computed once per region rather than on every comparator invocation.
func orderRegionsByProximity(regions []model.RegionRef, lat, lng float64) []model.RegionRef {
	type candidate struct {
		ref  model.RegionRef
		dist float64
	}
	candidates := make([]candidate, len(regions))
	for i, ref := range regions {
		candidates[i] = candidate{ref: ref, dist: bboxCenterDistance(ref, lat, lng)}
	}
	sort.SliceStable(candidates, func(i, j int) bool {
		return candidates[i].dist < candidates[j].dist
	})
	ordered := make([]model.RegionRef, len(candidates))
	for i := range candidates {
		ordered[i] = candidates[i].ref
	}
	return ordered
}

func bboxCenterDistance(ref model.RegionRef, lat, lng float64) float64 {
	centerLat := (ref.BBox[1] + ref.BBox[3]) / 2
	centerLng := (ref.BBox[0] + ref.BBox[2]) / 2
	return routing.HaversineMeters(centerLat, centerLng, lat, lng)
}

// routeInfo turns routed nodes into the wire shape. The repository rows are
// ALREADY the snapped road polyline (edge-snapped routes start at the projected
// start point and end at the projected goal point), so NO raw request pin is
// prepended/appended: there is no off-road connector. Consecutive duplicate
// points are removed, except that a zero-length route (all nodes collapse to
// one point) keeps a degenerate two-point polyline [p,p] so the API contract
// always has at least two points for strict clients. The distance is the last row's accumulated meters,
// truncated to int exactly as before (route/fare/create share the outcome);
// duration uses the supplied grade-aware DurationS when >0 or the documented
// flat distance/avgSpeedMps fallback (0).
//
// from/to parameters are retained for legacy test call compatibility only and
// are intentionally not inserted into the polyline.
func routeInfo(_, _ float64, _ float64, _ float64, nodes []repository.RouteResult) (*RouteInfo, error) {
	if len(nodes) == 0 {
		return nil, fmt.Errorf("no route found")
	}

	var polyline []model.LatLng
	for _, n := range nodes {
		polyline = appendPoint(polyline, model.LatLng{Lat: n.Lat, Lng: n.Lng})
	}

	totalDistance := int(nodes[len(nodes)-1].AggCost)
	last := nodes[len(nodes)-1]
	// Use the grade-aware duration the native engine accumulated when present.
	// A repository that supplies 0 (test doubles / legacy) keeps the documented
	// flat fallback distance / avgSpeedMps.
	duration := totalDistance / avgSpeedMps
	if last.DurationS > 0 {
		duration = int(last.DurationS)
	}

	return &RouteInfo{
		DistanceMeters: totalDistance,
		DurationSecs:   duration,
		Polyline:       ensureTwoPointPolyline(polyline),
		AscentM:        last.AscentM,
		DescentM:       last.DescentM,
		ElevationAware: last.ElevationAware,
	}, nil
}

// estimateRoute is the no-coverage answer (api_plans/05): a 200 with a
// straight line between the pins and is_estimate=true. A pin outside every
// imported region is a DATA gap, not a malformed request, so it must never
// become a 422.
func estimateRoute(fromLat, fromLng, toLat, toLng float64) *RouteInfo {
	distance := int(math.Round(routing.HaversineMeters(fromLat, fromLng, toLat, toLng)))

	polyline := appendPoint(nil, model.LatLng{Lat: fromLat, Lng: fromLng})
	polyline = appendPoint(polyline, model.LatLng{Lat: toLat, Lng: toLng})

	return &RouteInfo{
		DistanceMeters: distance,
		DurationSecs:   distance / avgSpeedMps,
		Polyline:       ensureTwoPointPolyline(polyline),
		IsEstimate:     true,
		SnappedWaypoints: []WaypointSnap{
			{RawLat: fromLat, RawLng: fromLng},
			{RawLat: toLat, RawLng: toLng},
		},
	}
}

func appendPoint(points []model.LatLng, p model.LatLng) []model.LatLng {
	if len(points) > 0 {
		last := points[len(points)-1]
		if last.Lat == p.Lat && last.Lng == p.Lng {
			return points
		}
	}
	return append(points, p)
}

// ensureTwoPointPolyline enforces the API route polyline contract: every route
// geometry carries at least two points so strict clients (mapkit
// routeStateFromResponse) never reject a zero-length route as malformed. A
// zero-length route (identical pins / repeated waypoints) is represented by a
// degenerate two-point line [p,p] with total_distance_m 0.
func ensureTwoPointPolyline(points []model.LatLng) []model.LatLng {
	if len(points) == 1 {
		return append(points, points[0])
	}
	return points
}
