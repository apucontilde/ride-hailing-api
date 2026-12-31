package service

import (
	"context"
	"errors"
	"fmt"
	"log"
	"strconv"
	"sync"
	"sync/atomic"
	"time"

	"ride-hailing-api/internal/model"
	"ride-hailing-api/internal/repository"
	"ride-hailing-api/internal/websocket"
)

// DriverHub is the slice of *websocket.Hub that the offer path needs: push a
// message to one user, and ask whether they have a live socket.
//
// It is an interface rather than the concrete hub so the dispatch reliability
// tests can drive the exact timing the bug depends on — a socket that appears
// mid-reconnect-backoff, or never at all. Those states are the difference
// between "a driver was online" and "no drivers were nearby", and they cannot
// be reproduced reliably through a real WebSocket handshake.
//
// *websocket.Hub satisfies it, so production wiring is unchanged.
type DriverHub interface {
	IsConnected(userID string) bool
	SendToUser(userID string, msg interface{})
}

var _ DriverHub = (*websocket.Hub)(nil)

// AcceptArrivalEvaluator is the narrow seam DispatchService uses to evaluate
// proximity arrival once at accept time from the last fresh driver fix
// (api_plans/STATUS.md [arrival]). *RideService implements it.
type AcceptArrivalEvaluator interface {
	// EvaluateArrivalAtAccept advances accepted -> driver_arrived when the fix
	// is inside the arrive radius. It never runs the nearby branch or mutates
	// nearby hysteresis state, and it never panics or returns an error.
	EvaluateArrivalAtAccept(ride *model.Ride, driverID string, lat, lng float64) bool
}

const defaultAcceptFixMaxAgeS = 60

// activeOffer is one parked offer: the channel the accept/decline/withdraw
// answer arrives on, the driver it was sent to, and a generation token. The
// driver id rides along so accept/decline can be rejected unless they come from
// the candidate the offer was actually sent to (api_plans
// [dispatch]_offer_path_fixes §A4). The token makes deletion/claim conditional
// on the entry still being the one the caller owns, so a re-offered ride can
// never lose the newer offer to an older loop's defer.
type activeOffer struct {
	driverID string
	token    uint64
	ch       chan offerAnswer
}

// offerAnswer is one buffered answer to a parked offer. The channel is buffer
// size 1, so a late accept/decline/withdraw after the loop timed out can never
// block the HTTP handler or WS goroutine.
type offerAnswer struct {
	accepted bool
	err      error
}

// offerOutcome is the result of one offer attempt, so the sequential loop can
// act on the difference between "answered no", "never answered", "withdrawn",
// "the ride is no longer pending", and "never delivered" — the last one is the
// case the re-arm window exists for.
type offerOutcome int

const (
	// offerAccepted: HandleAccept committed the assignment and answered yes; the
	// loop records the accepted terminal state and stops (never re-assigns).
	offerAccepted offerOutcome = iota
	// offerAcceptFailed: HandleAccept attempted the assignment and returned an
	// error; it was already recorded as skipAcceptFailed. The loop stops and
	// lets the post-loop status check close the trace.
	offerAcceptFailed
	// offerDeclined: the candidate answered no (recorded as skipDriverDeclined).
	offerDeclined
	// offerTimedOut: the offer was delivered and never answered (recorded as
	// skipOfferTimeout), and the offered driver was told it expired.
	offerTimedOut
	// offerWithdrawn: the server withdrew the parked offer (cancel/abort); the
	// loop stops and the post-loop re-read records the terminal state.
	offerWithdrawn
	// offerNotPending: the per-candidate re-read found the ride no longer
	// pending, so no offer was sent to this candidate.
	offerNotPending
	// offerStatusReadFailed: the per-candidate re-read failed; recorded as a
	// terminal error rather than fabricating not_pending or no_drivers.
	offerStatusReadFailed
	// offerSocketAbsent: the offer was never delivered — the hub had no live
	// socket for the candidate after the fast backoff. NOT recorded as a skip:
	// the caller may park the candidate for the re-arm window instead.
	offerSocketAbsent
)

