package service

import (
	"context"
	"errors"
	"math"
	"sync"
	"testing"
	"time"

	"ride-hailing-api/internal/model"
	"ride-hailing-api/internal/repository"
	"ride-hailing-api/internal/routing"
	"ride-hailing-api/internal/websocket"
)

// snapTestNavRepo is a minimal covered region repository whose snap projection
// is the raw pin shifted by a fixed offset, so tests can prove persisted snaps
// come from the route outcome rather than echoing raw coordinates.
type snapTestNavRepo struct {
	latOffset float64
	lngOffset float64
	uncovered bool
	routeErr  error

	mu         sync.Mutex
	routeCalls []navRouteCall
}

func (r *snapTestNavRepo) RegisteredRegions() ([]model.RegionRef, error) {
	return []model.RegionRef{{
		RegionID: "cr-sj",
		Level:    "state",
		Default:  true,
		BBox:     [4]float64{-180, -90, 180, 90},
	}}, nil
}

func (r *snapTestNavRepo) snap(lat, lng float64) model.SnapResult {
	projLat := lat + r.latOffset
	projLng := lng + r.lngOffset
	return model.SnapResult{
		VertexID:  1,
		DistanceM: 1,
		Lat:       projLat,
		Lng:       projLng,
		Edge: routing.EdgeSnapResult{
			Valid: true, Lat: projLat, Lng: projLng, EdgeID: 1, Source: 1, Target: 2,
			SourceLat: projLat, SourceLng: projLng, TargetLat: projLat, TargetLng: projLng,
		},
	}
}

func (r *snapTestNavRepo) Snap(lat, lng float64, _, _ string) (model.SnapResult, bool) {
	if r.uncovered {
		return model.SnapResult{}, false
	}
	return r.snap(lat, lng), true
}

func (r *snapTestNavRepo) SnapEdgeWithError(lat, lng float64, datasource, regionID string) (model.SnapResult, bool, error) {
	snap, ok := r.Snap(lat, lng, datasource, regionID)
	return snap, ok, nil
}

func (r *snapTestNavRepo) routeInRegion(fromLat, fromLng, toLat, toLng float64) ([]repository.RouteResult, error) {
	r.mu.Lock()
	r.routeCalls = append(r.routeCalls, navRouteCall{fromLat: fromLat, fromLng: fromLng, toLat: toLat, toLng: toLng})
	r.mu.Unlock()
	if r.routeErr != nil {
		return nil, r.routeErr
	}
	return []repository.RouteResult{
		{NodeSeq: 0, Lat: fromLat, Lng: fromLng},
		{NodeSeq: 1, Lat: toLat, Lng: toLng, AggCost: 1000, DurationS: 90},
	}, nil
}

func (r *snapTestNavRepo) RouteInRegion(_, _ string, fromLat, fromLng, toLat, toLng float64) ([]repository.RouteResult, error) {
	return r.routeInRegion(fromLat, fromLng, toLat, toLng)
}

func (r *snapTestNavRepo) RouteInRegionEdges(_, _ string, from, to routing.EdgeSnapResult) ([]repository.RouteResult, error) {
	return r.routeInRegion(from.Lat, from.Lng, to.Lat, to.Lng)
}

func (r *snapTestNavRepo) calls() []navRouteCall {
	r.mu.Lock()
	defer r.mu.Unlock()
	return append([]navRouteCall(nil), r.routeCalls...)
}

type snapTestRideRepo struct {
	repository.RideRepository
	created    *model.Ride
	createdAt  int
	ride       *model.Ride
	stops      []model.RideStop
	replaceErr error
	stopsErr   error
	replaced   []repository.DestinationChange
}

func (r *snapTestRideRepo) CreateRide(ride *model.Ride) error {
	r.createdAt++
	cp := *ride
	cp.Stops = append([]model.RideStop(nil), ride.Stops...)
	ride.ID = "ride-created"
	cp.ID = ride.ID
	r.created = &cp
	return nil
}

func (r *snapTestRideRepo) CreateEvent(*model.RideEvent) error { return nil }

func (r *snapTestRideRepo) FindByID(id string) (*model.Ride, error) {
	if r.ride == nil || r.ride.ID != id {
		return nil, repository.ErrNotFound
	}
	cp := *r.ride
	return &cp, nil
}

