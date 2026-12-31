package service

import (
	"context"
	"fmt"
	"sort"

	"ride-hailing-api/internal/model"
	"ride-hailing-api/internal/repository"
	"ride-hailing-api/internal/websocket"
)

// Road-edge snapped coordinate persistence helpers
// (api_plans/STATUS.md [routing]). Route/price/create
// share ONE RouteInfo -> FareEstimate.SnappedWaypoints outcome; persistence is
// all-or-nothing across the whole itinerary (covered, non-estimate,
// single-region) and clears every snapped column otherwise.

func cloneSnapPtr(v *float64) *float64 {
	if v == nil {
		return nil
	}
	cp := *v
	return &cp
}

func snappedWaypointPair(wp WaypointSnap) (*float64, *float64, bool) {
	if !model.ValidSnappedPair(wp.SnappedLat, wp.SnappedLng) {
		return nil, nil, false
	}
	return cloneSnapPtr(wp.SnappedLat), cloneSnapPtr(wp.SnappedLng), true
}

// clearRideSnaps clears every persisted snapped coordinate on the in-memory
// ride and its stops (the all-or-nothing "no snaps" outcome).
func clearRideSnaps(ride *model.Ride) {
	if ride == nil {
		return
	}
	ride.PickupSnappedLat, ride.PickupSnappedLng = nil, nil
	ride.DropoffSnappedLat, ride.DropoffSnappedLng = nil, nil
	for i := range ride.Stops {
		ride.Stops[i].SnappedLat, ride.Stops[i].SnappedLng = nil, nil
	}
}

// applyCreateSnaps maps the booked itinerary's snapped waypoint outcome onto
// the ride + stops. Order: [pickup, intermediate stops in ride.Stops order,
// dropoff]. The destination sentinel mirrors the dropoff snapped pair. Any
// estimate, missing waypoint or invalid pair clears every snapped column.
func applyCreateSnaps(ride *model.Ride, snaps []WaypointSnap, covered bool) {
	if ride == nil {
		return
	}
	clearRideSnaps(ride)
	if !covered {
		return
	}
	intermediateCount := 0
	for _, stop := range ride.Stops {
		if stop.Kind != model.DestinationKind {
			intermediateCount++
		}
	}
	// Waypoints are always [pickup, intermediate stops..., dropoff] even when
	// the ride has no stops slice at all (zero-stop direct service path).
	if len(snaps) != intermediateCount+2 {
		return
	}
	pairs := make([][2]*float64, len(snaps))
	for i, wp := range snaps {
		lat, lng, ok := snappedWaypointPair(wp)
		if !ok {
			return
		}
		pairs[i] = [2]*float64{lat, lng}
	}
	last := len(pairs) - 1
	ride.PickupSnappedLat, ride.PickupSnappedLng = pairs[0][0], pairs[0][1]
	ride.DropoffSnappedLat, ride.DropoffSnappedLng = pairs[last][0], pairs[last][1]
	wpIdx := 1
	for i := range ride.Stops {
		var pair [2]*float64
		if ride.Stops[i].Kind == model.DestinationKind {
			pair = pairs[last]
		} else {
			pair = pairs[wpIdx]
			wpIdx++
		}
		ride.Stops[i].SnappedLat, ride.Stops[i].SnappedLng = cloneSnapPtr(pair[0]), cloneSnapPtr(pair[1])
	}
}