type DispatchService struct {
	rideRepo        repository.RideRepository
	geoRepo         repository.GeoRepository
	userRepo        repository.UserRepository
	navSvc          *NavigationService
	hub             DriverHub
	offerChannels   map[string]activeOffer
	offerChannelsMu sync.Mutex
	// offerTokenSeq is guarded by offerChannelsMu and increments for every
	// parked offer; activeOffer.token is the generation guard.
	offerTokenSeq uint64
	// traces records why every candidate was or was not offered the ride, so
	// "genuinely no drivers" is distinguishable from "drivers existed and were
	// skipped" (api_plans [dispatch]). See dispatch_observability.go. It is an
	// atomic pointer because observeDispatchTraces may swap it while a Dispatch
	// goroutine is reading it.
	traces atomic.Pointer[dispatchTraceRecorder]
	// arrivalEvaluator is the optional accept-time proximity arrival seam.
	// Nil (legacy/db-less wiring) keeps accept behaviour unchanged.
	arrivalEvaluator AcceptArrivalEvaluator
	// acceptFixMaxAgeS is the SQL-side freshness gate for accept-time
	// evaluation (GEOFENCE_ACCEPT_FIX_MAX_AGE_S; default 60s). <= 0 skips
	// accept-time evaluation entirely (fail-closed ops rollback).
	acceptFixMaxAgeS float64
	// outcomeObserver is the optional metrics hook for dispatch attempt
	// outcomes (no_candidates, accepted, search_failed, ...).
	outcomeObserver func(rideID, outcome string, candidates int)
	// areaLabeler resolves coarse pre-accept area labels from seeded places
	// (api_plans/STATUS.md [offer]). Nil omits both labels.
	areaLabeler AreaLabeler
	// payoutCommissionRate is PAYOUT_COMMISSION_RATE, used to compute the
	// offer snapshot's server-owned estimated driver payout.
	payoutCommissionRate float64
}

// SetOutcomeObserver wires the dispatch offer outcome metrics hook.
func (s *DispatchService) SetOutcomeObserver(observer func(rideID, outcome string, candidates int)) {
	if s != nil {
		s.outcomeObserver = observer
	}
}

func (s *DispatchService) notifyOutcome(t dispatchTrace) {
	if s != nil && s.outcomeObserver != nil {
		s.outcomeObserver(t.RideID, t.Outcome(), t.Candidates)
	}
}

// SetArrivalEvaluator installs the accept-time proximity arrival seam. Called
// at wiring time after both services exist.
func (s *DispatchService) SetArrivalEvaluator(e AcceptArrivalEvaluator) {
	s.arrivalEvaluator = e
}

// SetAcceptFixMaxAgeS installs the accept-time freshness gate in seconds.
// A non-positive value skips accept-time evaluation (fail-closed).
func (s *DispatchService) SetAcceptFixMaxAgeS(seconds float64) {
	s.acceptFixMaxAgeS = seconds
}

// SetPayoutCommissionRate installs the payout commission used for the
// estimated driver payout in the ride.offer snapshot.
func (s *DispatchService) SetPayoutCommissionRate(rate float64) {
	s.payoutCommissionRate = rate
}

// SetAreaLabeler installs the optional coarse area-label resolver for the
// ride.offer snapshot. Nil (or a nil labeler result) omits the labels.
func (s *DispatchService) SetAreaLabeler(labeler AreaLabeler) {
	s.areaLabeler = labeler
}

func NewDispatchService(rideRepo repository.RideRepository, geoRepo repository.GeoRepository, userRepo repository.UserRepository, hub DriverHub, navSvc *NavigationService) *DispatchService {
	s := &DispatchService{
		rideRepo:         rideRepo,
		geoRepo:          geoRepo,
		userRepo:         userRepo,
		navSvc:           navSvc,
		hub:              hub,
		offerChannels:    make(map[string]activeOffer),
		acceptFixMaxAgeS: defaultAcceptFixMaxAgeS,
	}
	s.traces.Store(newDispatchTraceRecorder(func(t dispatchTrace) {
		logDispatchTrace(t)
		s.notifyOutcome(t)
	}))
	return s
}

// traceRecorder returns the attempt recorder. Every method on it tolerates a nil
// receiver, so a service built without one still dispatches.
func (s *DispatchService) traceRecorder() *dispatchTraceRecorder {
	return s.traces.Load()
}

// observeDispatchTraces replaces the terminal-line observer. It is a TEST-ONLY
// hook, called before Dispatch: swapping the recorder while an attempt is in
// flight abandons that attempt's evidence, because the new recorder has never
// seen its begin(). Production leaves the logging observer in place.
func (s *DispatchService) observeDispatchTraces(observer func(dispatchTrace)) {
	s.traces.Store(newDispatchTraceRecorder(observer))
}

type RideRequest struct {
	RideID      string
	PickupLat   float64
	PickupLng   float64
	VehicleType string
}