func (r *snapTestRideRepo) FindStopsByRideID(rideID string) ([]model.RideStop, error) {
	if r.stopsErr != nil {
		return nil, r.stopsErr
	}
	return append([]model.RideStop(nil), r.stops...), nil
}

func (r *snapTestRideRepo) ReplaceDestinationWithSnaps(_ context.Context, rideID string, expectedVersion *int64, change repository.DestinationChange) (*model.Ride, error) {
	if r.replaceErr != nil {
		return nil, r.replaceErr
	}
	if r.ride == nil || r.ride.ID != rideID {
		return nil, repository.ErrNotFound
	}
	if expectedVersion != nil && r.ride.Version != *expectedVersion {
		return nil, repository.ErrConflict
	}
	r.replaced = append(r.replaced, change)
	r.ride.DropoffLat = change.Destination.Lat
	r.ride.DropoffLng = change.Destination.Lng
	r.ride.DropoffAddress = change.Destination.Address
	r.ride.PickupSnappedLat = cloneSnapPtr(change.PickupSnappedLat)
	r.ride.PickupSnappedLng = cloneSnapPtr(change.PickupSnappedLng)
	r.ride.DropoffSnappedLat = cloneSnapPtr(change.DropoffSnappedLat)
	r.ride.DropoffSnappedLng = cloneSnapPtr(change.DropoffSnappedLng)
	r.ride.Version++
	cp := *r.ride
	return &cp, nil
}

func assertSnapPair(t *testing.T, label string, lat, lng *float64, wantLat, wantLng float64) {
	t.Helper()
	if lat == nil || lng == nil {
		t.Fatalf("%s snapped pair missing, want (%v,%v)", label, wantLat, wantLng)
	}
	if math.Abs(*lat-wantLat) > 1e-9 || math.Abs(*lng-wantLng) > 1e-9 {
		t.Fatalf("%s snapped pair = (%v,%v), want (%v,%v)", label, *lat, *lng, wantLat, wantLng)
	}
}

func assertNoSnapPair(t *testing.T, label string, lat, lng *float64) {
	t.Helper()
	if lat != nil || lng != nil {
		t.Fatalf("%s snapped pair = (%v,%v), want nil", label, lat, lng)
	}
}

func TestRequestRidePersistsSnappedItineraryFromPricingRoute(t *testing.T) {
	navRepo := &snapTestNavRepo{latOffset: 0.001, lngOffset: 0.002}
	fareSvc := NewFareService(fixedRouteGeo(10), NewNavigationService(navRepo), newFakeFareRepo(), testFareConfig())
	rideRepo := &snapTestRideRepo{}
	svc := NewRideService(rideRepo, nil, websocket.NewHub(), fareSvc)

	stops := []model.RideStop{
		{Sequence: 1, Kind: model.StopKind, Lat: 9.933, Lng: -84.078, Address: "Stop"},
		{Sequence: 2, Kind: model.DestinationKind, Lat: 9.94, Lng: -84.07, Address: "Dropoff"},
	}
	ride, err := svc.RequestRide("rider-1", 9.93, -84.08, 9.94, -84.07,
		"Pickup", "Dropoff", "sedan", "idem-snap", stops, nil, "cash")
	if err != nil {
		t.Fatalf("RequestRide: %v", err)
	}
	if rideRepo.created == nil {
		t.Fatal("CreateRide was not called")
	}
	for label, got := range map[string]*model.Ride{"returned": ride, "persisted": rideRepo.created} {
		assertSnapPair(t, label+" pickup", got.PickupSnappedLat, got.PickupSnappedLng, 9.931, -84.078)
		assertSnapPair(t, label+" dropoff", got.DropoffSnappedLat, got.DropoffSnappedLng, 9.941, -84.068)
		if len(got.Stops) != 2 {
			t.Fatalf("%s stops = %+v, want 2", label, got.Stops)
		}
		assertSnapPair(t, label+" stop1", got.Stops[0].SnappedLat, got.Stops[0].SnappedLng, 9.934, -84.076)
		assertSnapPair(t, label+" destination sentinel", got.Stops[1].SnappedLat, got.Stops[1].SnappedLng, 9.941, -84.068)
	}
}

