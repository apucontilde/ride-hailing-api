package service

import (
	"errors"
	"log"
	"math"

	"ride-hailing-api/internal/config"
	"ride-hailing-api/internal/model"
	"ride-hailing-api/internal/repository"
	"ride-hailing-api/internal/service/push"
)

// Proximity arrival geofence — api_plans/STATUS.md [arrival].
//
// The service owns the proximity evaluation on the geo driver-location hot
// path. For the caller's active ride while it is status "accepted" it:
//
//   - measures the straight-line (haversine) distance from the fix to the
//     ride's pickup;
//   - advances accepted -> driver_arrived via the EXISTING state machine when
//     the fix is inside the arrive radius (server-authoritative, actor
//     "system"); and
//   - reports the additive nearby fields the handler puts on driver.location.
//
// It never returns an error: a geofence failure (a failed transition, a lost
// race) is logged and swallowed so it can never fail the location update.

// nearState is the process-local per-ride nearby bookkeeping (plan §3 D9).
//
// It is deliberately in-memory and single-pod: a server restart re-arms the
// flag (one duplicate ride.nearby push is possible), and with multiple pods each
// pod may push once. Both are harmless UX duplicates; arrival itself is
// idempotent in the database (the state machine rejects driver_arrived ->
// driver_arrived), so this state never decides a status. The durable multi-pod
// variant is the plan's D10 follow-up, not taken here.
type nearState struct {
	lastLat, lastLng float64
	haveLast         bool
	nearFired        bool
}

// SetArrivalGeofence installs the geofence radius configuration and the
// global-only FEATURE_ARRIVAL_GEOFENCE_ENABLED switch captured at wiring time.
// It is a separate seam from the constructor so existing NewRideService call
// sites keep compiling. enabled=false is the documented "off" mode: no
// automatic accepted->driver_arrived advance and the legacy driver.location
// shape. Called once at wiring time (router.SetupWithRepos).
func (s *RideService) SetArrivalGeofence(cfg config.ArrivalGeofence, enabled bool) {
	s.arrival = cfg
	s.arrivalEnabled = enabled
}

// EvaluateArrival observes one accepted-phase fix for the caller's ride. It may
// advance the ride to driver_arrived (server-authoritative) and fire the
// backgrounded nearby push on the first crossing. It never returns an error: a
// geofence failure must not fail the location update. It returns the proximity
// fields for the driver.location event.
//
// No evaluation happens when the feature flag is off, the caller is not the
// ride's driver, or the ride is not "accepted". On a ride that has left
// "accepted" the nearby bookkeeping is dropped and the fields go back to their
// legacy (absent) shape.
func (s *RideService) EvaluateArrival(ride *model.Ride, driverID string, lat, lng float64) (nearPickup bool, distanceToPickupM float64) {
	if s == nil || ride == nil || !s.arrivalEnabled {
		return false, 0
	}
	// Defensive ownership re-check: FindCurrentRideByDriver already scopes the
	// query to this driver, but a ride whose driver is somebody else must never
	// advance or notify.
	if ride.DriverID == nil || *ride.DriverID != driverID {
		return false, 0
	}

	// The proximity fields and the state advance exist only while accepted.
	// Once the ride moves on, forget the nearby bookkeeping and report nothing.
	// While in_progress the live fix drives the stop-progress geofence assist
	// instead (same global flag/tuning; the driver.location shape stays legacy).
	if ride.Status != "accepted" {
		if ride.Status == "in_progress" {
			// The fix is the live PUT just upserted, so its age is 0.
			s.evaluateStopProgress(ride, driverID, lat, lng, 0)
		}
		s.forgetNearState(ride.ID)
		return false, 0
	}

	// Arrival/near-pickup geofence uses the persisted snapped pickup when valid,
	// falling back to the raw pickup only when no snapped pickup exists.
	pickupLat, pickupLng := ride.EffectivePickup()
	d := HaversineMeters(lat, lng, pickupLat, pickupLng)

	// Arrive gate. Deliberately evaluated BEFORE the min-move nearby debounce:
	// a slow creep from 82 m to 77 m in sub-MIN_MOVE steps must still fire
	// arrival (plan §3 D3).
	if s.advanceArrivalIfWithinRadius(ride, driverID, d) {
		s.forgetNearState(ride.ID)
		return true, d
	}

	return s.evaluateNearby(ride, lat, lng, d), d
}