// destinationSnapChange computes the whole-itinerary snapped outcome for a
// destination change from the ride's stored RAW coords (pickup + ordered
// intermediate stops) and the new raw destination. It uses the same
// NavigationService route composition as quote/create. A navigation error
// propagates (fail closed 500); an estimate/uncovered/mixed route or a missing
// snap returns an empty (clear-all) outcome.
func (s *RideService) destinationSnapChange(ride *model.Ride, stops []model.RideStop, dest model.RideStop) (repository.DestinationChange, error) {
	change := repository.DestinationChange{Destination: dest}
	if s == nil || s.navSvc == nil || ride == nil {
		return change, nil
	}
	intermediate := make([]model.RideStop, 0, len(stops))
	for _, stop := range stops {
		if stop.Kind == model.DestinationKind {
			continue
		}
		intermediate = append(intermediate, stop)
	}
	sort.SliceStable(intermediate, func(i, j int) bool {
		return intermediate[i].Sequence < intermediate[j].Sequence
	})

	waypoints := make([]model.LatLng, 0, len(intermediate)+2)
	waypoints = append(waypoints, model.LatLng{Lat: ride.PickupLat, Lng: ride.PickupLng})
	for _, stop := range intermediate {
		waypoints = append(waypoints, model.LatLng{Lat: stop.Lat, Lng: stop.Lng})
	}
	waypoints = append(waypoints, model.LatLng{Lat: dest.Lat, Lng: dest.Lng})

	route, err := s.navSvc.GetItineraryRouteContext(context.Background(), waypoints)
	if err != nil {
		return change, fmt.Errorf("snap destination itinerary: %w", err)
	}
	if route == nil || route.IsEstimate || len(route.SnappedWaypoints) != len(waypoints) {
		return change, nil
	}
	pairs := make([][2]*float64, len(route.SnappedWaypoints))
	for i, wp := range route.SnappedWaypoints {
		lat, lng, ok := snappedWaypointPair(wp)
		if !ok {
			return change, nil
		}
		pairs[i] = [2]*float64{lat, lng}
	}
	last := len(pairs) - 1
	change.PickupSnappedLat, change.PickupSnappedLng = pairs[0][0], pairs[0][1]
	change.DropoffSnappedLat, change.DropoffSnappedLng = pairs[last][0], pairs[last][1]
	change.StopSnaps = make([]repository.RideStopSnap, 0, len(intermediate))
	for i, stop := range intermediate {
		change.StopSnaps = append(change.StopSnaps, repository.RideStopSnap{
			Sequence:   stop.Sequence,
			SnappedLat: pairs[i+1][0],
			SnappedLng: pairs[i+1][1],
		})
	}
	return change, nil
}

// applyDestinationSnapChangeToRide mirrors the persisted snap outcome on the
// returned in-memory ride when the repository capability accepted it.
func applyDestinationSnapChangeToRide(ride *model.Ride, change repository.DestinationChange) {
	if ride == nil {
		return
	}
	ride.PickupSnappedLat = cloneSnapPtr(change.PickupSnappedLat)
	ride.PickupSnappedLng = cloneSnapPtr(change.PickupSnappedLng)
	ride.DropoffSnappedLat = cloneSnapPtr(change.DropoffSnappedLat)
	ride.DropoffSnappedLng = cloneSnapPtr(change.DropoffSnappedLng)
}

// placeInfoWithSnap builds a ride.updated PlaceInfo with additive optional
// snapped coordinates when the persisted pair is valid; absent otherwise.
func placeInfoWithSnap(lat, lng float64, address string, snappedLat, snappedLng *float64) *websocket.PlaceInfo {
	info := &websocket.PlaceInfo{Lat: lat, Lng: lng, Address: address}
	if model.ValidSnappedPair(snappedLat, snappedLng) {
		info.SnappedLat = cloneSnapPtr(snappedLat)
		info.SnappedLng = cloneSnapPtr(snappedLng)
	}
	return info
}

func ridePickupPlaceInfo(ride *model.Ride) *websocket.PlaceInfo {
	if ride == nil {
		return nil
	}
	return placeInfoWithSnap(ride.PickupLat, ride.PickupLng, ride.PickupAddress,
		ride.PickupSnappedLat, ride.PickupSnappedLng)
}

func rideDropoffPlaceInfo(ride *model.Ride) *websocket.PlaceInfo {
	if ride == nil {
		return nil
	}
	return placeInfoWithSnap(ride.DropoffLat, ride.DropoffLng, ride.DropoffAddress,
		ride.DropoffSnappedLat, ride.DropoffSnappedLng)
}