func TestRequestRideZeroStopPersistsRideSnaps(t *testing.T) {
	navRepo := &snapTestNavRepo{latOffset: 0.001, lngOffset: 0.002}
	fareSvc := NewFareService(fixedRouteGeo(10), NewNavigationService(navRepo), newFakeFareRepo(), testFareConfig())
	rideRepo := &snapTestRideRepo{}
	svc := NewRideService(rideRepo, nil, websocket.NewHub(), fareSvc)

	ride, err := svc.RequestRide("rider-1", 9.93, -84.08, 9.94, -84.07,
		"Pickup", "Dropoff", "sedan", "idem-zero", nil, nil, "cash")
	if err != nil {
		t.Fatalf("RequestRide zero-stop: %v", err)
	}
	assertSnapPair(t, "pickup", ride.PickupSnappedLat, ride.PickupSnappedLng, 9.931, -84.078)
	assertSnapPair(t, "dropoff", ride.DropoffSnappedLat, ride.DropoffSnappedLng, 9.941, -84.068)
}

func TestRequestRideEstimateClearsAllSnappedColumns(t *testing.T) {
	navRepo := &snapTestNavRepo{uncovered: true}
	fareSvc := NewFareService(fixedRouteGeo(10), NewNavigationService(navRepo), newFakeFareRepo(), testFareConfig())
	rideRepo := &snapTestRideRepo{}
	svc := NewRideService(rideRepo, nil, websocket.NewHub(), fareSvc)

	stops := []model.RideStop{
		{Sequence: 1, Kind: model.StopKind, Lat: 9.933, Lng: -84.078},
		{Sequence: 2, Kind: model.DestinationKind, Lat: 9.94, Lng: -84.07},
	}
	ride, err := svc.RequestRide("rider-1", 9.93, -84.08, 9.94, -84.07,
		"Pickup", "Dropoff", "sedan", "idem-estimate", stops, nil, "cash")
	if err != nil {
		t.Fatalf("RequestRide estimate: %v", err)
	}
	assertNoSnapPair(t, "pickup", ride.PickupSnappedLat, ride.PickupSnappedLng)
	assertNoSnapPair(t, "dropoff", ride.DropoffSnappedLat, ride.DropoffSnappedLng)
	for i := range ride.Stops {
		assertNoSnapPair(t, "stop", ride.Stops[i].SnappedLat, ride.Stops[i].SnappedLng)
	}
	if ride.PickupSnappedLat != nil || ride.Stops[0].SnappedLat != nil {
		t.Fatal("estimate itinerary must leave every snapped column NULL")
	}
}

func TestRequestRideSnapFailureFailsClosedBeforeCreate(t *testing.T) {
	navRepo := &snapTestNavRepo{routeErr: errors.New("snap database down")}
	fareSvc := NewFareService(fixedRouteGeo(10), NewNavigationService(navRepo), newFakeFareRepo(), testFareConfig())
	rideRepo := &snapTestRideRepo{}
	svc := NewRideService(rideRepo, nil, websocket.NewHub(), fareSvc)

	_, err := svc.RequestRide("rider-1", 9.93, -84.08, 9.94, -84.07,
		"Pickup", "Dropoff", "sedan", "idem-fail", nil, nil, "cash")
	if err == nil {
		t.Fatal("RequestRide must fail closed when snap/routing fails")
	}
	if rideRepo.createdAt != 0 {
		t.Fatalf("CreateRide called %d times after snap failure, want 0", rideRepo.createdAt)
	}
}

func destinationSnapFixture() (*snapTestRideRepo, *snapTestNavRepo, *model.Ride) {
	ride := &model.Ride{
		ID: "ride-1", RiderID: "rider-1", Status: "pending", Version: 3,
		PickupLat: 9.93, PickupLng: -84.08,
		DropoffLat: 9.94, DropoffLng: -84.07, DropoffAddress: "Old",
	}
	stops := []model.RideStop{
		{ID: "stop-1", RideID: "ride-1", Sequence: 1, Kind: model.StopKind, Lat: 9.933, Lng: -84.078, Address: "Stop"},
		{ID: "dest-1", RideID: "ride-1", Sequence: 2, Kind: model.DestinationKind, Lat: 9.94, Lng: -84.07, Address: "Old"},
	}
	return &snapTestRideRepo{ride: ride, stops: stops}, &snapTestNavRepo{latOffset: 0.001, lngOffset: 0.002}, ride
}

