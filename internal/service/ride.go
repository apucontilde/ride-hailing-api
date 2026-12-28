package service

import (
	"errors"
	"fmt"
	"log"
	"math"
	"strings"
	"sync"
	"time"

	"ride-hailing-api/internal/config"
	"ride-hailing-api/internal/model"
	"ride-hailing-api/internal/repository"
	"ride-hailing-api/internal/service/push"
	"ride-hailing-api/internal/websocket"
)

// PushNotifier is the backgrounded-notification seam. It returns nothing on
// purpose: a push is ancillary and must never be able to fail (or delay the
// return of) a ride transition. *push.Service implements it.
type PushNotifier interface {
	NotifyUser(userID string, msg push.Message)
}

type RideService struct {
	rideRepo    repository.RideRepository
	userRepo    repository.UserRepository
	hub         *websocket.Hub
	fareService *FareService
	push        PushNotifier

	// Earnings ledger (api_plans/[payout]_driver_earnings_and_withdraw.md).
	// A completed ride credits the driver's ledger ONCE, net of the payout
	// commission. Unlike ride_events this is NOT best-effort: a failed credit
	// fails the completion request with a 5xx (a failed money write never
	// answers success). nil disables the credit (legacy wiring / db-less
	// harnesses that do not inject the ledger).
	earnings             repository.EarningsRepository
	payoutCommissionRate float64

	// Rider payment lifecycle (api_plans/[payments]_ride_payment_lifecycle.md).
	// paymentMethods validates ownership of a rider-supplied payment method id;
	// paymentProcessor is the optional external-charge seam. nil means "no
	// provider configured" (the honest POC default): no charge is attempted and
	// a ride remains payment_status=pending rather than fabricating a success.
	paymentMethods   repository.PaymentMethodRepository
	paymentProcessor PaymentProcessor

	// Proximity arrival geofence (api_plans/[arrival]_proximity_arrival_geofence.md).
	// arrival is the config; the zero value (Enabled=false) is "off". The nearby
	// map is process-local and mutex-guarded (plan §3 D9): stage 1 is single-pod,
	// arrival itself is DB-idempotent through the state machine.
	arrival          config.ArrivalGeofence
	arrivalClampOnce sync.Once
	nearMu           sync.Mutex
	nearStates       map[string]*nearState
}

func NewRideService(rideRepo repository.RideRepository, userRepo repository.UserRepository, hub *websocket.Hub, fareSvc *FareService) *RideService {
	return &RideService{rideRepo: rideRepo, userRepo: userRepo, hub: hub, fareService: fareSvc}
}

// SetPushNotifier installs the backgrounded push pipeline. Separate from the
// constructor so the existing NewRideService call sites (and tests) keep
// compiling; a nil notifier is the documented "no push" mode.
func (s *RideService) SetPushNotifier(n PushNotifier) {
	s.push = n
}

// SetEarnings installs the driver earnings ledger and the payout commission
// rate (api_plans/[payout]). Separate from the constructor for the same
// reason as SetPushNotifier; a nil repository documents "no ledger" and the
// completion credit is skipped. commissionRate is config
// PAYOUT_COMMISSION_RATE, already parsed fail-closed to [0, 1] by
// config.Load.
func (s *RideService) SetEarnings(repo repository.EarningsRepository, commissionRate float64) {
	s.earnings = repo
	s.payoutCommissionRate = commissionRate
}

// PaymentProcessor is the external-charge seam used when a ride completes with
// a linked payment method. Returning an error records payment_status=failed
// (with a public-safe reason) and never fakes a successful charge.
type PaymentProcessor interface {
	Charge(ride *model.Ride, paymentMethodID string) error
}

// PaymentFailureError lets a processor supply a short public-safe failure
// reason (e.g. "card_declined"). Anything not marked with this type is
// persisted as the generic "payment_failed" reason while the raw error is
// logged server-side only.
type PaymentFailureError struct {
	Reason string
}

func (e *PaymentFailureError) Error() string { return e.Reason }

// SetPaymentMethodRepository installs the rider-scoped store used to validate
// payment_method_id ownership on create/update.
func (s *RideService) SetPaymentMethodRepository(repo repository.PaymentMethodRepository) {
	s.paymentMethods = repo
}

// SetPaymentProcessor installs the optional external-charge seam. A nil
// processor leaves every completion payment_status=pending.
func (s *RideService) SetPaymentProcessor(p PaymentProcessor) {
	s.paymentProcessor = p
}