// EvaluateArrivalAtAccept is the arrive-only accept-time entry point
// (api_plans/STATUS.md [arrival] D4=A). It advances
// accepted -> driver_arrived through the same shared AdvanceStatus CAS when
// the accept-time fix is inside the arrive radius. It never runs the nearby
// branch, fires ride.nearby, or mutates nearby hysteresis state (including
// forgetNearState), and freshness is the caller's responsibility (dispatch
// checks the SQL-side AgeS before calling). A failed or lost-race transition
// is logged and swallowed, exactly like EvaluateArrival, so it can never fail
// the accept.
func (s *RideService) EvaluateArrivalAtAccept(ride *model.Ride, driverID string, lat, lng float64) bool {
	if s == nil || ride == nil || !s.arrivalEnabled {
		return false
	}
	if ride.DriverID == nil || *ride.DriverID != driverID {
		return false
	}
	if ride.Status != "accepted" {
		return false
	}

	pickupLat, pickupLng := ride.EffectivePickup()
	d := HaversineMeters(lat, lng, pickupLat, pickupLng)
	return s.advanceArrivalIfWithinRadius(ride, driverID, d)
}

// advanceArrivalIfWithinRadius is the shared arrive gate. It deliberately does
// not touch the nearby nearStates map: the live EvaluateArrival path forgets
// that bookkeeping itself after a successful gate, while the accept-time
// arrive-only path must leave it untouched (D4=A).
func (s *RideService) advanceArrivalIfWithinRadius(ride *model.Ride, driverID string, distanceM float64) bool {
	arrive := s.arriveRadiusM()
	if arrive <= 0 || distanceM > arrive {
		return false
	}
	if _, err := s.AdvanceStatus(ride.ID, "driver_arrived", "system", driverID); err != nil {
		// A failed or lost-race transition never fails the location update or
		// the accept: log and swallow.
		log.Printf("ride %s: proximity arrival transition failed: %v", ride.ID, err)
	}
	return true
}

// arriveRadiusM applies the ARRIVE <= NEARBY rule: a misconfigured ARRIVE >
// NEARBY is clamped to NEARBY and logged once. A non-positive radius disables
// that leg (fail-closed: never fires).
func (s *RideService) arriveRadiusM() float64 {
	arrive := s.arrival.ArriveRadiusM
	nearby := s.arrival.NearbyRadiusM
	if arrive > nearby {
		s.arrivalClampOnce.Do(func() {
			log.Printf("geofence: GEOFENCE_ARRIVE_RADIUS_M (%g) > GEOFENCE_NEARBY_RADIUS_M (%g); clamping ARRIVE to NEARBY", arrive, nearby)
		})
		arrive = nearby
	}
	return arrive
}