func TestChangeDestinationResnapsWholeItineraryFromStoredRawCoords(t *testing.T) {
	rideRepo, navRepo, _ := destinationSnapFixture()
	fareSvc := NewFareService(nil, NewNavigationService(navRepo), nil, nil)
	svc := NewRideService(rideRepo, nil, websocket.NewHub(), fareSvc)

	dest := model.RideStop{Kind: model.DestinationKind, Lat: 9.95, Lng: -84.06, Address: "New"}
	got, err := svc.ChangeDestinationWithVersion("ride-1", "rider-1", dest, nil)
	if err != nil {
		t.Fatalf("ChangeDestinationWithVersion: %v", err)
	}
	if len(rideRepo.replaced) != 1 {
		t.Fatalf("ReplaceDestinationWithSnaps calls = %d, want 1", len(rideRepo.replaced))
	}
	change := rideRepo.replaced[0]
	assertSnapPair(t, "change pickup", change.PickupSnappedLat, change.PickupSnappedLng, 9.931, -84.078)
	assertSnapPair(t, "change dropoff", change.DropoffSnappedLat, change.DropoffSnappedLng, 9.951, -84.058)
	if len(change.StopSnaps) != 1 || change.StopSnaps[0].Sequence != 1 {
		t.Fatalf("change stop snaps = %+v, want intermediate sequence 1", change.StopSnaps)
	}
	assertSnapPair(t, "change stop", change.StopSnaps[0].SnappedLat, change.StopSnaps[0].SnappedLng, 9.934, -84.076)
	assertSnapPair(t, "returned pickup", got.PickupSnappedLat, got.PickupSnappedLng, 9.931, -84.078)
	assertSnapPair(t, "returned dropoff", got.DropoffSnappedLat, got.DropoffSnappedLng, 9.951, -84.058)
	if got.Version != 4 {
		t.Fatalf("returned version = %d, want 4 (single bump)", got.Version)
	}
	// The destination-change WS payload carries the persisted snap pair.
	info := rideDropoffPlaceInfo(got)
	if info.SnappedLat == nil || info.SnappedLng == nil ||
		math.Abs(*info.SnappedLat-9.951) > 1e-9 || math.Abs(*info.SnappedLng-(-84.058)) > 1e-9 {
		t.Fatalf("dropoff PlaceInfo = %+v, want additive snapped pair", info)
	}
}

func TestChangeDestinationUncoveredClearsAllSnaps(t *testing.T) {
	rideRepo, navRepo, _ := destinationSnapFixture()
	rideRepo.ride.PickupSnappedLat, rideRepo.ride.PickupSnappedLng = floatPtr(1), floatPtr(2)
	rideRepo.ride.DropoffSnappedLat, rideRepo.ride.DropoffSnappedLng = floatPtr(3), floatPtr(4)
	navRepo.uncovered = true
	fareSvc := NewFareService(nil, NewNavigationService(navRepo), nil, nil)
	svc := NewRideService(rideRepo, nil, websocket.NewHub(), fareSvc)

	got, err := svc.ChangeDestinationWithVersion("ride-1", "rider-1",
		model.RideStop{Kind: model.DestinationKind, Lat: 50, Lng: 50}, nil)
	if err != nil {
		t.Fatalf("ChangeDestinationWithVersion uncovered: %v", err)
	}
	change := rideRepo.replaced[0]
	assertNoSnapPair(t, "change pickup", change.PickupSnappedLat, change.PickupSnappedLng)
	assertNoSnapPair(t, "change dropoff", change.DropoffSnappedLat, change.DropoffSnappedLng)
	if len(change.StopSnaps) != 0 {
		t.Fatalf("change stop snaps = %+v, want cleared", change.StopSnaps)
	}
	assertNoSnapPair(t, "returned pickup", got.PickupSnappedLat, got.PickupSnappedLng)
	assertNoSnapPair(t, "returned dropoff", got.DropoffSnappedLat, got.DropoffSnappedLng)
	info := rideDropoffPlaceInfo(got)
	if info.SnappedLat != nil || info.SnappedLng != nil {
		t.Fatalf("dropoff PlaceInfo = %+v, want omitted snaps", info)
	}
}