// notifyOffline fires a push for userID only when they have no live WebSocket.
// This keeps the existing WS path authoritative for a connected client and uses
// the push channel only for a backgrounded one. It is fire-and-forget by
// design: the notification must not delay the response, and a nil hub or nil
// notifier is the no-push configuration.
func (s *RideService) notifyOffline(userID string, msg push.Message) {
	if s.push == nil || userID == "" {
		return
	}
	if s.hub != nil && s.hub.IsConnected(userID) {
		return
	}
	go s.push.NotifyUser(userID, msg)
}

// pushMessageForStatus builds the notification for a ride status. The rider is
// the recipient of the status pushes; `data.status` mirrors the WS payload so a
// client can route on the same keys it already uses.
func pushMessageForStatus(status, rideID string) push.Message {
	msg := push.Message{
		Data: map[string]string{
			"type":    "ride.updated",
			"status":  status,
			"ride_id": rideID,
		},
	}
	switch status {
	case "driver_arrived":
		msg.Title = "Driver arrived"
		msg.Body = "Your driver has arrived at the pickup point."
	case "in_progress":
		msg.Title = "Trip started"
		msg.Body = "Your trip has started."
	case "completed":
		msg.Title = "Trip completed"
		msg.Body = "Your trip is complete."
	case "cancelled":
		msg.Title = "Ride cancelled"
		msg.Body = "Your ride was cancelled."
	default:
		msg.Title = "Ride updated"
		msg.Body = "Your ride status changed."
	}
	return msg
}

var validTransitions = map[string][]string{
	"pending":        {"accepted", "cancelled", "no_driver_available"},
	"accepted":       {"driver_arrived", "cancelled"},
	"driver_arrived": {"in_progress", "cancelled"},
	"in_progress":    {"completed"},
	"completed":      {},
	"cancelled":      {},
}

// ErrDestinationLocked: the ride's status does not allow a destination change.
// A state conflict the caller can act on (pick a different ride), so the
// handler maps it to 409 CONFLICT — NOT a 4xx for an outage.
var ErrDestinationLocked = errors.New("ride destination cannot be changed in current status")

// ErrInvalidTransition: the state machine rejects the requested edge (e.g.
// completed → completed). It is the ONE client-actionable failure of
// AdvanceStatus, so the handler keeps answering it 400; everything else the
// service returns — including a failed earnings credit — is an outage and
// must answer 5xx, never a misleading 400 (api_plans/STATUS.md Invariants:
// a genuine outage is 5xx, never 4xx; a failed money write never answers
// success).
var ErrInvalidTransition = errors.New("invalid ride status transition")

// ErrPaymentMethodLocked: the ride is terminal (completed/cancelled) and its
// payment did not fail, so its payment method can no longer be changed.
var ErrPaymentMethodLocked = errors.New("ride payment method can no longer be changed")

// ErrPaymentRetryNotAllowed: a retry was requested for a ride that is not
// completed, is already paid, or has no payment method to charge.
var ErrPaymentRetryNotAllowed = errors.New("ride payment cannot be retried")

// ErrPaymentProcessorUnavailable: no external charge processor is configured,
// so a retry cannot be honestly attempted. Handlers answer 503, never a fake
// success.
var ErrPaymentProcessorUnavailable = errors.New("payment processor is unavailable")

// ErrPaymentMethodRepoUnavailable is a wiring/configuration failure: the
// service was asked to validate a payment method without a payment-method
// repository. It is a 5xx, never a client validation error.
var ErrPaymentMethodRepoUnavailable = errors.New("payment method repository is not configured")

// ErrNotRideRider: the ride exists but belongs to somebody else. Modelled as
// its own sentinel so the handler can report it without inventing a third
// status code; both it and a genuinely missing ride answer 404, matching
// repository.ErrNotFound's "no row the caller is allowed to see" rule, so a
// caller cannot probe for the existence of other people's rides.
var ErrNotRideRider = errors.New("ride belongs to another rider")

// destinationChangeable lists the statuses in which the itinerary is still
// open. It is deliberately NOT validTransitions: a destination change is a
// data mutation, not a status transition, so it must not consume an edge of
// the state machine or write a ride_events row.
var destinationChangeable = map[string]bool{
	"pending":        true,
	"accepted":       true,
	"driver_arrived": true,
	"in_progress":    true,
}

// ValidationError is a problem with what the client SENT, not with this server.
// Its Message is written for a human reading a Flutter form, so it is the one
// error in this package whose text is allowed to become the HTTP `message`.
// Everything else must be reported with a fixed sentence and its error text
// attached as a cause (see api_plans/[errors] and AGENTS.md fact 8).
type ValidationError struct {
	Message string
	cause   error
}

func (e *ValidationError) Error() string { return e.Message }
func (e *ValidationError) Unwrap() error { return e.cause }

