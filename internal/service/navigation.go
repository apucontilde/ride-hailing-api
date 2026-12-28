package service

import (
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

// avgSpeedMps is the routing engine's cost/speed constant (~40 km/h): every
// duration in this package is distance / avgSpeedMps.
const avgSpeedMps = 11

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
	// against. It is set on the region-scoped path from fromRegion.RegionID and
	// is EMPTY on estimateRoute and the legacy/unscoped path — an uncovered or
	// cross-region pin has no owning region, and an estimate must never invent
	// one. A consumer that sees "" falls back to the registry's
	// default_region = TRUE row (never to another region's card).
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
	// order (api_plans/[fare]_waypoint_fare.md §3.2). It is additive and is
	// populated only by GetItineraryRoute for a multi-leg request; GetRoute
	// leaves it nil, and the fare layer then synthesizes a single leg from the
	// aggregate. Its length is len(waypoints)-1, or 0 on the two-point path.
	Legs []RouteLeg
}

// RouteLeg is one consecutive-waypoint slice of an itinerary route: the summed
// geometry is the aggregate, the per-leg distances/durations are the additive
// breakdown the fare layer exposes (api_plans/[fare]_waypoint_fare.md §3.2).
type RouteLeg struct {
	DistanceMeters int
	DurationSecs   int
	AscentM        float64
	DescentM       float64
}

// RegionSource is the OPTIONAL region-resolution capability of a
// NavigationRepository. Repos that implement it let the service answer "which
// region owns this pin?"; repos that don't (mocks, the frozen legacy engine)
// keep the pre-region behavior verbatim.
//
// The interface is declared here, in the layer that consumes it, so
// `repository` never imports `service`: the shipped repos satisfy it
// structurally (compile-time assertions at the bottom of this file).
type RegionSource interface {
	// RegisteredRegions returns the routing-regions registry rows (bbox,
	// level, parent, default flag, datasource).
	RegisteredRegions() ([]model.RegionRef, error)
	// Snap returns the nearest road vertex to a pin INSIDE regionID, and
	// whether the pin is covered. A snap beyond ROUTING_SNAP_RADIUS_M (when
	// configured) is reported as not covered. datasource "" is the local pool.
	Snap(lat, lng float64, datasource, regionID string) (model.SnapResult, bool)
}

// RegionRouter is the optional region-scoped routing capability. A
// RegionSource that also implements it routes against exactly the region the
// resolver picked, so one city's graph can never answer for another's pins.
//
// The datasource travels with the region id because a region's rows may live in
// another city database (api_plans/06): the repo must not have to re-read the
// registry to know which pool to query. "" is the local database.
type RegionRouter interface {
	RouteInRegion(regionID, datasource string, fromLat, fromLng, toLat, toLng float64) ([]repository.RouteResult, error)
}