func (s *DispatchService) Dispatch(ride *model.Ride) error {
	searchRadii := []float64{500, 1000, 2000, 5000, 10000}
	const maxLimit = 5

	for i, radius := range searchRadii {
		drivers, err := s.geoRepo.FindNearbyDrivers(ride.PickupLat, ride.PickupLng, radius, maxLimit)
		if err != nil {
			// A search failure is NOT "no drivers": reporting it as such would
			// tell support the service area was empty when the database was
			// unreachable. Record it as its own outcome and still let the
			// handler answer 5xx, which the ride service turns into a failed
			// create rather than a ride nobody will ever serve.
			s.traceRecorder().begin(ride.ID, 0)
			s.traceRecorder().noteSearchError(ride.ID, err)
			s.traceRecorder().end(ride.ID)
			return err
		}

		if len(drivers) > 0 {
			logSearchRounds(ride.ID, searchRadii[:i+1], len(drivers))
			s.traceRecorder().begin(ride.ID, len(drivers))
			go func() {
				// Safety net: if the offer loop unwinds without reaching one of
				// its explicit terminal states (a panic, or a future early
				// return), the attempt is still closed and published with a
				// terminal outcome instead of leaking. On the normal paths the
				// trace is already ended, so this is a no-op.
				defer s.traceRecorder().abortIfOpen(ride.ID, errDispatchAborted)
				s.sendRequestsSequentially(ride, drivers)
			}()
			return nil
		}
	}

	// Genuinely nobody: no online, fresh, in-radius driver at any radius.
	logSearchRounds(ride.ID, searchRadii, 0)
	s.traceRecorder().begin(ride.ID, 0)
	s.finishWithoutDriver(ride)
	return nil
}

// finishWithoutDriver closes out a ride that found nobody.
//
// The terminal trace is published from a defer, so it is emitted on EVERY path
// — including one where the status write fails — but only AFTER the write has
// settled, so a support query never sees a completed trace for an outcome that
// is still being decided. A failed write records its cause on the trace
// (terminal_err, outcome=terminal_write_failed), so the one support line can
// tell "our write failed" from a genuinely empty search.
//
// A failed write ABORTS here: the ride is still pending in the database, so
// pushing no_driver_available would tell the rider their ride is dead while the
// stored state says otherwise. Leaving it pending is what lets the ride service
// retry or expire it later.
func (s *DispatchService) finishWithoutDriver(ride *model.Ride) {
	defer func() {
		s.traceRecorder().end(ride.ID)
	}()

	transitioned, updated, err := executeRideTransition(context.Background(), s.rideRepo, ride.ID,
		"pending", "no_driver_available", "system", "", []string{"pending"}, nil, nil)
	if err != nil {
		s.traceRecorder().noteTerminalError(ride.ID, fmt.Errorf("persist no_driver_available: %w", err))
		log.Printf("ride %s: failed to persist no_driver_available: %v "+
			"(not pushing the rider a status the database does not hold)", ride.ID, err)
		return
	}
	if !updated {
		s.traceRecorder().noteNotPending(ride.ID)
		log.Printf("ride %s: not marking no_driver_available: ride is no longer pending", ride.ID)
		return
	}
	if transitioned != nil {
		ride = transitioned
	}
	s.pushNoDriverAvailable(ride)
}

func (s *DispatchService) pushNoDriverAvailable(ride *model.Ride) {
	s.hub.SendToUser(ride.RiderID, websocket.OutgoingMessage{
		Type: "ride.updated",
		Data: websocket.RideUpdateData{
			RideID:    ride.ID,
			Version:   ride.Version,
			Status:    "no_driver_available",
			Timestamp: time.Now(),
		},
	})
}