// invalidf builds a ValidationError whose text names the offending stop and
// field. There is no wrapped cause: nothing internal failed, the request is
// simply wrong.
func invalidf(format string, args ...interface{}) *ValidationError {
	return &ValidationError{Message: fmt.Sprintf(format, args...)}
}

// CoordinateOutOfRange names the first dimension of (lat, lng) that is outside
// its valid range — "latitude" for lat ∉ [-90, 90], then "longitude" for lng ∉
// [-180, 180] — or "" when both are real coordinates.
//
// It is the ONE definition of the coordinate bounds, shared by the top-level
// create pickup/dropoff pair, the change-destination pair and BuildItinerary's
// stops, so the four magic numbers cannot drift apart. Callers own the public
// wording; the returned token is for composing it (and labels the field when
// several coordinates are wrong).
func CoordinateOutOfRange(lat, lng float64) string {
	switch {
	case lat < -90 || lat > 90:
		return "latitude"
	case lng < -180 || lng > 180:
		return "longitude"
	default:
		return ""
	}
}

// BuildItinerary normalizes a client-sent `stops` array into the ordered stops
// a ride stores, and reports the first problem as a public sentence.
//
// THE FINAL DESTINATION IS DEFINED SOLELY BY THE TOP-LEVEL
// `dropoff_lat/dropoff_lng/dropoff_address`. Those coords are what
// rides.dropoff_* (authoritative for routing, fare and receipt) stores, so the
// itinerary's last row is appended from them and always agrees with that
// scalar. A client stop marked kind:"destination" is therefore REJECTED: if it
// were accepted with different coords, the authoritative scalar (top-level
// dropoff) and the last itinerary row would silently disagree. `DestinationKind`
// still exists for the persisted model and for ChangeDestination's internal
// use — it is simply not something a create request may set.
//
// rules, all of which a client can fix:
//   - sequence is DERIVED from array position (1-based), so "ordering" has a
//     single source of truth and cannot contradict itself;
//   - every client stop is an intermediate stop: `kind` may be omitted or
//     "stop", and anything else is rejected rather than silently coerced;
//   - lat/lng must be present and in range (0 and the antimeridian are real
//     coordinates, so presence is checked, not truthiness).
//
// The final destination is always present: the ride's own dropoff is appended
// last, so an empty array means "no intermediate stops", never "no destination".
//
// maxStops is the shared cap (config RIDE_MAX_STOPS) on the number of
// INTERMEDIATE stops. It is enforced here, in the one place both the create and
// the estimate paths build an itinerary (api_plans/[fare]_waypoint_fare.md §5).
// A non-positive maxStops falls back to config.DefaultRideMaxStops, the same
// consumer-side fallback FareMaxMultiplier uses.
//
// Every rejection is a *ValidationError; callers should answer 422 and may use
// its Message as the public text.
func BuildItinerary(reqStops []StopInput, dropoffLat, dropoffLng float64, dropoffAddr string, maxStops int) ([]model.RideStop, error) {
	if maxStops <= 0 {
		maxStops = config.DefaultRideMaxStops
	}
	if len(reqStops) > maxStops {
		return nil, &ValidationError{
			Message: fmt.Sprintf("a trip can have at most %d stops", maxStops),
			cause:   fmt.Errorf("itinerary has %d intermediate stops, cap is %d", len(reqStops), maxStops),
		}
	}

	stops := make([]model.RideStop, 0, len(reqStops)+1)

	for i, in := range reqStops {
		switch kind := in.Kind; kind {
		case "", model.StopKind:
			// Every accepted client stop is an intermediate waypoint.
		case model.DestinationKind:
			return nil, invalidf(
				"stop %d: the final destination is set by dropoff_lat/dropoff_lng/dropoff_address, not by a stop", i+1)
		default:
			return nil, invalidf("stop %d: kind must be omitted or %q", i+1, model.StopKind)
		}
		if dim := CoordinateOutOfRange(in.Lat, in.Lng); dim != "" {
			return nil, invalidf("stop %d: %s out of range", i+1, dim)
		}
		stops = append(stops, model.RideStop{
			Sequence: i + 1,
			Kind:     model.StopKind,
			Lat:      in.Lat,
			Lng:      in.Lng,
			Address:  in.Address,
		})
	}

	// Unconditionally the top-level dropoff, so the invariant
	// last_row == rides.dropoff_* holds by construction.
	stops = append(stops, model.RideStop{
		Sequence: len(stops) + 1,
		Kind:     model.DestinationKind,
		Lat:      dropoffLat,
		Lng:      dropoffLng,
		Address:  dropoffAddr,
	})
	return stops, nil
}

// StopInput is one client-supplied waypoint, already bound and range-checked by
// the handler. Sequence is not accepted from the client: see BuildItinerary.
type StopInput struct {
	Kind    string
	Lat     float64
	Lng     float64
	Address string
}