// evaluateNearby runs the nearby hysteresis and fires the one-per-crossing
// backgrounded push. It returns whether the fix is currently "near". A
// non-positive nearby radius disables the leg (fail-closed).
func (s *RideService) evaluateNearby(ride *model.Ride, lat, lng, d float64) bool {
	nearby := s.arrival.NearbyRadiusM
	if nearby <= 0 {
		return false
	}

	s.nearMu.Lock()
	if s.nearStates == nil {
		s.nearStates = make(map[string]*nearState)
	}
	st := s.nearStates[ride.ID]
	if st == nil {
		st = &nearState{}
		s.nearStates[ride.ID] = st
	}

	// MIN_MOVE suppresses the nearby-crossing bookkeeping (but never the arrive
	// gate above): a stationary receiver wobbling must not re-arm or flicker the
	// flag. The current flag is reported unchanged.
	if st.haveLast && s.arrival.MinMoveM > 0 &&
		HaversineMeters(st.lastLat, st.lastLng, lat, lng) < s.arrival.MinMoveM {
		near := st.nearFired
		s.nearMu.Unlock()
		return near
	}
	st.lastLat, st.lastLng, st.haveLast = lat, lng, true

	crossed := false
	if st.nearFired {
		// Re-arm only once clear of the hysteresis band.
		if d > nearby+s.arrival.HysteresisM {
			st.nearFired = false
		}
	} else if d <= nearby {
		st.nearFired = true
		crossed = true
	}
	near := st.nearFired
	s.nearMu.Unlock()

	if crossed {
		s.notifyOffline(ride.RiderID, nearbyPushMessage(ride.ID))
	}
	return near
}

// forgetNearState drops the bookkeeping once a ride leaves accepted.
func (s *RideService) forgetNearState(rideID string) {
	s.nearMu.Lock()
	delete(s.nearStates, rideID)
	s.nearMu.Unlock()
}

// nearbyPushMessage is the canonical backgrounded nearby push (plan §2.4).
// status stays "accepted": nearby is an advisory signal and must never announce
// a status the database does not hold.
func nearbyPushMessage(rideID string) push.Message {
	return push.Message{
		Title: "Driver nearby",
		Body:  "Your driver is almost at the pickup point.",
		Data: map[string]string{
			"type":        "ride.nearby",
			"status":      "accepted",
			"ride_id":     rideID,
			"near_pickup": "true",
		},
	}
}

// stopProgressState caches the next pending stop and the last fix per ride so
// the geofence assist can debounce sub-MinMoveM GPS jitter without re-reading
// the itinerary on every stationary tick. The arrive gate is evaluated before
// the debounce, just like the pickup arrival gate, so a slow creep into range
// still passes the stop.
type stopProgressState struct {
	lastLat, lastLng float64
	haveLast         bool
	nextSeq          int
	nextLat, nextLng float64
	haveNext         bool
}

func (s *RideService) clearStopProgressState(rideID string) {
	s.stopMu.Lock()
	delete(s.stopProgressStates, rideID)
	s.stopMu.Unlock()
}

// evaluateStoredStopProgress runs the stop-progress assist once after a ride
// enters in_progress, using the driver's last stored fix and the SQL-side
// AgeS fresh-fix gate (GEOFENCE_ACCEPT_FIX_MAX_AGE_S). Missing/stale/far fixes
// leave every stop pending; no device fix is ever required.
func (s *RideService) evaluateStoredStopProgress(ride *model.Ride) {
	if s == nil || ride == nil || !s.arrivalEnabled || s.geoRepo == nil || s.rideRepo == nil {
		return
	}
	if s.stopProgressFixMaxAgeS <= 0 {
		return
	}
	if ride.DriverID == nil || *ride.DriverID == "" {
		return
	}
	loc, err := s.geoRepo.GetDriverLocation(*ride.DriverID)
	if err != nil {
		// No stored fix (or an outage) never fails the start transition.
		if !errors.Is(err, repository.ErrNotFound) {
			log.Printf("ride %s: stop progress stored-fix lookup failed: %v", ride.ID, err)
		}
		return
	}
	if loc == nil || loc.AgeS < 0 || loc.AgeS > s.stopProgressFixMaxAgeS {
		return
	}
	s.evaluateStopProgress(ride, *ride.DriverID, loc.Lat, loc.Lng, loc.AgeS)
}