// sendRequestsSequentially offers the ride to each candidate in turn. A
// candidate whose socket is absent after the fast backoff is PARKED for the
// re-arm window (socketRearmWindow) rather than dropped: the offer loop
// re-checks parked candidates between rounds, and only gives up — with one
// honest skipSocketNotConnected — when the window elapses without a socket.
// That is the server-side half of bug #11 (api_plans
// [dispatch]_offer_path_fixes §A3): a driver whose reconnect lands after the
// ~450 ms fast backoff but inside the window still gets the offer.
//
// The loop NEVER writes the assignment itself. HandleAccept is the single
// accept funnel (used by both WS and HTTP) and performs the authoritative
// acceptRide write; the loop only records the received offerAnswer outcome.
// Before every offer attempt (first round and every re-arm round) the ride is
// re-read so a cancelled/accepted ride never gets a later misleading offer
// (api_plans/api_plans/STATUS.md [rides] §3.4).
func (s *DispatchService) sendRequestsSequentially(ride *model.Ride, drivers []model.NearbyDriverResult) {
	rearmDeadline := time.Now().Add(socketRearmWindow)
	type parkedCandidate struct {
		driverID string
		attempt  int
		driver   model.NearbyDriverResult
	}
	var parked []parkedCandidate
	// Per-ride offer snapshot base (trip route, stops, labels, payout) is
	// computed once per dispatch attempt and reused for each candidate; only
	// the pickup route and timer deadline vary per candidate.
	plan := &offerAttemptPlan{}

	stop := false
	// done means the terminal state was already recorded and the attempt must
	// return immediately (accepted success or pre-offer status-read failure);
	// it must NOT fall through to the post-loop no_driver_available write.
	done := false
	handleOutcome := func(driverID string, attempt, total int, outcome offerOutcome, offerErr error) {
		switch outcome {
		case offerAccepted:
			// HandleAccept already committed the assignment (exactly once) and
			// broadcast; the trace closes here with its own outcome.
			s.traceRecorder().noteAccepted(ride.ID)
			s.traceRecorder().end(ride.ID)
			stop = true
			done = true
		case offerAcceptFailed, offerNotPending:
			// The authoritative accept failed, or the per-candidate re-read
			// saw a non-pending ride: stop offering and let the post-loop
			// re-read record the terminal state. The accept failure was already
			// recorded as skipAcceptFailed.
			stop = true
		case offerWithdrawn:
			s.traceRecorder().noteWithdrawn(ride.ID)
			stop = true
		case offerStatusReadFailed:
			s.traceRecorder().noteTerminalError(ride.ID, fmt.Errorf("check ride before offer: %w", offerErr))
			s.traceRecorder().end(ride.ID)
			stop = true
			done = true
		case offerSocketAbsent:
			// Park instead of dropping: the reconnect may still land inside
			// the re-arm window. The park is logged with its own verb so the
			// socket-wait count and the skip tally both stay exact.
			logOfferRearm(ride.ID, driverID, attempt, total,
				"socket absent after fast backoff; parked for the re-arm window")
			parked = append(parked, parkedCandidate{driverID: driverID, attempt: attempt, driver: drivers[attempt-1]})
		case offerDeclined, offerTimedOut:
			// Both were recorded inside offerRideToDriver; keep going.
		}
	}

	for i, d := range drivers {
		if stop {
			break
		}
		attempt := i + 1
		outcome, offerErr := s.offerRideToDriver(ride.ID, d, attempt, len(drivers), true, plan)
		handleOutcome(d.DriverID, attempt, len(drivers), outcome, offerErr)
	}
	if done {
		return
	}

	// Re-arm rounds: re-check the parked candidates until the window elapses.
	// The deadline gates only the WAITING for a socket — a parked candidate
	// that shows up is offered regardless of how much of the window the
	// earlier candidates consumed.
	for len(parked) > 0 && !stop {
		remaining := time.Until(rearmDeadline)
		if remaining <= 0 {
			for _, p := range parked {
				s.recordSkip(ride.ID, p.driverID, p.attempt, len(drivers), skipSocketNotConnected,
					fmt.Sprintf("no socket after %d checks over %s; %s re-arm window elapsed",
						socketBackoffAttempts,
						time.Duration(socketBackoffAttempts-1)*socketBackoffDelay,
						socketRearmWindow))
			}
			break
		}
		wait := socketRearmPoll
		if remaining < wait {
			wait = remaining
		}
		time.Sleep(wait)

		var stillParked []parkedCandidate
		for _, p := range parked {
			if stop {
				break
			}
			if !s.hub.IsConnected(p.driverID) {
				stillParked = append(stillParked, p)
				continue
			}
			// withBackoff=false: presence was just confirmed, so the fast
			// backoff would only add latency (and extra socket-wait lines).
			outcome, offerErr := s.offerRideToDriver(ride.ID, p.driver, p.attempt, len(drivers), false, plan)
			switch outcome {
			case offerAccepted:
				s.traceRecorder().noteAccepted(ride.ID)
				s.traceRecorder().end(ride.ID)
				return
			case offerAcceptFailed, offerNotPending:
				stop = true
			case offerWithdrawn:
				s.traceRecorder().noteWithdrawn(ride.ID)
				stop = true
			case offerStatusReadFailed:
				s.traceRecorder().noteTerminalError(ride.ID, fmt.Errorf("check ride before offer: %w", offerErr))
				s.traceRecorder().end(ride.ID)
				return
			case offerSocketAbsent:
				// Disconnected again between the check and the send; keep it
				// parked for the rest of the window.
				stillParked = append(stillParked, p)
			case offerDeclined, offerTimedOut:
				// Recorded inside offerRideToDriver; drop from the parked set.
			}
		}
		parked = stillParked
	}
	if done {
		return
	}

	current, err := s.rideRepo.FindByID(ride.ID)
	switch {
	case err != nil:
		// An unexpected exit: the status read failed, so we cannot know whether
		// the ride is still pending. Recording not_pending here would be a lie;
		// record the failure as this attempt's terminal outcome instead.
		s.traceRecorder().noteTerminalError(ride.ID, fmt.Errorf("check ride after dispatch: %w", err))
	case current != nil && current.Status == "pending":
		s.finishWithoutDriver(ride)
		return
	default:
		// The ride is no longer pending (accepted elsewhere, cancelled): nobody
		// to tell, but the trace still has to be closed with its own outcome so
		// a support query does not wait forever on an open attempt.
		s.traceRecorder().noteNotPending(ride.ID)
	}
	s.traceRecorder().end(ride.ID)
}