func TestChangeDestinationSnapFailureFailsClosedWithoutWrite(t *testing.T) {
	rideRepo, navRepo, _ := destinationSnapFixture()
	navRepo.routeErr = errors.New("snap lookup failed")
	fareSvc := NewFareService(nil, NewNavigationService(navRepo), nil, nil)
	svc := NewRideService(rideRepo, nil, websocket.NewHub(), fareSvc)

	_, err := svc.ChangeDestinationWithVersion("ride-1", "rider-1",
		model.RideStop{Kind: model.DestinationKind, Lat: 9.95, Lng: -84.06}, nil)
	if err == nil {
		t.Fatal("ChangeDestination must fail closed on snap failure")
	}
	if errors.Is(err, ErrDestinationLocked) {
		t.Fatalf("snap failure misreported as client conflict: %v", err)
	}
	if len(rideRepo.replaced) != 0 {
		t.Fatalf("destination written %d times after snap failure, want 0", len(rideRepo.replaced))
	}
}

func TestChangeDestinationDBFailurePropagates(t *testing.T) {
	rideRepo, navRepo, _ := destinationSnapFixture()
	rideRepo.replaceErr = errors.New("db write failed")
	fareSvc := NewFareService(nil, NewNavigationService(navRepo), nil, nil)
	svc := NewRideService(rideRepo, nil, websocket.NewHub(), fareSvc)

	_, err := svc.ChangeDestinationWithVersion("ride-1", "rider-1",
		model.RideStop{Kind: model.DestinationKind, Lat: 9.95, Lng: -84.06}, nil)
	if err == nil {
		t.Fatal("ChangeDestination must propagate DB write failures")
	}
}

func TestEvaluateArrivalUsesSnappedPickupWhenValidElseRaw(t *testing.T) {
	t.Run("snapped pickup gates arrival and nearby distance", func(t *testing.T) {
		repo := acceptedArrivalRide()
		// Raw pickup is at 0 m; snapped pickup is ~250 m north of it.
		snapLat, snapLng := atMetres(250)
		repo.ride.PickupSnappedLat, repo.ride.PickupSnappedLng = floatPtr(snapLat), floatPtr(snapLng)
		svc := newArrivalService(repo)

		// 60 m from raw but ~190 m from snapped: nearby, not arrived.
		lat, lng := atMetres(60)
		near, d := svc.EvaluateArrival(repo.ride, "driver-1", lat, lng)
		if !near {
			t.Fatal("fix 190 m from snapped pickup should be near")
		}
		if d < 185 || d > 195 {
			t.Fatalf("distance to snapped pickup = %.1f m, want ~190 m", d)
		}
		if got := repo.updates(); len(got) != 0 {
			t.Fatalf("arrival used raw pickup instead of snapped pickup: updates=%v", got)
		}

		// ~30 m from snapped pickup: inside the 80 m arrive gate.
		lat, lng = atMetres(280)
		near, d = svc.EvaluateArrival(repo.ride, "driver-1", lat, lng)
		if !near || d > 35 {
			t.Fatalf("fix 30 m from snapped pickup returned near=%v d=%.1f, want near within arrive gate", near, d)
		}
		if got := repo.updates(); len(got) != 1 || got[0] != "driver_arrived" {
			t.Fatalf("status updates = %v, want [driver_arrived]", got)
		}
	})

	t.Run("invalid snapped pair falls back to raw pickup", func(t *testing.T) {
		repo := acceptedArrivalRide()
		repo.ride.PickupSnappedLat = floatPtr(91)
		repo.ride.PickupSnappedLng = floatPtr(0)
		svc := newArrivalService(repo)

		lat, lng := atMetres(60)
		near, d := svc.EvaluateArrival(repo.ride, "driver-1", lat, lng)
		if !near || d < 55 || d > 65 {
			t.Fatalf("raw fallback returned near=%v d=%.1f, want ~60 m arrive", near, d)
		}
		if got := repo.updates(); len(got) != 1 || got[0] != "driver_arrived" {
			t.Fatalf("status updates = %v, want [driver_arrived] via raw fallback", got)
		}
	})
}