func (s *RideService) RequestRide(riderID string, pickupLat, pickupLng, dropoffLat, dropoffLng float64,
	pickupAddr, dropoffAddr, vehicleType, idempotencyKey string, stops []model.RideStop,
	paymentMethodID *string) (*model.Ride, error) {

	if paymentMethodID != nil {
		if err := s.validatePaymentMethodOwnership(riderID, *paymentMethodID); err != nil {
			return nil, err
		}
	}

	// Price the ordered itinerary pickup → intermediate stops… → dropoff, so a
	// rider who adds waypoints is quoted the trip the driver actually drives
	// (api_plans/[fare]_waypoint_fare.md §3.4). The final kind='destination' row
	// is excluded: it IS the top-level dropoff. With no intermediate stops this
	// reduces to the exact pre-existing CalculateEstimate call.
	waypoints := make([]model.LatLng, 0, len(stops))
	for _, stop := range stops {
		if stop.Kind == model.DestinationKind {
			continue
		}
		waypoints = append(waypoints, model.LatLng{Lat: stop.Lat, Lng: stop.Lng})
	}

	estimate, err := s.fareService.CalculateItineraryEstimate(
		pickupLat, pickupLng, waypoints, dropoffLat, dropoffLng, vehicleType)
	if err != nil {
		return nil, fmt.Errorf("failed to calculate fare estimate: %w", err)
	}

	// Snapshot the booked card's identity alongside the money (migration 019).
	// Stage 02 recomputes from these, not from whatever card is active then.
	fareRegionID := estimate.RegionID
	fareRateID := estimate.RateID
	fareCurrency := estimate.Currency
	gradeUpliftPct := estimate.GradeUpliftPct
	// Snapshot the RAW ascent ONLY when an uplift was actually applied, so the
	// NULL column means "no climb priced this ride" rather than a fabricated 0.
	var gradeAscentM *float64
	if estimate.GradeUpliftPct > 0 {
		gradeAscentM = &estimate.AscentM
	}

	ride := &model.Ride{
		RiderID:         riderID,
		PickupLat:       pickupLat,
		PickupLng:       pickupLng,
		DropoffLat:      dropoffLat,
		DropoffLng:      dropoffLng,
		PickupAddress:   pickupAddr,
		DropoffAddress:  dropoffAddr,
		VehicleType:     vehicleType,
		IdempotencyKey:  idempotencyKey,
		BaseFare:        estimate.BaseFare,
		DistanceFare:    estimate.DistanceFare,
		TimeFare:        estimate.TimeFare,
		SurgeMultiplier: estimate.SurgeMultiplier,
		TotalFare:       estimate.Total,
		FareRegionID:    &fareRegionID,
		FareRateID:      &fareRateID,
		FareCurrency:    &fareCurrency,
		GradeUpliftPct:  &gradeUpliftPct,
		GradeAscentM:    gradeAscentM,
		PaymentMethodID: paymentMethodID,
		PaymentStatus:   model.PaymentStatusPending,
		Stops:           stops,
	}

	if err := s.rideRepo.CreateRide(ride); err != nil {
		return nil, fmt.Errorf("failed to create ride: %w", err)
	}

	if err := s.rideRepo.CreateEvent(&model.RideEvent{
		RideID:     ride.ID,
		FromStatus: "",
		ToStatus:   "pending",
		Actor:      "rider",
	}); err != nil {
		// The ride row is already committed; a missing audit row must not fail
		// the request.
		log.Printf("ride %s: failed to record pending event: %v", ride.ID, err)
	}

	s.hub.SendToUser(riderID, websocket.OutgoingMessage{
		Type: "ride.updated",
		Data: websocket.RideUpdateData{
			RideID:    ride.ID,
			Status:    "pending",
			Timestamp: time.Now(),
			Pickup: &websocket.PlaceInfo{
				Lat:     pickupLat,
				Lng:     pickupLng,
				Address: pickupAddr,
			},
			Dropoff: &websocket.PlaceInfo{
				Lat:     dropoffLat,
				Lng:     dropoffLng,
				Address: dropoffAddr,
			},
		},
	})

	return ride, nil
}