// The shipped repos must satisfy both optional capabilities.
var (
	_ RegionSource = (*repository.NativeNavigationRepo)(nil)
	_ RegionSource = (*repository.PGRoutingRepo)(nil)
	_ RegionSource = (*repository.CompositeNavigationRepo)(nil)
	_ RegionRouter = (*repository.NativeNavigationRepo)(nil)
	_ RegionRouter = (*repository.PGRoutingRepo)(nil)
	_ RegionRouter = (*repository.CompositeNavigationRepo)(nil)
)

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
// Resolution order (api_plans/05): the repo must advertise RegionSource; the
// pickup and dropoff must resolve to the SAME region; then routing runs
// region-scoped (RegionRouter) or unscoped (legacy). A repo without
// RegionSource takes the legacy path unchanged, which is what keeps mocks and
// pre-region deployments byte-for-byte compatible.
//
// With api_plans/06 the region also names a datasource (its own city database),
// and a datasource that is down degrades this ONE trip to an estimate instead of
// failing the request (see ErrDatasourceUnavailable).
//
// Every coverage answer ends in an estimate, never in an error: an uncovered pin
// is decided here, by the resolver, and a coverage decision a repository makes
// later (an unscoped path, or a pin the radius gate measures differently) is a
// DATA gap too — see routingDataGap. That is what pins the guarantee "a pin this
// method accepted through Snap can never 500".
func (s *NavigationService) GetRoute(fromLat, fromLng, toLat, toLng float64) (info *RouteInfo, err error) {
	defer func() {
		outcome := "route"
		switch {
		case err != nil:
			outcome = "error"
		case info != nil && info.IsEstimate:
			outcome = "estimate"
		case info == nil:
			outcome = "empty"
		}
		s.observeRoute(outcome)
	}()
	if _, ok := s.navRepo.(RegionSource); !ok {
		return s.legacyRoute(fromLat, fromLng, toLat, toLng)
	}

	fromRegion, _, err := s.resolveRegion(fromLat, fromLng)
	if err != nil {
		// The registry itself is unreadable (e.g. a database whose migrations
		// predate the region schema). Falling back to the unscoped path keeps
		// routing alive; serving estimates instead would silently flatten every
		// route in the deployment, so this is logged loudly.
		log.Printf("[navigation] region registry unavailable, falling back to unscoped routing: %v", err)
		return s.legacyRoute(fromLat, fromLng, toLat, toLng)
	}
	if fromRegion == nil {
		return estimateRoute(fromLat, fromLng, toLat, toLng), nil
	}

	toRegion, _, err := s.resolveRegion(toLat, toLng)
	if err != nil {
		log.Printf("[navigation] region registry unavailable, falling back to unscoped routing: %v", err)
		return s.legacyRoute(fromLat, fromLng, toLat, toLng)
	}
	// Uncovered dropoff, or a dropoff owned by another region: the trip is not
	// a within-region hop. Cross-region planning is the deferred intercity seam
	// (plan 07), so an estimate is the honest answer.
	if toRegion == nil || toRegion.RegionID != fromRegion.RegionID {
		return estimateRoute(fromLat, fromLng, toLat, toLng), nil
	}

	var (
		nodes []repository.RouteResult
		rerr  error
	)
	if rr, ok := s.navRepo.(RegionRouter); ok {
		nodes, rerr = rr.RouteInRegion(fromRegion.RegionID, fromRegion.Datasource, fromLat, fromLng, toLat, toLng)
	} else {
		// RegionSource without RegionRouter: the repo can resolve coverage but
		// not scope the query, so route the way it always has.
		nodes, rerr = s.navRepo.GetShortestPath(fromLat, fromLng, toLat, toLng)
	}
	if rerr != nil {
		// Another city's database is down (api_plans/06). That is a data gap
		// for THAT city, not a broken request, so it degrades to the same
		// straight-line estimate an uncovered pin gets: HTTP 200, is_estimate,
		// no other region affected. Any other failure stays an error.
		if errors.Is(rerr, repository.ErrDatasourceUnavailable) {
			log.Printf("[navigation] routing datasource unavailable for region %q, serving an estimate: %v", fromRegion.RegionID, rerr)
			return estimateRoute(fromLat, fromLng, toLat, toLng), nil
		}
		// The resolver covered both pins through Snap, so a coverage error
		// from here is the ~0.5% disagreement between PostGIS geography and
		// the engine's own haversine near the radius boundary. The resolver's
		// answer stands; this one must not become a 500.
		if errors.Is(rerr, repository.ErrPinUncovered) {
			log.Printf("[navigation] pin beyond the snap radius in region %q, serving an estimate: %v", fromRegion.RegionID, rerr)
			return estimateRoute(fromLat, fromLng, toLat, toLng), nil
		}
		return nil, rerr
	}
	info, err = routeInfo(fromLat, fromLng, toLat, toLng, nodes)
	if err != nil {
		return nil, err
	}
	// The region the resolver picked is the ONLY region the fare layer may
	// price against. It is set here, on the region-scoped path, so the fare
	// never re-resolves the pin (a second bbox/snapping decision could
	// disagree). estimateRoute and legacyRoute deliberately leave it empty.
	info.RegionID = fromRegion.RegionID
	return info, nil
}