func TestEvaluateArrivalAtAcceptUsesSnappedPickup(t *testing.T) {
	repo := acceptedArrivalRide()
	snapLat, snapLng := atMetres(250)
	repo.ride.PickupSnappedLat, repo.ride.PickupSnappedLng = floatPtr(snapLat), floatPtr(snapLng)
	svc := newArrivalService(repo)

	lat, lng := atMetres(60) // ~190 m from snapped
	if svc.EvaluateArrivalAtAccept(repo.ride, "driver-1", lat, lng) {
		t.Fatal("accept-time arrival must evaluate snapped pickup, not raw")
	}
	if got := repo.updates(); len(got) != 0 {
		t.Fatalf("status updates = %v, want none", got)
	}
	lat, lng = atMetres(280) // ~30 m from snapped
	if !svc.EvaluateArrivalAtAccept(repo.ride, "driver-1", lat, lng) {
		t.Fatal("accept-time arrival inside snapped gate should advance")
	}
	if got := repo.updates(); len(got) != 1 || got[0] != "driver_arrived" {
		t.Fatalf("status updates = %v, want [driver_arrived]", got)
	}
}

func TestOfferSnapshotRoutesUseSnappedPickupAndRawLabel(t *testing.T) {
	navRepo := &snapTestNavRepo{}
	labeler := areaLabelerFunc(func(lat, lng float64) (string, error) {
		if math.Abs(lat-9.93) < 1e-9 && math.Abs(lng-(-84.08)) < 1e-9 {
			return "Raw Area", nil
		}
		return "Other", nil
	})
	builder := NewOfferSnapshotBuilder(NewNavigationService(navRepo), labeler)
	ride := snapshotTestRide()
	ride.PickupSnappedLat, ride.PickupSnappedLng = floatPtr(9.931), floatPtr(-84.081)
	ride.DropoffSnappedLat, ride.DropoffSnappedLng = floatPtr(9.951), floatPtr(-84.051)
	stops := []model.RideStop{{Sequence: 1, Kind: model.DestinationKind, Lat: ride.DropoffLat, Lng: ride.DropoffLng}}
	base := builder.BuildBase(ride, stops, true, 0)
	if math.Abs(base.PickupLat-9.931) > 1e-9 || math.Abs(base.PickupLng-(-84.081)) > 1e-9 {
		t.Fatalf("base route pickup = (%v,%v), want snapped pickup", base.PickupLat, base.PickupLng)
	}
	if base.PickupAreaLabel != "Raw Area" {
		t.Fatalf("pickup area label = %q, want label computed from raw pickup", base.PickupAreaLabel)
	}
	candidate := &model.NearbyDriverResult{DriverID: "driver-a", Lat: 9.90, Lng: -84.10}
	builder.Build(base, candidate, time.Now(), 30*time.Second)
	calls := navRepo.calls()
	if len(calls) == 0 {
		t.Fatal("expected route calls for trip and candidate pickup")
	}
	foundPickupTarget := false
	for _, call := range calls {
		if math.Abs(call.toLat-9.931) < 1e-9 && math.Abs(call.toLng-(-84.081)) < 1e-9 {
			foundPickupTarget = true
		}
	}
	if !foundPickupTarget {
		t.Fatalf("route calls = %+v, want a leg targeting the snapped pickup (9.931,-84.081)", calls)
	}
}

