package service

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"sync"
	"time"

	"ride-hailing-api/internal/authz"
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

// OfferWithdrawer closes a parked dispatch offer on cancellation. It is a
// local interface (both types live in package service) so RideService can call
// DispatchService without an import cycle and without changing constructor
// order (api_plans/api_plans/STATUS.md [rides] §3.1). A nil withdrawer is the
// documented no-op for legacy/db-less harnesses.
type OfferWithdrawer interface {
	WithdrawOffer(rideID, reason string) (offeredDriverID string)
}

type RideService struct {
	rideRepo    repository.RideRepository
	userRepo    repository.UserRepository
	hub         *websocket.Hub
	fareService *FareService
	// navSvc is the shared road-edge routing service used to re-snap the whole
	// itinerary on destination change (migration 052). Wired from fareService's
	// NavigationService; nil in legacy harnesses (snaps clear).
	navSvc *NavigationService
	push   PushNotifier
	// offerWithdrawer is wired after DispatchService construction; nil is a
	// no-op (see OfferWithdrawer).
	offerWithdrawer OfferWithdrawer
	// cancellations is the persisted reason catalog + versioned fee-policy +
	// atomic cancellation transaction (api_plans/STATUS.md [cancel]).
	// Nil keeps the pre-046 conditional transition path for db-less harnesses.
	cancellations   repository.CancellationRepository
	cancellationNow func() time.Time
	// outbox is the optional transactional outbox producer/relay service
	// (api_plans/STATUS.md [consistency]). Nil is
	// the documented no-outbox harness mode.
	outbox *OutboxService

	// Earnings ledger (api_plans/STATUS.md [payout]).
	// A completed ride credits the driver's ledger ONCE, net of the payout
	// commission. Unlike ride_events this is NOT best-effort: a failed credit
	// fails the completion request with a 5xx (a failed money write never
	// answers success). nil disables the credit (legacy wiring / db-less
	// harnesses that do not inject the ledger).
	earnings             repository.EarningsRepository
	payoutCommissionRate float64

	// Rider payment lifecycle (api_plans/STATUS.md [payments]). Attempt claims,
	// provider invocation and CAS finalization live in the PaymentService
	// domain seam; paymentMethods validates ownership of a rider-supplied
	// payment method id on create. A nil processor means "no provider
	// configured" (the honest POC default): no charge is attempted and rides
	// remain pending.
	paymentMethods repository.PaymentMethodRepository
	payments       *PaymentService

	// Proximity arrival geofence. arrival holds the radius
	// tuning; arrivalEnabled is the global-only FEATURE_ARRIVAL_GEOFENCE_ENABLED
	// flag captured at wiring time. When disabled the geofence performs no
	// automatic accepted->driver_arrived advance and reports no proximity fields
	// (legacy driver.location shape). The nearby map is process-local and
	// mutex-guarded (plan §3 D9): stage 1 is single-pod, arrival itself is
	// DB-idempotent through the state machine.
	arrival          config.ArrivalGeofence
	arrivalEnabled   bool
	arrivalClampOnce sync.Once
	nearMu           sync.Mutex
	nearStates       map[string]*nearState

	// Stop-progress geofence assist (migration 048,
	// api_plans/STATUS.md [rides]). It reuses the same global
	// arrival flag and radius/debounce tuning plus the shared fresh-fix
	// constraint (GEOFENCE_ACCEPT_FIX_MAX_AGE_S); a stale/missing fix leaves
	// every stop pending and the manual pass endpoint always remains available.
	geoRepo                repository.GeoRepository
	stopProgressFixMaxAgeS float64
	stopMu                 sync.Mutex
	stopProgressStates     map[string]*stopProgressState
}

// GetRideFareBreakdown returns a ride's persisted booked/final integer-minor
// breakdown for the receipt. A missing snapshot yields repository.ErrNotFound
// and the handler fails closed (migration 048 backfills defensible rides).
func (s *RideService) GetRideFareBreakdown(rideID string) (*model.RideFareBreakdown, error) {
	if s == nil || s.fareService == nil {
		return nil, fmt.Errorf("load ride fare breakdown: %w", repository.ErrNotFound)
	}
	return s.fareService.GetRideFareBreakdown(rideID)
}

func NewRideService(rideRepo repository.RideRepository, userRepo repository.UserRepository, hub *websocket.Hub, fareSvc *FareService) *RideService {
	var navSvc *NavigationService
	if fareSvc != nil {
		navSvc = fareSvc.navSvc
	}
	return &RideService{
		rideRepo:               rideRepo,
		userRepo:               userRepo,
		hub:                    hub,
		fareService:            fareSvc,
		navSvc:                 navSvc,
		payments:               NewPaymentService(rideRepo),
		stopProgressFixMaxAgeS: config.DefaultGeofenceAcceptFixMaxAgeS,
	}
}

// SetGeoRepository wires the read-only location lookup used to evaluate stop
// progress from the last stored fix when a ride enters in_progress. Nil simply
// disables that start-of-trip assist; the live location PUT path and manual
// pass action still work.
func (s *RideService) SetGeoRepository(repo repository.GeoRepository) {
	s.geoRepo = repo
}