func (s *RideService) CancelRide(rideID, actor string) (*model.Ride, error) {
	ride, err := s.rideRepo.FindByID(rideID)
	if err != nil {
		return nil, err
	}

	allowed := validTransitions[ride.Status]
	if !contains(allowed, "cancelled") {
		return nil, errors.New("ride cannot be cancelled in current status")
	}

	now := time.Now()
	if err := s.rideRepo.UpdateRideStatus(rideID, "cancelled", &now); err != nil {
		return nil, err
	}

	if err := s.rideRepo.CreateEvent(&model.RideEvent{
		RideID:     rideID,
		FromStatus: ride.Status,
		ToStatus:   "cancelled",
		Actor:      actor,
	}); err != nil {
		log.Printf("ride %s: failed to record cancelled event: %v", rideID, err)
	}

	ride.Status = "cancelled"

	msg := websocket.OutgoingMessage{
		Type: "ride.updated",
		Data: websocket.RideUpdateData{
			RideID:      rideID,
			Status:      "cancelled",
			Timestamp:   time.Now(),
			CancelledBy: actor,
		},
	}
	s.hub.SendToUser(ride.RiderID, msg)
	if ride.DriverID != nil {
		s.hub.SendToUser(*ride.DriverID, msg)
	}

	// A backgrounded rider (or driver) still needs to know their ride is off.
	s.notifyOffline(ride.RiderID, pushMessageForStatus("cancelled", rideID))
	if ride.DriverID != nil {
		s.notifyOffline(*ride.DriverID, pushMessageForStatus("cancelled", rideID))
	}

	return ride, nil
}