// offerAttemptPlan caches the per-ride offer snapshot base across candidates
// within one dispatch attempt (api_plans/STATUS.md [offer]).
type offerAttemptPlan struct {
	ready bool
	base  OfferSnapshotBase
}

// offerRideToDriver delivers the offer to one candidate and waits for the
// answer. withBackoff=true runs the fast hub poll first (round one); false is
// used by the re-arm rounds, where presence was just confirmed.
//
// Immediately before parking/sending the offer it re-reads the ride and refuses
// to offer a ride whose status is no longer pending. That per-candidate check
// is what stops the loop from sending a misleading offer between candidates
// after an accept or cancel committed; the conditional Accept/Update writes
// remain the security authority.
func (s *DispatchService) offerRideToDriver(rideID string, candidate model.NearbyDriverResult, attempt, total int, withBackoff bool, plan *offerAttemptPlan) (offerOutcome, error) {
	driverID := candidate.DriverID
	// A DB-fresh driver whose socket is not in the hub yet is RETRIED, not
	// skipped: the hub registers a client a moment after the /ws handshake, and
	// a reconnect re-enters that window. The hard skip is what made the search
	// and the offer loop disagree. Exhausting the fast backoff does NOT record
	// a skip — the caller decides between parking and giving up.
	if withBackoff && !s.waitForSocket(rideID, driverID, attempt, total) {
		return offerSocketAbsent, nil
	}

	// Per-candidate fresh read: never send ride.offer for a terminal ride.
	current, err := s.rideRepo.FindByID(rideID)
	if err != nil {
		return offerStatusReadFailed, err
	}
	if current == nil || current.Status != "pending" {
		return offerNotPending, nil
	}

	timeout := offerTimeout
	if plan == nil {
		plan = &offerAttemptPlan{}
	}
	builder := NewOfferSnapshotBuilder(s.navSvc, s.areaLabeler)
	if !plan.ready {
		stops, stopsErr := s.rideRepo.FindStopsByRideID(rideID)
		stopsLoaded := stopsErr == nil
		if stopsErr != nil {
			log.Printf("ride %s: offer snapshot stops unavailable (omitting stops_count and trip metrics): %v", rideID, stopsErr)
		}
		plan.base = builder.BuildBase(current, stops, stopsLoaded, s.payoutCommissionRate)
		plan.ready = true
	}
	// Expiry is the actual server timer deadline: the timer below waits until
	// exactly this instant, and the snapshot carries the same timestamp plus
	// the total TTL seconds for the client's progress bar.
	expiresAt := time.Now().UTC().Add(timeout)
	snapshot := builder.Build(plan.base, &candidate, expiresAt, timeout)

	offer := activeOffer{driverID: driverID, ch: make(chan offerAnswer, 1)}

	s.offerChannelsMu.Lock()
	s.offerTokenSeq++
	offer.token = s.offerTokenSeq
	previous, replaced := s.offerChannels[rideID]
	s.offerChannels[rideID] = offer
	s.offerChannelsMu.Unlock()

	if replaced {
		// A stale parked offer for this ride is superseded; tell its driver and
		// stop its wait so it can never act on the new generation.
		s.hub.SendToUser(previous.driverID, offerClosedMessage(rideID, websocket.OfferClosedReasonWithdrawn))
		sendOfferAnswer(previous.ch, offerAnswer{accepted: false, err: ErrOfferWithdrawn})
	}

	defer func() {
		s.offerChannelsMu.Lock()
		if cur, ok := s.offerChannels[rideID]; ok && cur.token == offer.token {
			delete(s.offerChannels, rideID)
		}
		s.offerChannelsMu.Unlock()
	}()

	// WithdrawOffer/Decline/ Accept may have claimed this generation between
	// registration and the send; never emit ride.offer after the server already
	// closed it.
	s.offerChannelsMu.Lock()
	cur, stillOurs := s.offerChannels[rideID]
	s.offerChannelsMu.Unlock()
	if !stillOurs || cur.token != offer.token {
		return offerWithdrawn, ErrOfferWithdrawn
	}

	s.hub.SendToUser(driverID, websocket.OutgoingMessage{
		Type: "ride.offer",
		Data: snapshot,
	})

	timer := time.NewTimer(time.Until(expiresAt))
	defer timer.Stop()
	select {
	case result := <-offer.ch:
		return s.classifyOfferAnswer(rideID, driverID, attempt, total, result)
	case <-timer.C:
		if !s.deleteOfferIfToken(rideID, offer.token) {
			// Another path (HandleAccept/DeclineOffer/WithdrawOffer) claimed
			// the parked offer under the lock and is guaranteed to send exactly
			// one answer on the buffered channel; wait for that authoritative
			// outcome instead of recording a false timeout.
			result := <-offer.ch
			return s.classifyOfferAnswer(rideID, driverID, attempt, total, result)
		}
		s.hub.SendToUser(driverID, offerClosedMessage(rideID, websocket.OfferClosedReasonExpired))
		s.recordSkip(rideID, driverID, attempt, total, skipOfferTimeout,
			fmt.Sprintf("no answer within %s", timeout))
		return offerTimedOut, nil
	}
}