// SetStopProgressFixMaxAgeS installs the fresh-fix age gate used by both stop
// geofence assist paths. <= 0 disables the assist (fail-closed).
func (s *RideService) SetStopProgressFixMaxAgeS(seconds float64) {
	s.stopProgressFixMaxAgeS = seconds
}

// SetPushNotifier installs the backgrounded push pipeline. Separate from the
// constructor so the existing NewRideService call sites (and tests) keep
// compiling; a nil notifier is the documented "no push" mode.
func (s *RideService) SetPushNotifier(n PushNotifier) {
	s.push = n
}

// SetOfferWithdrawer installs the dispatch offer withdrawal seam (wired after
// NewDispatchService in router.SetupWithRepos). Nil is a documented no-op.
func (s *RideService) SetOfferWithdrawer(w OfferWithdrawer) {
	s.offerWithdrawer = w
}

// SetCancellationRepository installs the persisted cancellation catalog/policy
// and atomic cancellation transaction. Nil preserves the legacy db-less path.
func (s *RideService) SetCancellationRepository(repo repository.CancellationRepository) {
	s.cancellations = repo
}

// SetOutbox installs the optional transactional outbox service used for
// post-commit ancillary events (payment/notification/destination audit).
// Nil keeps every existing test harness behaviour unchanged.
func (s *RideService) SetOutbox(outbox *OutboxService) {
	s.outbox = outbox
	s.payments.SetOutbox(outbox)
}

// flowOutboxEventBestEffort enqueues an ancillary event without ever failing
// the already-committed authoritative write; delivery failures are observable
// through the relay observer/log.
func (s *RideService) flowOutboxEventBestEffort(ctx context.Context, event *model.OutboxEvent) {
	if s == nil || s.outbox == nil || event == nil {
		return
	}
	if err := s.outbox.Enqueue(ctx, event); err != nil {
		log.Printf("[outbox] ride %s: enqueue %s failed: %v", event.AggregateID, event.EventType, err)
	}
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
	// Confirmation derives the same expected net credit from the locked ride
	// fare so zero-net-credit Cash rides agree with completion.
	if s.payments != nil {
		s.payments.SetPayoutCommissionRate(commissionRate)
	}
}

// SetAuditService installs the append-only audit service used inside the
// transactional Cash receipt-confirmation write (migration 051).
func (s *RideService) SetAuditService(audit *AuditService) {
	s.payments.SetAuditService(audit)
}

// SetPaymentMethodRepository installs the rider-scoped store used to validate
// payment_method_id ownership on create/update.
func (s *RideService) SetPaymentMethodRepository(repo repository.PaymentMethodRepository) {
	s.paymentMethods = repo
	s.payments.SetPaymentMethodRepository(repo)
}

// SetPaymentAttemptRepository installs the durable payment-attempt store.
func (s *RideService) SetPaymentAttemptRepository(repo repository.PaymentAttemptRepository) {
	s.payments.SetAttemptRepository(repo)
}

// SetPaymentDomainRepository installs the first-class payment domain store.
func (s *RideService) SetPaymentDomainRepository(repo repository.PaymentDomainRepository) {
	s.payments.SetPaymentDomainRepository(repo)
}

// SetPaymentProviderAdapter installs the full provider adapter seam.
func (s *RideService) SetPaymentProviderAdapter(adapter PaymentProviderAdapter) {
	s.payments.SetPaymentProviderAdapter(adapter)
}