func (s *RideService) AdvanceStatus(rideID, newStatus, actor string) (*model.Ride, error) {
	ride, err := s.rideRepo.FindByID(rideID)
	if err != nil {
		return nil, err
	}

	allowed := validTransitions[ride.Status]
	if !contains(allowed, newStatus) {
		return nil, fmt.Errorf("%w: cannot transition from %s to %s", ErrInvalidTransition, ride.Status, newStatus)
	}

	now := time.Now()
	if err := s.rideRepo.UpdateRideStatus(rideID, newStatus, &now); err != nil {
		return nil, err
	}

	if err := s.rideRepo.CreateEvent(&model.RideEvent{
		RideID:     rideID,
		FromStatus: ride.Status,
		ToStatus:   newStatus,
		Actor:      actor,
	}); err != nil {
		log.Printf("ride %s: failed to record %s event: %v", rideID, newStatus, err)
	}

	ride.Status = newStatus

	msg := websocket.OutgoingMessage{
		Type: "ride.updated",
		Data: websocket.RideUpdateData{
			RideID:    rideID,
			Status:    newStatus,
			Timestamp: time.Now(),
		},
	}
	// creditErr carries a failed completion credit past the broadcast/push
	// below so the request can answer 5xx AFTER clients learned the committed
	// status (see the credit block for the full rationale). It is only ever
	// set on the completed transition.
	var creditErr error
	var paymentErr error
	if newStatus == "completed" {
		// Actuals (migration 021, api_plans/[tracking]_actual_trip_distance.md).
		// Duration is derived from the status timestamps; driven distance is
		// summed from the in_progress location trace with a noise/teleport gate.
		//
		// An unusable trace leaves ActualDistanceM nil (never a fabricated
		// number) and the fare recompute below falls back to the booked quote.
		// Actuals are only exposed once persisted, so a failed write never
		// advertises values a subsequent ride read would not return.
		actualDuration := ActualDurationSeconds(ride.StartedAt, &now)
		var actualDistance *float64
		if points, perr := s.rideRepo.FindRideTrackPoints(rideID); perr != nil {
			// The completion itself is already committed; a trace read failure
			// must not fail the transition. Distance stays NULL (honest "no
			// usable actual"), never a fabricated 0.
			log.Printf("ride %s: completed but track points could not be read; distance actual omitted: %v", rideID, perr)
		} else {
			actualDistance = DrivenDistanceMeters(points)
		}
		if aerr := s.rideRepo.SetRideActuals(rideID, actualDuration, actualDistance); aerr != nil {
			log.Printf("ride %s: completed but actuals could not be persisted: %v", rideID, aerr)
			actualDuration, actualDistance = nil, nil
		} else {
			ride.ActualDurationS = actualDuration
			ride.ActualDistanceM = actualDistance
		}

		// Final charge (migrations 022/023,
		// api_plans/01_[fare]_actuals_recompute_on_completion.md): recompute from
		// the ACTUALS against the BOOKED card and overwrite the money columns
		// with it, snapshotting the quote into quoted_*. Product decision
		// (2026-10-06): the recomputed actual REPLACES the quote uncapped and is
		// the only charge shown.
		//
		// The final starts as the booked quote and is replaced only by a real
		// recompute. Every failure — no usable actual, an unavailable booked
		// card, a persistence outage — keeps the quote as the charge rather than
		// fabricating one; a failed transition is never an option because the
		// completion is already committed. FinalizeRideFare still runs in the
		// fallback so every completed ride captures its quote exactly once; its
		// `quoted_total_fare IS NULL` guard, together with the status machine
		// rejecting completed -> completed, makes a retry a no-op for the fare.
		//
		// GradeUpliftPct follows the same quote->final split as the money: the
		// booked value is snapshotted by FinalizeRideFare into
		// quoted_grade_uplift_pct and the ADVANCED value is the uplift actually
		// used for the final distance leg, so the receipt/ride JSON
		// `grade_uplift_pct` reconciles with the charged distance_fare (defect 1
		// of the actuals review).
		bookedGradeUplift := ride.GradeUpliftPct
		finalBase, finalDistance := ride.BaseFare, ride.DistanceFare
		finalTime, finalTotal := ride.TimeFare, ride.TotalFare
		finalGradeUplift := bookedGradeUplift
		if s.fareService != nil {
			if est, rerr := s.fareService.RecomputeActualFare(ride); rerr != nil {
				log.Printf("ride %s: completed but actual fare recompute failed; charging the booked quote: %v", rideID, rerr)
			} else if est != nil {
				finalBase, finalDistance = est.BaseFare, est.DistanceFare
				finalTime, finalTotal = est.TimeFare, est.Total
				uplift := est.GradeUpliftPct
				finalGradeUplift = &uplift
			}
		}
		if _, ferr := s.rideRepo.FinalizeRideFare(rideID, finalBase, finalDistance, finalTime, finalTotal, finalGradeUplift); ferr != nil {
			log.Printf("ride %s: completed but final fare could not be persisted; charging the booked quote: %v", rideID, ferr)
		} else {
			// Reflect the final on the returned ride. GradeUpliftPct now carries
			// the APPLIED uplift (final), matching the persisted column and the
			// receipt; the booked value is retained only as the quoted audit.
			ride.BaseFare, ride.DistanceFare = finalBase, finalDistance
			ride.TimeFare, ride.TotalFare = finalTime, finalTotal
			ride.GradeUpliftPct = finalGradeUplift
			ride.QuotedGradeUpliftPct = bookedGradeUplift
		}

		// Payment lifecycle (api_plans/[payments]_ride_payment_lifecycle.md):
		// attempt the optional external charge after the final fare is known.
		// A decline is recorded as payment_status=failed and does NOT undo the
		// completed ride or its driver credit; the rider can update the method
		// and retry. A persistence failure is surfaced below like a credit error
		// so a failed write never answers success.
		if perr := s.processPayment(ride, now); perr != nil {
			paymentErr = perr
			log.Printf("ride %s: completed but payment outcome could not be persisted: %v", rideID, perr)
		}

		// Credit the driver's earnings ledger (api_plans/[payout]_
		// driver_earnings_and_withdraw.md). amount_cents is integer cents,
		// net of PAYOUT_COMMISSION_RATE — the float fare is converted ONCE,
		// here. The partial unique index on ride_id makes the credit
		// exactly-once; CreditRideEarning treats a duplicate as a no-op.
		//
		// This is deliberately NOT best-effort like ride_events: a failed
		// money write must never answer success, so the error is captured
		// below and the completion request answers 5xx. But the status row
		// is ALREADY committed and is a fact: the ride.updated broadcast and
		// the offline pushes still run before the error is returned, so both
		// clients learn about the committed completion even when the credit
		// fails (otherwise the driver app's advance() would wait forever for
		// a broadcast that never comes — the first committed-status path in
		// the codebase that would skip it). The state machine rejects
		// completed→completed, so an ops retry is a ledger `adjustment`,
		// never a second credit.
		if s.earnings != nil && ride.DriverID != nil {
			creditCents := int64(math.Round(ride.TotalFare * (1 - s.payoutCommissionRate) * 100))
			if creditCents > 0 {
				if cerr := s.earnings.CreditRideEarning(*ride.DriverID, rideID, creditCents); cerr != nil {
					creditErr = fmt.Errorf("failed to credit driver earning: %w", cerr)
					log.Printf("ride %s: completed but earnings credit failed (clients are still notified; settle via a ledger adjustment): %v", rideID, cerr)
				}
			}
		}

		fare := &websocket.FareInfo{
			BaseFare:        ride.BaseFare,
			DistanceFare:    ride.DistanceFare,
			TimeFare:        ride.TimeFare,
			SurgeMultiplier: ride.SurgeMultiplier,
			Total:           ride.TotalFare,
		}
		// Additive fare identity/applied fields so the driver app's reads of
		// `fare.currency` and `fare.grade_uplift_pct` are not dead (defect 4 of
		// the actuals review). currency/region_id are empty for a legacy ride
		// booked before 019; grade_uplift_pct is the APPLIED uplift (final for a
		// completed ride), never the raw booked one when a recompute ran.
		if ride.FareCurrency != nil {
			fare.Currency = *ride.FareCurrency
		}
		if ride.FareRegionID != nil {
			fare.RegionID = *ride.FareRegionID
		}
		if ride.GradeUpliftPct != nil {
			fare.GradeUpliftPct = *ride.GradeUpliftPct
		}

		msg.Data = websocket.RideUpdateData{
			RideID:          rideID,
			Status:          newStatus,
			Timestamp:       now,
			Fare:            fare,
			ActualDurationS: actualDuration,
			ActualDistanceM: actualDistance,
			PaymentStatus:   ride.PaymentStatus,
		}
	}
	s.hub.SendToUser(ride.RiderID, msg)
	if ride.DriverID != nil {
		s.hub.SendToUser(*ride.DriverID, msg)
	}

	// Backgrounded clients: fire a push for the transition, but only for
	// whoever has no live socket, so a connected client is not double-notified.
	s.notifyOffline(ride.RiderID, pushMessageForStatus(newStatus, rideID))
	if ride.DriverID != nil {
		s.notifyOffline(*ride.DriverID, pushMessageForStatus(newStatus, rideID))
	}

	// Write failures (driver credit, payment outcome) are reported LAST: the
	// committed status was already broadcast and pushed above, and the request
	// still answers 5xx so the failure is never mistaken for success
	// (api_plans/STATUS.md [payout] invariant: a failed write never answers
	// success).
	if err := errors.Join(creditErr, paymentErr); err != nil {
		return nil, err
	}

	return ride, nil
}