func (s *DispatchService) classifyOfferAnswer(rideID, driverID string, attempt, total int, result offerAnswer) (offerOutcome, error) {
	if result.accepted {
		return offerAccepted, nil
	}
	if result.err != nil {
		if errors.Is(result.err, ErrOfferWithdrawn) {
			return offerWithdrawn, result.err
		}
		detail := "accept failed"
		if errIsConflict(result.err) {
			detail = "another driver already took the ride"
		}
		s.recordSkip(rideID, driverID, attempt, total, skipAcceptFailed, detail)
		log.Printf("failed to accept ride %s for driver %s: %v", rideID, driverID, result.err)
		return offerAcceptFailed, result.err
	}
	s.recordSkip(rideID, driverID, attempt, total, skipDriverDeclined, "driver declined")
	return offerDeclined, nil
}

// deleteOfferIfToken removes the parked offer for rideID only if it is still
// the generation identified by token. It reports whether this caller removed it.
func (s *DispatchService) deleteOfferIfToken(rideID string, token uint64) bool {
	s.offerChannelsMu.Lock()
	defer s.offerChannelsMu.Unlock()
	cur, ok := s.offerChannels[rideID]
	if !ok || cur.token != token {
		return false
	}
	delete(s.offerChannels, rideID)
	return true
}

// sendOfferAnswer delivers at most one answer onto the buffered channel without
// ever blocking (a late answer after the loop timed out is dropped harmlessly).
func sendOfferAnswer(ch chan offerAnswer, answer offerAnswer) {
	select {
	case ch <- answer:
	default:
	}
}

func offerClosedMessage(rideID, reason string) websocket.OutgoingMessage {
	return websocket.OutgoingMessage{
		Type: websocket.TypeRideOfferClosed,
		Data: websocket.OfferClosedData{
			RideID: rideID,
			Reason: reason,
		},
	}
}

// ErrNoActiveOffer is returned when an accept/decline names a ride with no
// offer parked for the asking driver — either the offer already
// expired/was answered, or no offer ever existed. Handlers map it to 404; it
// must never become a 2xx lie (api_plans [dispatch]_offer_path_fixes §A4,
// api_plans/STATUS.md [rides] §4.2).
var ErrNoActiveOffer = websocket.ErrNoActiveOffer

// ErrNotOffered is returned when a live offer exists for the ride but belongs
// to a different candidate. The parked offer is left untouched and no
// assignment is attempted (closes the force-assign hole, plan §4.1 step 3).
var ErrNotOffered = websocket.ErrNotOffered

// ErrOfferWithdrawn is the sentinel placed on a parked offer's answer channel
// by WithdrawOffer/supersede paths so the dispatch loop stops immediately
// instead of waiting the full offer timeout.
var ErrOfferWithdrawn = errors.New("offer withdrawn")

// HandleAccept is the ONE accept funnel used by both the WebSocket hub and the
// HTTP handler (api_plans/api_plans/STATUS.md [rides] §4.1). It validates
// that driverID is the actually-offered candidate, claims the parked offer so
// it cannot be accepted twice, runs the sole authoritative acceptRide write
// exactly once, answers the parked channel with the outcome, and returns the
// error to the caller for HTTP/WS error mapping.
func (s *DispatchService) HandleAccept(driverID, rideID string) error {
	s.offerChannelsMu.Lock()
	offer, ok := s.offerChannels[rideID]
	if !ok {
		s.offerChannelsMu.Unlock()
		return ErrNoActiveOffer
	}
	if offer.driverID != driverID {
		s.offerChannelsMu.Unlock()
		return ErrNotOffered
	}
	// Claim the offer under the lock: delete it so no second accept/decline/
	// withdraw can act on the same generation.
	delete(s.offerChannels, rideID)
	s.offerChannelsMu.Unlock()

	err := s.acceptRide(rideID, driverID)
	sendOfferAnswer(offer.ch, offerAnswer{accepted: err == nil, err: err})
	if err != nil {
		s.notifyAcceptFailureTerminalState(driverID, rideID)
	}
	return err
}