// SetPaymentChargeTimeout installs the provider-charge context deadline
// (config PAYMENT_CHARGE_TIMEOUT).
func (s *RideService) SetPaymentChargeTimeout(timeout time.Duration) {
	s.payments.SetChargeTimeout(timeout)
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

// ErrTransitionConflict is the lost-race outcome of AdvanceStatus: another
// transition committed between the read and the conditional write. It is a 409
// state conflict, never an outage and never a 400 (api_plans/api_plans/STATUS.md [rides] §1.2).
var ErrTransitionConflict = errors.New("ride status changed concurrently")

// ErrPaymentMethodLocked: the ride is terminal (completed/cancelled) and its
// payment did not fail, so its payment method can no longer be changed.
var ErrPaymentMethodLocked = errors.New("ride payment method can no longer be changed")

// ErrPaymentRetryNotAllowed: a retry was requested for a ride that is not
// completed, is already paid, or has no payment method to charge.
var ErrPaymentRetryNotAllowed = errors.New("ride payment cannot be retried")

// ErrCancellationFeeRetryNotAllowed: a cancellation-fee attempt was requested
// for a ride without a retryable nonzero cancellation-fee obligation (not
// cancelled, no fee, already paid, active attempt, or no payment method).
var ErrCancellationFeeRetryNotAllowed = errors.New("cancellation fee cannot be retried")

// ErrPaymentProviderUnavailable: no external payment provider adapter is configured,
// so a retry cannot be honestly attempted. Handlers answer 503, never a fake
// success.
var ErrPaymentProviderUnavailable = errors.New("payment provider is unavailable")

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

// ErrNotRideDriver: the ride exists but is not assigned to this driver. It
// shares the same 404 mapping as ErrNotRideRider and repository.ErrNotFound so
// a caller cannot probe for the existence or assignment of another ride.
var ErrNotRideDriver = errors.New("ride is not assigned to this driver")

// ErrCannotCancel: the ride is in a state that can no longer transition to
// cancelled (e.g. in_progress, completed, no_driver_available). It is a state
// conflict and maps to 409 CONFLICT in the handler.
var ErrCannotCancel = errors.New("ride can no longer be cancelled")

// ErrStopProgressConflict is the state/order conflict of stop-pass progression:
// the ride is not in_progress, the stop is not the next pending intermediate
// stop, or the sequence does not identify a passable stop. It maps to 409.
var ErrStopProgressConflict = errors.New("ride stop cannot be passed in current state")

// destinationChangeable lists the statuses in which the itinerary is still
// open. It is deliberately NOT validTransitions: a destination change is a
// data mutation, not a status transition, so it must not consume an edge of
// the state machine or write a ride_events row.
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
// the estimate paths build an itinerary (api_plans/STATUS.md [fare] §5).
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
	paymentMethodID *string, paymentMethodType string) (*model.Ride, error) {

	// Explicit selection only (migration 051): exactly one of a saved
	// rider-owned payment_method_id or payment_method_type "cash". No server
	// implicit default lookup/unlink; omitted/both/invalid are validation
	// errors naming the public fields.
	hasMethodID := paymentMethodID != nil && *paymentMethodID != ""
	hasType := paymentMethodType != ""
	if hasMethodID && hasType {
		return nil, invalidf("Provide either payment_method_id or payment_method_type, not both")
	}
	if !hasMethodID && !hasType {
		return nil, invalidf("payment_method_id or payment_method_type is required")
	}
	if hasType && paymentMethodType != model.PaymentMethodTypeCash {
		return nil, invalidf("Invalid payment_method_type")
	}
	selectedMethodType := model.PaymentMethodTypeCash
	if hasMethodID {
		methodType, err := s.validatePaymentMethodOwnership(riderID, *paymentMethodID)
		if err != nil {
			return nil, err
		}
		selectedMethodType = methodType
	}
	if !hasMethodID {
		paymentMethodID = nil
	}

	// Price the ordered itinerary pickup → intermediate stops… → dropoff, so a
	// rider who adds waypoints is quoted the trip the driver actually drives
	// (api_plans/STATUS.md [fare] §3.4). The final kind='destination' row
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
		RiderID:           riderID,
		PickupLat:         pickupLat,
		PickupLng:         pickupLng,
		DropoffLat:        dropoffLat,
		DropoffLng:        dropoffLng,
		PickupAddress:     pickupAddr,
		DropoffAddress:    dropoffAddr,
		VehicleType:       vehicleType,
		IdempotencyKey:    idempotencyKey,
		BaseFare:          estimate.BaseFare,
		DistanceFare:      estimate.DistanceFare,
		TimeFare:          estimate.TimeFare,
		SurgeMultiplier:   estimate.SurgeMultiplier,
		TotalFare:         estimate.Total,
		FareRegionID:      &fareRegionID,
		FareRateID:        &fareRateID,
		FareCurrency:      &fareCurrency,
		GradeUpliftPct:    &gradeUpliftPct,
		GradeAscentM:      gradeAscentM,
		PaymentMethodID:   paymentMethodID,
		PaymentMethodType: selectedMethodType,
		PaymentStatus:     model.PaymentStatusPending,
		Stops:             stops,
	}
	// Persist the SAME snapped itinerary outcome the quote/create route used
	// (migration 052): all-or-nothing across pickup, intermediate stops and the
	// destination sentinel; estimates/uncovered itineraries clear every snap.
	applyCreateSnaps(ride, estimate.SnappedWaypoints, !estimate.IsEstimate)

	if err := s.rideRepo.CreateRide(ride); err != nil {
		return nil, fmt.Errorf("failed to create ride: %w", err)
	}
	if s.outbox != nil {
		event := rideUpdatedOutboxEvent(ride.ID, "", "pending", "rider", "", time.Now())
		s.flowOutboxEventBestEffort(context.Background(), &event)
	}
	// Snapshot the integer-minor fare breakdown + booked tax/fee rule rows on
	// the ride (api_plans/STATUS.md [fare]). Ancillary like the
	// pending event: a persistence failure is logged and never turns the
	// already committed ride creation into a client error; the receipt will
	// fail closed if the snapshot is missing (no fabricated fallback).
	if s.fareService != nil {
		if berr := s.fareService.SaveRideFareBreakdown(ride.ID, estimate); berr != nil {
			log.Printf("ride %s: failed to snapshot booked fare breakdown: %v", ride.ID, berr)
		}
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
			Version:   ride.Version,
			Status:    "pending",
			Timestamp: time.Now(),
			Pickup:    ridePickupPlaceInfo(ride),
			Dropoff:   rideDropoffPlaceInfo(ride),
		},
	})

	return ride, nil
}