// ChangeDestination moves a ride's final destination and returns the mutated
// ride. Only the ride's own rider may do it, and only while the itinerary is
// open (see destinationChangeable).
//
// It deliberately does NOT touch the fare snapshot: a destination change alone
// never moves the booked quote, and repricing a trip the driver has already
// started would silently change the agreed price. The completion recompute
// prices the ACTUAL driven trace against the booked card, so a mid-trip
// detour is charged by the distance actually driven, not by re-estimating the
// itinerary here. It also does not re-route: route cost stays meters and the
// routing contract is frozen, so the client re-requests
// GET /navigation/route for the new leg.
func (s *RideService) ChangeDestination(rideID, riderID string, dest model.RideStop) (*model.Ride, error) {
	ride, err := s.rideRepo.FindByID(rideID)
	if err != nil {
		return nil, err
	}
	if ride.RiderID != riderID {
		return nil, ErrNotRideRider
	}
	if !destinationChangeable[ride.Status] {
		return nil, fmt.Errorf("%w: status=%s", ErrDestinationLocked, ride.Status)
	}

	if err := s.rideRepo.ReplaceDestination(rideID, dest); err != nil {
		return nil, err
	}

	ride.DropoffLat = dest.Lat
	ride.DropoffLng = dest.Lng
	ride.DropoffAddress = dest.Address
	// The row was just written; echo the same instant so the response does not
	// advertise a stale updated_at and invite a pointless conditional update.
	ride.UpdatedAt = time.Now()

	// The driver is the one who has to act on this, so both parties are told.
	// The status is echoed unchanged: this is a data mutation, not a
	// transition, and a client that keys off `status` must not see it move.
	msg := websocket.OutgoingMessage{
		Type: "ride.updated",
		Data: websocket.RideUpdateData{
			RideID:    rideID,
			Status:    ride.Status,
			Timestamp: time.Now(),
			Dropoff: &websocket.PlaceInfo{
				Lat:     dest.Lat,
				Lng:     dest.Lng,
				Address: dest.Address,
			},
		},
	}
	s.hub.SendToUser(ride.RiderID, msg)
	if ride.DriverID != nil {
		s.hub.SendToUser(*ride.DriverID, msg)
	}

	return ride, nil
}

// validatePaymentMethodOwnership checks that paymentMethodID belongs to riderID.
// Unknown and other-rider ids collapse into repository.ErrPaymentMethodNotFound
// so the handler answers the same 404 without leaking existence.
func (s *RideService) validatePaymentMethodOwnership(riderID, paymentMethodID string) error {
	if s.paymentMethods == nil {
		return ErrPaymentMethodRepoUnavailable
	}
	if _, err := s.paymentMethods.FindByRiderAndID(riderID, paymentMethodID); err != nil {
		if errors.Is(err, repository.ErrNotFound) {
			return fmt.Errorf("%w: %w", repository.ErrPaymentMethodNotFound, err)
		}
		return err
	}
	return nil
}