// evaluateStopProgress auto-passes the next pending intermediate stop when the
// driver fix is inside the arrival gate radius and fresh (fixAgeS within the
// shared fresh-fix bound; <= 0 max-age disables the assist fail-closed). It
// returns true only when a stop transitioned in this call. The manual pass
// endpoint always remains the authority/fallback (no fix required).
func (s *RideService) evaluateStopProgress(ride *model.Ride, driverID string, lat, lng, fixAgeS float64) bool {
	if s == nil || ride == nil || !s.arrivalEnabled || s.rideRepo == nil {
		return false
	}
	if ride.Status != "in_progress" || ride.DriverID == nil || *ride.DriverID != driverID {
		return false
	}
	if s.stopProgressFixMaxAgeS <= 0 || fixAgeS < 0 || fixAgeS > s.stopProgressFixMaxAgeS || fixAgeS != fixAgeS {
		return false
	}
	if math.IsNaN(lat) || math.IsInf(lat, 0) || math.IsNaN(lng) || math.IsInf(lng, 0) ||
		lat < -90 || lat > 90 || lng < -180 || lng > 180 {
		return false
	}
	arrive := s.arriveRadiusM()
	if arrive <= 0 {
		return false
	}
	stopRepo, ok := s.rideRepo.(repository.StopProgressRepository)
	if !ok {
		return false
	}

	nextSeq, nextLat, nextLng, useCached := s.cachedStopProgress(ride.ID, lat, lng)
	if !useCached {
		stops, err := s.rideRepo.FindStopsByRideID(ride.ID)
		if err != nil {
			log.Printf("ride %s: stop progress assist could not load stops: %v", ride.ID, err)
			return false
		}
		found := false
		for _, stop := range stops {
			if stop.Kind == model.StopKind && stop.Status != model.RideStopStatusPassed {
				// Measure against the persisted snapped stop when valid (falling
				// back to raw), matching pickup EffectivePickup behavior. The
				// stop row/labels stay raw; only the geofence anchor uses the snap.
				nextSeq = stop.Sequence
				nextLat, nextLng = stop.EffectivePoint()
				found = true
				break
			}
		}
		s.stopMu.Lock()
		if s.stopProgressStates == nil {
			s.stopProgressStates = make(map[string]*stopProgressState)
		}
		st := s.stopProgressStates[ride.ID]
		if st == nil {
			st = &stopProgressState{}
			s.stopProgressStates[ride.ID] = st
		}
		st.lastLat, st.lastLng, st.haveLast = lat, lng, true
		if found {
			st.nextSeq, st.nextLat, st.nextLng, st.haveNext = nextSeq, nextLat, nextLng, true
		} else {
			st.haveNext = false
		}
		s.stopMu.Unlock()
		if !found {
			return false
		}
	}

	if HaversineMeters(lat, lng, nextLat, nextLng) > arrive {
		return false
	}
	stop, changed, err := stopRepo.PassRideStop(ride.ID, nextSeq)
	if err != nil {
		if !errors.Is(err, repository.ErrConflict) && !errors.Is(err, repository.ErrNotFound) {
			log.Printf("ride %s: stop progress assist failed to pass stop %d: %v", ride.ID, nextSeq, err)
		}
		s.clearStopProgressState(ride.ID)
		return false
	}
	s.clearStopProgressState(ride.ID)
	if changed {
		s.broadcastStopProgress(ride, stop)
	}
	return changed
}

// cachedStopProgress returns the cached next pending stop when the fix is
// within the MinMoveM debounce of the previous fix. Returning useCached=false
// reloads the itinerary and refreshes the cache.
func (s *RideService) cachedStopProgress(rideID string, lat, lng float64) (seq int, stopLat, stopLng float64, useCached bool) {
	s.stopMu.Lock()
	defer s.stopMu.Unlock()
	st := s.stopProgressStates[rideID]
	if st == nil || !st.haveNext {
		return 0, 0, 0, false
	}
	if st.haveLast && s.arrival.MinMoveM > 0 &&
		HaversineMeters(st.lastLat, st.lastLng, lat, lng) < s.arrival.MinMoveM {
		return st.nextSeq, st.nextLat, st.nextLng, true
	}
	return 0, 0, 0, false
}