// notifyAcceptFailureTerminalState re-reads the ride after a failed accept and,
// when it is no longer pending (e.g. a concurrent cancel or another driver's
// assignment committed first), sends the accepting driver a terminal
// ride.updated for the current status. This covers the cancel-vs-accept race
// when the accept funnel already claimed the offer before cancel could withdraw
// it (plan §3.3 / §4.1 step 7).
func (s *DispatchService) notifyAcceptFailureTerminalState(driverID, rideID string) {
	current, err := s.rideRepo.FindByID(rideID)
	if err != nil {
		log.Printf("ride %s: could not re-read status after failed accept by driver %s: %v", rideID, driverID, err)
		return
	}
	if current == nil || current.Status == "pending" {
		return
	}
	s.hub.SendToUser(driverID, websocket.OutgoingMessage{
		Type: "ride.updated",
		Data: websocket.RideUpdateData{
			RideID:    rideID,
			Version:   current.Version,
			Status:    current.Status,
			Timestamp: time.Now(),
		},
	})
}

// HandleDecline is the WebSocket adapter: a ride.decline frame is log-and-
// ignore, exactly as before, but it now goes through DeclineOffer so the WS
// and HTTP paths share one decline funnel (and one driver-match check).
func (s *DispatchService) HandleDecline(driverID, rideID string) {
	if err := s.DeclineOffer(driverID, rideID); err != nil {
		log.Printf("ride %s: websocket decline from driver %s ignored: %v", rideID, driverID, err)
	}
}

// DeclineOffer signals the active offer for rideID as declined, but only when
// the offer was sent to driverID: a different candidate (or a stranger) naming
// the ride gets ErrNoActiveOffer and the offer is left untouched. The WS path
// (HandleDecline) and the HTTP decline endpoint (handler.RideHandler.DeclineRide)
// both funnel through here, so one decline is recorded per offer either way.
// The offer is claimed under the lock, the driver receives the canonical
// ride.offer_closed{reason:"declined"} frame, and the loop is woken with the
// declined answer.
func (s *DispatchService) DeclineOffer(driverID, rideID string) error {
	s.offerChannelsMu.Lock()
	offer, ok := s.offerChannels[rideID]
	if !ok || offer.driverID != driverID {
		s.offerChannelsMu.Unlock()
		return ErrNoActiveOffer
	}
	delete(s.offerChannels, rideID)
	s.offerChannelsMu.Unlock()

	s.hub.SendToUser(driverID, offerClosedMessage(rideID, websocket.OfferClosedReasonDeclined))
	sendOfferAnswer(offer.ch, offerAnswer{accepted: false})
	return nil
}

// WithdrawOffer closes the parked offer for rideID (if any), sends the offered
// driver the canonical ride.offer_closed frame with reason, wakes the dispatch
// loop immediately via the buffered answer channel, and returns the offered
// driver's ID ("" when no offer was parked). It is the RideService seam called
// on cancellation (plan §3.2).
func (s *DispatchService) WithdrawOffer(rideID, reason string) string {
	s.offerChannelsMu.Lock()
	offer, ok := s.offerChannels[rideID]
	if !ok {
		s.offerChannelsMu.Unlock()
		return ""
	}
	delete(s.offerChannels, rideID)
	s.offerChannelsMu.Unlock()

	s.hub.SendToUser(offer.driverID, offerClosedMessage(rideID, reason))
	sendOfferAnswer(offer.ch, offerAnswer{accepted: false, err: ErrOfferWithdrawn})
	return offer.driverID
}