// UpdatePaymentMethod links a new rider-owned payment method to a ride that is
// still open, or to any ride whose payment previously failed so the rider can
// recover. The lifecycle resets to pending and old failure/paid metadata is
// cleared; completed/cancelled rides without a failed payment are locked.
func (s *RideService) UpdatePaymentMethod(rideID, riderID, paymentMethodID string) (*model.Ride, error) {
	ride, err := s.rideRepo.FindByID(rideID)
	if err != nil {
		return nil, err
	}
	if ride.RiderID != riderID {
		return nil, ErrNotRideRider
	}
	if ride.PaymentStatus != model.PaymentStatusFailed &&
		(ride.Status == "completed" || ride.Status == "cancelled") {
		return nil, fmt.Errorf("%w: status=%s payment_status=%s",
			ErrPaymentMethodLocked, ride.Status, ride.PaymentStatus)
	}
	if err := s.validatePaymentMethodOwnership(riderID, paymentMethodID); err != nil {
		return nil, err
	}
	id := paymentMethodID
	if err := s.rideRepo.UpdateRidePaymentMethod(rideID, &id); err != nil {
		return nil, err
	}

	ride.PaymentMethodID = &id
	ride.PaymentStatus = model.PaymentStatusPending
	ride.PaymentPaidAt = nil
	ride.PaymentFailedAt = nil
	ride.PaymentFailureReason = ""
	ride.UpdatedAt = time.Now()
	return ride, nil
}

// RetryPayment attempts the external charge again for a completed ride that is
// not already paid (typically payment_status=failed after the rider updated
// the method). A processor decline/failure is persisted as failed and returned
// as a ride outcome; only a missing processor or a persistence failure errors.
func (s *RideService) RetryPayment(rideID, riderID string) (*model.Ride, error) {
	ride, err := s.rideRepo.FindByID(rideID)
	if err != nil {
		return nil, err
	}
	if ride.RiderID != riderID {
		return nil, ErrNotRideRider
	}
	if ride.Status != "completed" {
		return nil, fmt.Errorf("%w: ride is not completed", ErrPaymentRetryNotAllowed)
	}
	if ride.PaymentStatus == model.PaymentStatusPaid {
		return nil, fmt.Errorf("%w: payment is already paid", ErrPaymentRetryNotAllowed)
	}
	if ride.PaymentMethodID == nil || *ride.PaymentMethodID == "" {
		return nil, fmt.Errorf("%w: payment method is required", ErrPaymentRetryNotAllowed)
	}
	if s.paymentProcessor == nil {
		return nil, ErrPaymentProcessorUnavailable
	}
	if err := s.processPayment(ride, time.Now()); err != nil {
		return nil, err
	}
	return ride, nil
}

// processPayment runs the optional charge seam once and persists its outcome on
// the ride. A nil processor or nil method is the honest no-op POC state.
func (s *RideService) processPayment(ride *model.Ride, now time.Time) error {
	if s.paymentProcessor == nil || ride.PaymentMethodID == nil || *ride.PaymentMethodID == "" {
		return nil
	}
	if err := s.paymentProcessor.Charge(ride, *ride.PaymentMethodID); err != nil {
		reason := paymentFailureReason(err)
		log.Printf("ride %s: payment failed (reason=%s): %v", ride.ID, reason, err)
		if uerr := s.rideRepo.UpdateRidePaymentStatus(ride.ID, model.PaymentStatusFailed, reason, now); uerr != nil {
			return fmt.Errorf("failed to record failed payment: %w", uerr)
		}
		ride.PaymentStatus = model.PaymentStatusFailed
		ride.PaymentPaidAt = nil
		ride.PaymentFailedAt = &now
		ride.PaymentFailureReason = reason
		return nil
	}
	if uerr := s.rideRepo.UpdateRidePaymentStatus(ride.ID, model.PaymentStatusPaid, "", now); uerr != nil {
		return fmt.Errorf("failed to record paid payment: %w", uerr)
	}
	ride.PaymentStatus = model.PaymentStatusPaid
	ride.PaymentPaidAt = &now
	ride.PaymentFailedAt = nil
	ride.PaymentFailureReason = ""
	return nil
}

func paymentFailureReason(err error) string {
	var pe *PaymentFailureError
	if errors.As(err, &pe) {
		reason := strings.TrimSpace(pe.Reason)
		if reason != "" && len(reason) <= 64 {
			return reason
		}
	}
	return "payment_failed"
}

func (s *RideService) Rate(rideID, raterRole, raterID, rateeID string, score int, comment string) error {
	if score < 1 || score > 5 {
		return errors.New("score must be between 1 and 5")
	}

	rating := &model.Rating{
		RideID:    rideID,
		RaterRole: raterRole,
		RaterID:   raterID,
		RateeID:   rateeID,
		Score:     score,
		Comment:   comment,
	}

	return s.rideRepo.CreateRating(rating)
}

func contains(slice []string, item string) bool {
	for _, s := range slice {
		if s == item {
			return true
		}
	}
	return false
}