// notifyCancelledFromIdempotentRepeat closes a phantom parked offer for an
// already-cancelled ride without re-notifying the rider/assigned driver. If a
// parked offer really existed, its driver is a new recipient and gets both
// ride.offer_closed (from WithdrawOffer) and the terminal ride.updated.
func (s *RideService) notifyCancelledFromIdempotentRepeat(fresh *model.Ride, actor string) {
	if s.offerWithdrawer == nil {
		return
	}
	offeredDriverID := s.offerWithdrawer.WithdrawOffer(fresh.ID, websocket.OfferClosedReasonCancelled)
	if offeredDriverID == "" {
		return
	}
	if offeredDriverID == fresh.RiderID {
		return
	}
	if fresh.DriverID != nil && *fresh.DriverID == offeredDriverID {
		return
	}
	msg := cancelledMessage(fresh, actor)
	s.hub.SendToUser(offeredDriverID, msg)
	s.notifyOffline(offeredDriverID, pushMessageForStatus("cancelled", fresh.ID))
}

// broadcastCancelled sends the terminal ride.updated(cancelled) to the rider,
// the post-write assigned driver (fresh.DriverID, never the pre-write copy),
// and the currently-offered driver when distinct, deduplicated; pushes follow
// the same recipient set (plan §4.4).
func (s *RideService) broadcastCancelled(fresh *model.Ride, actor, offeredDriverID string) {
	msg := cancelledMessage(fresh, actor)
	recipients := make([]string, 0, 3)
	seen := make(map[string]bool, 3)
	add := func(id string) {
		if id == "" || seen[id] {
			return
		}
		seen[id] = true
		recipients = append(recipients, id)
	}
	add(fresh.RiderID)
	if fresh.DriverID != nil {
		add(*fresh.DriverID)
	}
	add(offeredDriverID)

	for _, id := range recipients {
		s.hub.SendToUser(id, msg)
		// A backgrounded rider (or driver) still needs to know their ride is off.
		s.notifyOffline(id, pushMessageForStatus("cancelled", fresh.ID))
	}
}

func cancelledMessage(ride *model.Ride, actor string) websocket.OutgoingMessage {
	return websocket.OutgoingMessage{
		Type: "ride.updated",
		Data: websocket.RideUpdateData{
			RideID:      ride.ID,
			Version:     ride.Version,
			Status:      "cancelled",
			Timestamp:   time.Now(),
			CancelledBy: actor,
		},
	}
}

// serviceActor adapts the service layer's validated JWT role/caller pair into
// the immutable authz.Actor snapshot. It never grants privileged scopes: an
// unrecognized role constructs a naked actor that the policy treats as having
// no object access.
func serviceActor(role, userID string) authz.Actor {
	switch role {
	case "rider":
		return authz.NewRiderActor(userID)
	case "driver":
		return authz.NewDriverActor(userID)
	default:
		return authz.NewActor(userID, authz.Role(role))
	}
}

// refreshDriverPresenceOnCompletion re-arms the assigned driver's dispatch
// liveness when a ride completes and their profile still says "online". The
// completion path has no other presence writer, so a client that pauses its
// location stream around completion (backgrounding, foreground-service stall,
// missed stationary heartbeat) would silently age out of dispatch while the app
// still shows Online until the driver toggled offline/online. Best-effort: the
// completion is already committed and must never fail or report an error
// because of this side effect. An explicitly offline driver is never
// resurrected; a driver with no position row (or one older than
// DriverPresenceMaxAgeS) stays honestly undispatchable.
func (s *RideService) refreshDriverPresenceOnCompletion(ride *model.Ride) {
	if s == nil || s.geoRepo == nil || s.userRepo == nil || ride == nil || ride.DriverID == nil || *ride.DriverID == "" {
		return
	}
	driverID := *ride.DriverID
	driver, err := s.userRepo.FindDriverByID(driverID)
	if err != nil {
		log.Printf("[dispatch] ride %s completed but driver %s profile could not be read for presence refresh: %v", ride.ID, driverID, err)
		return
	}
	if driver == nil || driver.Status != "online" {
		return
	}
	if err := s.geoRepo.TouchDriverPresence(driverID, "online"); err != nil {
		if errors.Is(err, repository.ErrNotFound) {
			log.Printf("[dispatch] driver=%s status=online reason=no_position_on_completion: ride %s completed; "+
				"driver has no dispatchable position (never sent a fix, or the last fix is older than %ds)",
				driverID, ride.ID, repository.DriverPresenceMaxAgeS)
			return
		}
		log.Printf("[dispatch] ride %s completed but presence refresh failed for driver %s: %v", ride.ID, driverID, err)
	}
}