func TestDispatchAcceptRideUpdatedCarriesSnappedPlaceInfoAndETATarget(t *testing.T) {
	const rideID = "ride-snap-accept"
	template := &model.Ride{
		ID: rideID, RiderID: "rider-1", Status: "pending", Version: 4,
		PickupLat: 9.93, PickupLng: -84.08, PickupAddress: "P",
		DropoffLat: 9.94, DropoffLng: -84.07, DropoffAddress: "D",
		PickupSnappedLat: floatPtr(9.931), PickupSnappedLng: floatPtr(-84.081),
		DropoffSnappedLat: floatPtr(9.941), DropoffSnappedLng: floatPtr(-84.071),
	}
	rideRepo := &fakeRideRepo{ride: template}
	hub := newFakeHub()
	geo := &fakeGeoRepo{location: &model.NearbyDriverResult{Lat: 9.90, Lng: -84.10, AgeS: 1}}
	navRepo := &snapTestNavRepo{}
	svc := NewDispatchService(rideRepo, geo, snapDispatchUserRepo{}, hub, NewNavigationService(navRepo))
	if err := svc.acceptRide(rideID, "driver-a"); err != nil {
		t.Fatalf("acceptRide: %v", err)
	}
	var accepted *websocket.RideUpdateData
	hub.mu.Lock()
	for _, msg := range hub.sent {
		if msg.Type != "ride.updated" {
			continue
		}
		if data, ok := msg.Data.(websocket.RideUpdateData); ok && data.Status == "accepted" {
			cp := data
			accepted = &cp
		}
	}
	hub.mu.Unlock()
	if accepted == nil {
		t.Fatal("accept did not emit ride.updated accepted")
	}
	if accepted.Version != 5 {
		t.Fatalf("accepted version = %d, want 5 (authoritative accepted row)", accepted.Version)
	}
	if accepted.Pickup == nil || accepted.Pickup.SnappedLat == nil || accepted.Pickup.SnappedLng == nil ||
		math.Abs(*accepted.Pickup.SnappedLat-9.931) > 1e-9 || math.Abs(*accepted.Pickup.SnappedLng-(-84.081)) > 1e-9 {
		t.Fatalf("accepted pickup PlaceInfo = %+v, want snapped pair", accepted.Pickup)
	}
	if accepted.Dropoff == nil || accepted.Dropoff.SnappedLat == nil || accepted.Dropoff.SnappedLng == nil ||
		math.Abs(*accepted.Dropoff.SnappedLat-9.941) > 1e-9 || math.Abs(*accepted.Dropoff.SnappedLng-(-84.071)) > 1e-9 {
		t.Fatalf("accepted dropoff PlaceInfo = %+v, want snapped pair", accepted.Dropoff)
	}
	calls := navRepo.calls()
	if len(calls) == 0 {
		t.Fatal("accept did not compute an ETA route")
	}
	last := calls[len(calls)-1]
	if math.Abs(last.toLat-9.931) > 1e-9 || math.Abs(last.toLng-(-84.081)) > 1e-9 {
		t.Fatalf("accept ETA route target = (%.6f,%.6f), want snapped pickup (9.931,-84.081)", last.toLat, last.toLng)
	}
}

type snapDispatchUserRepo struct{ repository.UserRepository }

func (snapDispatchUserRepo) FindDriverByID(id string) (*model.Driver, error) {
	return &model.Driver{UserID: id, FirstName: "Driver"}, nil
}

func TestCancelledMessageCarriesAuthoritativeRideVersion(t *testing.T) {
	msg := cancelledMessage(&model.Ride{ID: "ride-cancel-version", Version: 6}, "rider")
	if msg.Type != "ride.updated" {
		t.Fatalf("message type = %q, want ride.updated", msg.Type)
	}
	data, ok := msg.Data.(websocket.RideUpdateData)
	if !ok {
		t.Fatalf("message data type = %T, want websocket.RideUpdateData", msg.Data)
	}
	if data.Version != 6 {
		t.Fatalf("cancelled frame version = %d, want 6", data.Version)
	}
	if data.Status != "cancelled" || data.CancelledBy != "rider" {
		t.Fatalf("cancelled frame fields changed: %+v", data)
	}
}

func TestPlaceInfoHelpersOmitInvalidOrAbsentSnaps(t *testing.T) {
	ride := &model.Ride{
		PickupLat: 1, PickupLng: 1, PickupAddress: "P",
		DropoffLat: 2, DropoffLng: 2, DropoffAddress: "D",
	}
	if info := ridePickupPlaceInfo(ride); info.SnappedLat != nil || info.SnappedLng != nil {
		t.Fatalf("absent pickup snaps leaked: %+v", info)
	}
	ride.PickupSnappedLat, ride.PickupSnappedLng = floatPtr(91), floatPtr(1)
	if info := ridePickupPlaceInfo(ride); info.SnappedLat != nil || info.SnappedLng != nil {
		t.Fatalf("out-of-range pickup snaps leaked: %+v", info)
	}
	ride.DropoffSnappedLat, ride.DropoffSnappedLng = floatPtr(2.001), floatPtr(2.002)
	info := rideDropoffPlaceInfo(ride)
	if info.SnappedLat == nil || info.SnappedLng == nil ||
		*info.SnappedLat != 2.001 || *info.SnappedLng != 2.002 {
		t.Fatalf("valid dropoff snaps missing: %+v", info)
	}
}