// GetItineraryRoute composes an ordered waypoint itinerary
// [pickup, stop1, …, stopN, dropoff] (len >= 2) from consecutive two-point
// GetRoute calls (api_plans/[fare]_waypoint_fare.md §3.2). Routing exposes no
// via-point API, so the itinerary route is a sum of its legs.
//
// The region rule is chosen once for the WHOLE itinerary, never per leg:
//
//   - every leg resolved to the SAME region (including the all-empty legacy
//     unscoped path) → the aggregate keeps that RegionID (possibly "") and
//     IsEstimate=false. ElevationAware is true only when EVERY leg is
//     elevation-aware; otherwise the aggregate fails flat
//     (AscentM=DescentM=0, ElevationAware=false), because mixing real ascent
//     with a flat leg would fabricate a climb.
//   - any leg is itself an estimate, or the legs resolved to different regions
//     → the whole itinerary is a straight-line estimate: distance is the sum
//     of the consecutive haversines, duration is distance/avgSpeedMps, the
//     elevation totals are 0/false, RegionID is empty (so the fare layer uses
//     the default card), and IsEstimate is true. A real region-A leg is NEVER
//     summed with another region's data and priced against region A's card.
//
// A genuine routing failure on any leg propagates unchanged (HTTP 500), as a
// single GetRoute would. A zero-length leg (a repeated waypoint) is harmless.
//
// len == 2 delegates straight to GetRoute, so the single-leg path stays
// byte-for-byte identical; Legs is left nil and the fare layer synthesizes the
// one leg from the aggregate.
func (s *NavigationService) GetItineraryRoute(waypoints []model.LatLng) (*RouteInfo, error) {
	if len(waypoints) < 2 {
		return nil, fmt.Errorf("itinerary needs at least two waypoints")
	}
	if len(waypoints) == 2 {
		return s.GetRoute(waypoints[0].Lat, waypoints[0].Lng, waypoints[1].Lat, waypoints[1].Lng)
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
		leg, err := s.GetRoute(from.Lat, from.Lng, to.Lat, to.Lng)
		if err != nil {
			return nil, err
		}
		legs = append(legs, RouteLeg{
			DistanceMeters: leg.DistanceMeters,
			DurationSecs:   leg.DurationSecs,
			AscentM:        leg.AscentM,
			DescentM:       leg.DescentM,
		})
		legRegions = append(legRegions, leg.RegionID)
		totalDistance += leg.DistanceMeters
		totalDuration += leg.DurationSecs
		totalAscent += leg.AscentM
		totalDescent += leg.DescentM
		if !leg.ElevationAware {
			allElevationAware = false
		}
		if leg.IsEstimate {
			anyEstimate = true
		}
		for _, p := range leg.Polyline {
			polyline = appendPoint(polyline, p)
		}
	}

	regionID := legRegions[0]
	mixedRegions := false
	for _, r := range legRegions[1:] {
		if r != regionID {
			mixedRegions = true
			break
		}
	}
	// An estimate if any leg was uncovered, or the legs disagree on their
	// owning region. All-empty legs (the legacy unscoped path, which carries no
	// region) are NOT mixed: they sum as a real route and fall back to the
	// default card, exactly as the single-leg path does.
	if anyEstimate || mixedRegions {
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

	return &RouteInfo{
		DistanceMeters: totalDistance,
		DurationSecs:   totalDuration,
		Polyline:       polyline,
		IsEstimate:     false,
		RegionID:       regionID,
		AscentM:        totalAscent,
		DescentM:       totalDescent,
		ElevationAware: allElevationAware,
		Legs:           legs,
	}, nil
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
	return &RouteInfo{
		DistanceMeters: totalDistance,
		DurationSecs:   totalDuration,
		Polyline:       polyline,
		IsEstimate:     true,
		Legs:           legs,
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

// ResolveRegion returns the single region that serves a pin plus the vertex it
// snapped to. ok=false means no registered region covers the pin, which the
// route endpoints turn into a straight-line estimate.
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
// an uncovered pin.
func (s *NavigationService) resolveRegion(lat, lng float64) (*model.RegionRef, model.SnapResult, error) {
	src, ok := s.navRepo.(RegionSource)
	if !ok {
		return nil, model.SnapResult{}, nil
	}

	regions, err := src.RegisteredRegions()
	if err != nil {
		return nil, model.SnapResult{}, err
	}

	candidates := s.orderedRegionsByProximity(regions, lat, lng)
	attempted := make(map[string]bool, len(candidates))
	for i := range candidates {
		ref := candidates[i]
		attempted[ref.RegionID] = true
		if snap, snapped := src.Snap(lat, lng, ref.Datasource, ref.RegionID); snapped {
			return &ref, snap, nil
		}
	}

	// No candidate covered the pin: give the default region its own attempt.
	fallback, ok := s.defaultRegion(candidates)
	if ok && !attempted[fallback.RegionID] {
		if snap, snapped := src.Snap(lat, lng, fallback.Datasource, fallback.RegionID); snapped {
			return &fallback, snap, nil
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

// legacyRoute is the pre-region path: a repo that cannot resolve regions routes
// the way it did before api_plans/05, which is what keeps mocks and pre-region
// deployments byte-for-byte compatible. It has no resolver to decide coverage,
// so the repository's own snap-radius gate is the authority here — and its
// answer is a data gap, not a failure, so an uncovered pin is an estimate
// rather than the 500 that made the rider app draw a road-less route.
func (s *NavigationService) legacyRoute(fromLat, fromLng, toLat, toLng float64) (*RouteInfo, error) {
	nodes, err := s.navRepo.GetShortestPath(fromLat, fromLng, toLat, toLng)
	if err != nil {
		if routingDataGap(err) {
			log.Printf("[navigation] unscoped routing data gap, serving an estimate: %v", err)
			return estimateRoute(fromLat, fromLng, toLat, toLng), nil
		}
		return nil, err
	}
	return routeInfo(fromLat, fromLng, toLat, toLng, nodes)
}

// routeInfo turns routed nodes into the wire shape: the polyline is anchored
// to the exact pins (not just the snapped nodes) and the distance is the last
// node's accumulated edge cost, which is the route length in meters.
func routeInfo(fromLat, fromLng, toLat, toLng float64, nodes []repository.RouteResult) (*RouteInfo, error) {
	if len(nodes) == 0 {
		return nil, fmt.Errorf("no route found")
	}

	var polyline []model.LatLng
	// Anchor the drawn line to the exact pins, not just the snapped nodes.
	polyline = appendPoint(polyline, model.LatLng{Lat: fromLat, Lng: fromLng})
	for _, n := range nodes {
		polyline = appendPoint(polyline, model.LatLng{Lat: n.Lat, Lng: n.Lng})
	}
	polyline = appendPoint(polyline, model.LatLng{Lat: toLat, Lng: toLng})

	totalDistance := int(nodes[len(nodes)-1].AggCost)
	last := nodes[len(nodes)-1]

	return &RouteInfo{
		DistanceMeters: totalDistance,
		DurationSecs:   totalDistance / avgSpeedMps,
		Polyline:       polyline,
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
		Polyline:       polyline,
		IsEstimate:     true,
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