// acceptRide performs the authoritative assignment write. It is unexported and
// only HandleAccept may call it (api_plans/api_plans/STATUS.md [rides] §4.1),
// so every accept goes through one driver-matched funnel and exactly once.
func (s *DispatchService) acceptRide(rideID, driverID string) error {
	ride, err := s.rideRepo.FindByID(rideID)
	if err != nil {
		return err
	}

	if ride.Status != "pending" {
		return errConflict
	}

	var acceptedRide *model.Ride
	if withOutbox, ok := s.rideRepo.(assignDriverOutboxRepo); ok {
		event := rideUpdatedOutboxEvent(rideID, "pending", "accepted", "driver", "", time.Now())
		updated, err := withOutbox.AssignDriverWithOutbox(context.Background(), rideID, driverID, []model.OutboxEvent{event})
		if err != nil {
			return err
		}
		acceptedRide = updated
	} else if err := s.rideRepo.AssignDriver(rideID, driverID); err != nil {
		return err
	}
	acceptedVersion := ride.Version
	if acceptedRide != nil && acceptedRide.Version > 0 {
		acceptedVersion = acceptedRide.Version
	} else if acceptedRide == nil {
		// Legacy/fake repositories only report the write error; re-read the
		// committed row so the broadcast still carries its authoritative version.
		if fresh, ferr := s.rideRepo.FindByID(rideID); ferr == nil && fresh != nil && fresh.Version > 0 {
			acceptedVersion = fresh.Version
		}
	}

	if err := s.rideRepo.CreateEvent(&model.RideEvent{
		RideID:     rideID,
		FromStatus: "pending",
		ToStatus:   "accepted",
		Actor:      "driver",
	}); err != nil {
		log.Printf("ride %s: failed to record accepted event: %v", rideID, err)
	}

	driver, _ := s.userRepo.FindDriverByID(driverID)
	// Fetch the last known fix once: it feeds the accepted driver card/ETA and
	// the accept-time arrival freshness gate, even when FindDriverByID failed.
	var loc *model.NearbyDriverResult
	if s.geoRepo != nil {
		loc, _ = s.geoRepo.GetDriverLocation(driverID)
	}
	// Real driver→pickup ETA (US-6): the rider sees how long until
	// the matched driver arrives, computed from the live route engine.
	// Falls back to the placeholder 300s only when routing or the driver
	// location is unavailable.
	etaSeconds := 300
	var driverInfo *websocket.DriverInfo
	if driver != nil {
		rating, _ := strconv.ParseFloat(driver.RatingSummary, 64)
		vehicle, _ := s.rideRepo.FindVehicleByDriverID(driverID)
		var vehicleInfo *websocket.VehicleInfo
		if vehicle != nil {
			vehicleInfo = &websocket.VehicleInfo{
				Make:        vehicle.Make,
				Model:       vehicle.Model,
				Color:       vehicle.Color,
				PlateNumber: vehicle.PlateNumber,
			}
		}
		var locInfo *websocket.LatLng
		if loc != nil {
			locInfo = &websocket.LatLng{
				Lat:     loc.Lat,
				Lng:     loc.Lng,
				Heading: loc.Heading,
			}
			if s.navSvc != nil {
				pickupLat, pickupLng := ride.EffectivePickup()
				if route, err := s.navSvc.GetRoute(loc.Lat, loc.Lng, pickupLat, pickupLng); err == nil && route.DurationSecs > 0 {
					etaSeconds = route.DurationSecs
				}
			}
		}
		driverInfo = &websocket.DriverInfo{
			ID:        driver.UserID,
			FirstName: driver.FirstName,
			PhotoURL:  driver.PhotoURL,
			Rating:    rating,
			Vehicle:   vehicleInfo,
			Location:  locInfo,
		}
	}

	pickup := ridePickupPlaceInfo(ride)
	dropoff := rideDropoffPlaceInfo(ride)

	msg := websocket.OutgoingMessage{
		Type: "ride.updated",
		Data: websocket.RideUpdateData{
			RideID:     rideID,
			Version:    acceptedVersion,
			Status:     "accepted",
			Timestamp:  time.Now(),
			Driver:     driverInfo,
			Pickup:     pickup,
			Dropoff:    dropoff,
			EtaSeconds: etaSeconds,
		},
	}
	s.hub.SendToUser(ride.RiderID, msg)
	s.hub.SendToUser(driverID, msg)

	// Accept-time proximity arrival (api_plans/STATUS.md [arrival]):
	// evaluate once from the last fresh fix AFTER the accepted broadcast so the
	// wire order is accepted then driver_arrived (D3=A). Freshness is the
	// SQL-side AgeS (D2=A); maxAge <= 0 skips evaluation (fail-closed), and the
	// evaluator itself no-ops when the global arrival_geofence flag is off. The
	// in-memory ride still holds the pre-assign pending copy, so mirror the
	// committed accepted state before invoking the evaluator. Best-effort: the
	// accept is already authoritative and must never fail on evaluation.
	if s.arrivalEvaluator != nil && s.acceptFixMaxAgeS > 0 {
		switch {
		case loc == nil:
			log.Printf("ride %s: accept-time arrival skipped: no driver fix for %s", rideID, driverID)
		case loc.AgeS > s.acceptFixMaxAgeS:
			log.Printf("ride %s: accept-time arrival skipped: fix age %.3fs exceeds %.3fs",
				rideID, loc.AgeS, s.acceptFixMaxAgeS)
		default:
			ride.Status = "accepted"
			ride.DriverID = &driverID
			_ = s.arrivalEvaluator.EvaluateArrivalAtAccept(ride, driverID, loc.Lat, loc.Lng)
		}
	}

	return nil
}

var errConflict = &DispatchConflictError{Message: "ride was already accepted by another driver"}

type DispatchConflictError struct {
	Message string
}

func (e *DispatchConflictError) Error() string {
	return e.Message
}

// Unwrap makes the in-process conflict satisfy errors.Is(err, repository.ErrConflict)
// as well, so both HTTP and WS classification share one predicate.
func (e *DispatchConflictError) Unwrap() error {
	return repository.ErrConflict
}