// AdvanceStatus transitions a ride on behalf of the assigned driver (or the
// internal proximity geofence, actor "system"). The caller identity is checked
// through the central authz ride-advance policy before the state machine runs;
// "system" is an internal transition whose driver ownership was already
// verified by EvaluateArrival.
func (s *RideService) AdvanceStatus(rideID, newStatus, actor, callerID string) (*model.Ride, error) {
	ride, err := s.rideRepo.FindByID(rideID)
	if err != nil {
		return nil, err
	}

	if actor != "system" {
		decision := authz.CanModifyRide(serviceActor(actor, callerID), *ride, authz.RideActionAdvanceStatus)
		if !decision.Allowed {
			if decision.Reason == authz.ReasonInvalidState {
				return nil, fmt.Errorf("%w: cannot transition from %s to %s", ErrInvalidTransition, ride.Status, newStatus)
			}
			if actor == "driver" {
				return nil, ErrNotRideDriver
			}
			return nil, ErrNotRideRider
		}
	}

	allowed := validTransitions[ride.Status]
	if !contains(allowed, newStatus) {
		return nil, fmt.Errorf("%w: cannot transition from %s to %s", ErrInvalidTransition, ride.Status, newStatus)
	}

	now := time.Now()
	fromStatus := ride.Status
	transitioned, updated, err := executeRideTransition(context.Background(), s.rideRepo, rideID,
		fromStatus, newStatus, actor, "", []string{fromStatus}, &now, nil)
	if err != nil {
		return nil, err
	}
	if !updated {
		return nil, fmt.Errorf("%w: %w: ride status changed from %s before %s",
			ErrTransitionConflict, repository.ErrConflict, fromStatus, newStatus)
	}

	if err := s.rideRepo.CreateEvent(&model.RideEvent{
		RideID:     rideID,
		FromStatus: fromStatus,
		ToStatus:   newStatus,
		Actor:      actor,
	}); err != nil {
		log.Printf("ride %s: failed to record %s event: %v", rideID, newStatus, err)
	}

	if transitioned != nil {
		ride = transitioned
	} else {
		ride.Status = newStatus
	}

	// A completed ride frees the driver for the next dispatch immediately.
	// Re-arm their dispatch liveness from the last known fix when their profile
	// still says "online", so a client that goes quiet around completion does
	// not silently age out of dispatch while the app shows Online. Best-effort:
	// completion is already committed and must never fail because of this.
	if newStatus == "completed" {
		s.refreshDriverPresenceOnCompletion(ride)
	}

	msg := websocket.OutgoingMessage{
		Type: "ride.updated",
		Data: websocket.RideUpdateData{
			RideID:    rideID,
			Version:   ride.Version,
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
		// Actuals (migration 021, api_plans/STATUS.md [tracking]).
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
		// api_plans/STATUS.md [fare]): recompute from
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
		var finalFareEstimate *FareEstimate
		if s.fareService != nil {
			if est, rerr := s.fareService.RecomputeActualFare(ride); rerr != nil {
				log.Printf("ride %s: completed but actual fare recompute failed; charging the booked quote: %v", rideID, rerr)
			} else if est != nil {
				finalFareEstimate = est
				finalBase, finalDistance = est.BaseFare, est.DistanceFare
				finalTime, finalTotal = est.TimeFare, est.Total
				uplift := est.GradeUpliftPct
				finalGradeUplift = &uplift
			}
		}
		// Fallback to the booked quote: if a persisted reconciling breakdown
		// exists (including a redeemed promotion discount snapshot), its integer
		// total is authoritative over the legacy float column so a discount
		// applied via the redemption ledger can never be dropped by completion.
		if finalFareEstimate == nil && s.fareService != nil {
			if booked, berr := s.fareService.GetRideFareBreakdown(rideID); berr == nil && booked != nil {
				if bookedTotal, merr := model.MinorToMajor(booked.Breakdown.TotalMinor, booked.Breakdown.Currency); merr == nil {
					finalTotal = bookedTotal
				} else {
					log.Printf("ride %s: completed but booked breakdown total is unusable; keeping booked quote total: %v", rideID, merr)
				}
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
			// Finalize the integer-minor breakdown in lockstep with the final
			// money columns; the booked rule snapshot inside the estimate keeps
			// historical rides priced against the rules they booked.
			if finalFareEstimate != nil && s.fareService != nil {
				if berr := s.fareService.SaveRideFareBreakdown(rideID, finalFareEstimate); berr != nil {
					log.Printf("ride %s: completed but final fare breakdown could not be persisted: %v", rideID, berr)
				} else {
					// Keep the in-memory ride's integer-minor total in lockstep
					// with the persisted final breakdown so payment obligation
					// and receipt/confirmation amounts agree with the locked DB
					// row (never the stale booked minor total).
					totalMinor := finalFareEstimate.Breakdown.TotalMinor
					ride.FareTotalMinor = &totalMinor
				}
			}
		}

		// Payment lifecycle (api_plans/STATUS.md [payments]):
		// attempt the optional external charge after the final fare is known.
		// A decline is recorded as payment_status=failed and does NOT undo the
		// completed ride or its driver credit; the rider can update the method
		// and retry. A persistence failure is surfaced below like a credit error
		// so a failed write never answers success.
		if perr := s.payments.ProcessCompletionPayment(context.Background(), ride, now); perr != nil {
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
			// Shared with confirmation: derive the net credit from the locked
			// authoritative integer-minor fare total (currency exponent aware)
			// and the same half-up commission helper. A net credit <= 0 (zero
			// fare, full commission, or rounding to zero) inserts no earning
			// row; confirmation knows the expected net from the same helpers
			// and records a positive-fare Cash capture/paid without waiting for
			// an earning row. A missing/invalid currency or total is a failed
			// money computation and never answers completion success.
			amountMinor, _, aerr := repository.CashRideAmountMinor(ride)
			if aerr != nil {
				creditErr = fmt.Errorf("failed to compute driver earning: %w", aerr)
				log.Printf("ride %s: completed but earnings amount could not be resolved (clients are still notified): %v", rideID, aerr)
			} else if creditCents, nerr := repository.CashNetEarningCents(amountMinor, s.payoutCommissionRate); nerr != nil {
				creditErr = fmt.Errorf("failed to compute driver earning: %w", nerr)
				log.Printf("ride %s: completed but earnings credit could not be computed (clients are still notified): %v", rideID, nerr)
			} else if creditCents > 0 {
				// Platform rides credit withdrawable 'available' earnings; Cash
				// rides credit a separate cash 'pending' earning (migration 051)
				// that the driver's receipt confirmation moves to 'confirmed'
				// and which is excluded from the withdrawable balance.
				settlementType := model.SettlementTypePlatform
				if ride.PaymentMethodType == model.PaymentMethodTypeCash {
					settlementType = model.SettlementTypeCash
				}
				if cerr := s.earnings.CreditRideEarning(*ride.DriverID, rideID, creditCents, settlementType); cerr != nil {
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
			Version:         ride.Version,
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

	// Stop-progress geofence assist: when a trip starts, evaluate the last
	// stored fix once if it is fresh (never required — the manual pass endpoint
	// remains authoritative). Runs after the ride.updated broadcast so clients
	// observe the transition first; failures are logged and swallowed.
	if newStatus == "in_progress" {
		s.evaluateStoredStopProgress(ride)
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

// PassStop is the explicit driver authority for pending stop progression
// (api_plans/STATUS.md [rides]). Only the assigned driver may
// pass the next pending intermediate stop of an in_progress ride; a repeat on an
// already-passed stop is idempotent (changed=false) and broadcasts nothing.
func (s *RideService) PassStop(rideID string, sequence int, actorRole, callerID string) (*model.RideStop, bool, error) {
	if s == nil || s.rideRepo == nil {
		return nil, false, errors.New("ride service is not configured")
	}
	ride, err := s.rideRepo.FindByID(rideID)
	if err != nil {
		return nil, false, err
	}
	decision := authz.CanModifyRide(serviceActor(actorRole, callerID), *ride, authz.RideActionPassStop)
	if !decision.Allowed {
		if decision.Reason == authz.ReasonInvalidState {
			return nil, false, fmt.Errorf("%w: status=%s", ErrStopProgressConflict, ride.Status)
		}
		return nil, false, ErrNotRideDriver
	}
	return s.passStop(ride, sequence)
}

func (s *RideService) passStop(ride *model.Ride, sequence int) (*model.RideStop, bool, error) {
	stopRepo, ok := s.rideRepo.(repository.StopProgressRepository)
	if !ok {
		return nil, false, errors.New("stop progress repository is not configured")
	}
	stop, changed, err := stopRepo.PassRideStop(ride.ID, sequence)
	if err != nil {
		if errors.Is(err, repository.ErrConflict) {
			return nil, false, fmt.Errorf("%w: %w", ErrStopProgressConflict, err)
		}
		return nil, false, err
	}
	if changed {
		s.broadcastStopProgress(ride, stop)
	}
	return stop, changed, nil
}

// broadcastStopProgress emits the dedicated ride.stop_progress frame to the
// rider and the assigned driver. It deliberately does not touch rides.version
// or overload ride.updated.
func (s *RideService) broadcastStopProgress(ride *model.Ride, stop *model.RideStop) {
	if s == nil || s.hub == nil || ride == nil || stop == nil {
		return
	}
	passedAt := time.Now().UTC()
	if stop.PassedAt != nil {
		passedAt = stop.PassedAt.UTC()
	}
	data := websocket.RideStopProgressData{
		RideID:   ride.ID,
		StopID:   stop.ID,
		Sequence: stop.Sequence,
		Status:   stop.Status,
		PassedAt: passedAt,
	}
	msg := websocket.RideStopProgressFrame{
		Type:     websocket.TypeRideStopProgress,
		RideID:   data.RideID,
		StopID:   data.StopID,
		Sequence: data.Sequence,
		Status:   data.Status,
		PassedAt: data.PassedAt,
		Data:     data,
	}
	s.hub.SendToUser(ride.RiderID, msg)
	if ride.DriverID != nil {
		s.hub.SendToUser(*ride.DriverID, msg)
	}
}

// ChangeDestination moves a ride's final destination and returns the mutated
// ride. Only the ride's own rider may do it, and only while the itinerary is
// open (enforced through authz.CanModifyRide RideActionUpdateDestination).
//
// It deliberately does NOT touch the fare snapshot: a destination change alone
// never moves the booked quote, and repricing a trip the driver has already
// started would silently change the agreed price. The completion recompute
// prices the ACTUAL driven trace against the booked card, so a mid-trip
// detour is charged by the distance actually driven, not by re-estimating the
// itinerary here. It also does not re-route: route cost stays meters and the
// routing contract is frozen, so the client re-requests the route for the new
// leg (POST /navigation/route raw waypoint body, or the legacy GET two-point
// facade).
func (s *RideService) ChangeDestination(rideID, riderID string, dest model.RideStop) (*model.Ride, error) {
	return s.ChangeDestinationWithVersion(rideID, riderID, dest, nil)
}

// ChangeDestinationWithVersion is ChangeDestination with an optional expected
// rides.version (migration 044). When the caller omits it, the version the
// service just loaded is used so a concurrent transition/destination write is
// still caught rather than silently overwriting it.
func (s *RideService) ChangeDestinationWithVersion(rideID, riderID string, dest model.RideStop, expectedVersion *int64) (*model.Ride, error) {
	ride, err := s.rideRepo.FindByID(rideID)
	if err != nil {
		return nil, err
	}
	decision := authz.CanModifyRide(authz.NewRiderActor(riderID), *ride, authz.RideActionUpdateDestination)
	if !decision.Allowed {
		switch decision.Reason {
		case authz.ReasonInvalidState:
			return nil, fmt.Errorf("%w: status=%s", ErrDestinationLocked, ride.Status)
		default:
			return nil, ErrNotRideRider
		}
	}

	// Re-snap the WHOLE itinerary from the stored raw coordinates and the new
	// destination using the shared road-edge route composition. A routing/snap
	// failure fails closed (500); an uncovered/mixed estimate clears all snaps.
	stops, err := s.rideRepo.FindStopsByRideID(rideID)
	if err != nil {
		return nil, fmt.Errorf("load ride stops for destination snap: %w", err)
	}
	snapChange, err := s.destinationSnapChange(ride, stops, dest)
	if err != nil {
		return nil, err
	}

	effectiveVersion := expectedVersion
	if effectiveVersion == nil && ride.Version > 0 {
		v := ride.Version
		effectiveVersion = &v
	}
	appliedSnapChange := repository.DestinationChange{}
	if snapRepo, ok := s.rideRepo.(destinationSnapRepo); ok {
		updated, rerr := snapRepo.ReplaceDestinationWithSnaps(context.Background(), rideID, effectiveVersion, snapChange)
		if rerr != nil {
			if errors.Is(rerr, repository.ErrConflict) {
				return nil, fmt.Errorf("%w: %w", ErrDestinationLocked, rerr)
			}
			return nil, rerr
		}
		if updated != nil {
			ride = updated
		}
		appliedSnapChange = snapChange
	} else if versioned, ok := s.rideRepo.(versionedDestinationRepo); ok {
		updated, rerr := versioned.ReplaceDestinationIfVersion(context.Background(), rideID, effectiveVersion, dest)
		if rerr != nil {
			if errors.Is(rerr, repository.ErrConflict) {
				return nil, fmt.Errorf("%w: %w", ErrDestinationLocked, rerr)
			}
			return nil, rerr
		}
		if updated != nil {
			ride = updated
		}
	} else if rerr := s.rideRepo.ReplaceDestination(rideID, dest); rerr != nil {
		if errors.Is(rerr, repository.ErrConflict) {
			return nil, fmt.Errorf("%w: %w", ErrDestinationLocked, rerr)
		}
		return nil, rerr
	}

	ride.DropoffLat = dest.Lat
	ride.DropoffLng = dest.Lng
	ride.DropoffAddress = dest.Address
	applyDestinationSnapChangeToRide(ride, appliedSnapChange)
	// The row was just written; echo the same instant so the response does not
	// advertise a stale updated_at and invite a pointless conditional update.
	if ride.UpdatedAt.IsZero() || ride.Version == 0 {
		ride.UpdatedAt = time.Now()
	}
	if s.outbox != nil {
		dedup := fmt.Sprintf("ride:%s:destination:%s:%d", rideID, time.Now().UTC().Format(time.RFC3339Nano), ride.Version)
		payload := map[string]any{
			"ride_id": rideID,
			"status":  ride.Status,
			"dropoff": map[string]any{"lat": dest.Lat, "lng": dest.Lng, "address": dest.Address},
		}
		if raw, merr := json.Marshal(payload); merr == nil {
			s.flowOutboxEventBestEffort(context.Background(), &model.OutboxEvent{
				AggregateType: "ride",
				AggregateID:   rideID,
				EventType:     "ride.destination_changed",
				Payload:       raw,
				DedupKey:      &dedup,
			})
		}
	}

	// The driver is the one who has to act on this, so both parties are told.
	// The status is echoed unchanged: this is a data mutation, not a
	// transition, and a client that keys off `status` must not see it move.
	msg := websocket.OutgoingMessage{
		Type: "ride.updated",
		Data: websocket.RideUpdateData{
			RideID:    rideID,
			Version:   ride.Version,
			Status:    ride.Status,
			Timestamp: time.Now(),
			Dropoff:   rideDropoffPlaceInfo(ride),
		},
	}
	s.hub.SendToUser(ride.RiderID, msg)
	if ride.DriverID != nil {
		s.hub.SendToUser(*ride.DriverID, msg)
	}

	return ride, nil
}

// validatePaymentMethodOwnership checks that paymentMethodID belongs to riderID
// and returns the saved method's actual card/wallet type for the ride snapshot.
// Unknown and other-rider ids collapse into repository.ErrPaymentMethodNotFound
// so the handler answers the same 404 without leaking existence.
func (s *RideService) validatePaymentMethodOwnership(riderID, paymentMethodID string) (string, error) {
	if s.paymentMethods == nil {
		return "", ErrPaymentMethodRepoUnavailable
	}
	method, err := s.paymentMethods.FindByRiderAndID(riderID, paymentMethodID)
	if err != nil {
		if errors.Is(err, repository.ErrNotFound) {
			return "", fmt.Errorf("%w: %w", repository.ErrPaymentMethodNotFound, err)
		}
		return "", err
	}
	if method == nil {
		return "", fmt.Errorf("%w: %w", repository.ErrPaymentMethodNotFound, repository.ErrNotFound)
	}
	if method.MethodType != model.PaymentMethodTypeCard && method.MethodType != model.PaymentMethodTypeWallet {
		return "", fmt.Errorf("payment method %s has unsupported type %q", paymentMethodID, method.MethodType)
	}
	return method.MethodType, nil
}

// UpdatePaymentMethod delegates to the payment domain's locked transaction.
// The selection is explicit Cash or a saved method id; completed rides are
// locked (no payment-method switch after completion).
func (s *RideService) UpdatePaymentMethod(rideID, riderID string, paymentMethodID *string, paymentMethodType string) (*model.Ride, error) {
	return s.payments.UpdatePaymentMethod(rideID, riderID, paymentMethodID, paymentMethodType)
}

// UpdatePaymentMethodWithVersion is the optimistic-concurrency variant of
// UpdatePaymentMethod (migration 044).
func (s *RideService) UpdatePaymentMethodWithVersion(rideID, riderID string, paymentMethodID *string, paymentMethodType string, expectedVersion *int64) (*model.Ride, error) {
	return s.payments.UpdatePaymentMethodWithVersion(rideID, riderID, paymentMethodID, paymentMethodType, expectedVersion)
}

// ConfirmCashReceived delegates the assigned driver's Cash payment-received
// confirmation to the payment domain's atomic transaction (migration 051).
func (s *RideService) ConfirmCashReceived(ctx context.Context, rideID, driverID string, expectedVersion *int64) (*model.Ride, error) {
	return s.payments.ConfirmCashReceived(ctx, rideID, driverID, expectedVersion)
}

// ReportCashPayment delegates the owning rider's advisory "I paid cash"
// report to the payment domain (migration 055). Only the first successful
// transition emits the canonical ride.updated frame and best-effort offline
// push to the assigned driver; repeats emit nothing.
func (s *RideService) ReportCashPayment(ctx context.Context, rideID, riderID string, expectedVersion *int64) (*model.Ride, error) {
	ride, firstReport, err := s.payments.ReportCashPayment(ctx, rideID, riderID, expectedVersion)
	if err != nil {
		return nil, err
	}
	if firstReport {
		s.notifyDriverCashPaymentReported(ride)
	}
	return ride, nil
}

// notifyDriverCashPaymentReported tells the assigned driver that the rider
// reported paying the Cash fare. It emits the canonical WS ride.updated frame
// (additive cash_payment_reported_at) and a best-effort push when the driver
// has no live socket. The report is advisory and never implies payment_status
// moved off pending.
func (s *RideService) notifyDriverCashPaymentReported(ride *model.Ride) {
	if s == nil || ride == nil || ride.DriverID == nil || *ride.DriverID == "" {
		return
	}
	driverID := *ride.DriverID
	if s.hub != nil {
		s.hub.SendToUser(driverID, websocket.OutgoingMessage{
			Type: "ride.updated",
			Data: websocket.RideUpdateData{
				RideID:                ride.ID,
				Version:               ride.Version,
				Status:                ride.Status,
				Timestamp:             time.Now(),
				PaymentStatus:         ride.PaymentStatus,
				CashPaymentReportedAt: ride.CashPaymentReportedAt,
			},
		})
	}
	s.notifyOffline(driverID, push.Message{
		Title: "Rider reported cash payment",
		Body:  "The rider reported paying the cash fare. Confirm receipt in the app.",
		Data: map[string]string{
			"type":           "ride.updated",
			"status":         ride.Status,
			"ride_id":        ride.ID,
			"payment_status": ride.PaymentStatus,
		},
	})
}

// RetryPayment delegates to the payment domain's attempt/charge path.
func (s *RideService) RetryPayment(rideID, riderID string) (*model.Ride, error) {
	return s.payments.RetryPayment(rideID, riderID)
}

// RetryCancellationFee delegates to the payment domain's explicit
// cancellation-fee retry/attempt path.
func (s *RideService) RetryCancellationFee(rideID, riderID string) (*model.Ride, error) {
	return s.payments.RetryCancellationFee(rideID, riderID)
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
