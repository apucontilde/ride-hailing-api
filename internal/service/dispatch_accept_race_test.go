package service

import (
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"testing"
	"time"

	"ride-hailing-api/internal/model"
	"ride-hailing-api/internal/repository"
	"ride-hailing-api/internal/websocket"
)

func (r *fakeRideRepo) setStatus(status string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.status = status
}

func (h *fakeHub) offersSentTo(userID string) int {
	h.mu.Lock()
	defer h.mu.Unlock()
	n := 0
	for i, om := range h.sent {
		if i < len(h.sendTo) && h.sendTo[i] == userID && om.Type == "ride.offer" {
			n++
		}
	}
	return n
}

func (h *fakeHub) offerClosedReasonsTo(userID string) []string {
	h.mu.Lock()
	defer h.mu.Unlock()
	var out []string
	for i, om := range h.sent {
		if i >= len(h.sendTo) || h.sendTo[i] != userID || om.Type != websocket.TypeRideOfferClosed {
			continue
		}
		if data, ok := om.Data.(websocket.OfferClosedData); ok {
			out = append(out, data.Reason)
		}
	}
	return out
}

func awaitParkedOffer(t *testing.T, svc *DispatchService, rideID string) activeOffer {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		svc.offerChannelsMu.Lock()
		offer, ok := svc.offerChannels[rideID]
		svc.offerChannelsMu.Unlock()
		if ok {
			return offer
		}
		time.Sleep(2 * time.Millisecond)
	}
	t.Fatalf("no parked offer for ride %s within 5s", rideID)
	return activeOffer{}
}

func TestHandleAcceptRejectsOtherDriver(t *testing.T) {
	geo := &fakeGeoRepo{drivers: []model.NearbyDriverResult{{DriverID: "driver-a"}}}
	ride := &fakeRideRepo{}
	hub := newFakeHub("driver-a")
	svc := newTestDispatch(geo, ride, hub)
	traces := collectTraces(svc, 1)

	const rideID = "ride-force-assign"
	if err := svc.Dispatch(pendingRide(rideID)); err != nil {
		t.Fatalf("Dispatch: %v", err)
	}
	offer := awaitParkedOffer(t, svc, rideID)
	if offer.driverID != "driver-a" {
		t.Fatalf("offered driver = %q, want driver-a", offer.driverID)
	}

	err := svc.HandleAccept("driver-b", rideID)
	if !errors.Is(err, ErrNotOffered) {
		t.Fatalf("HandleAccept(other) = %v, want ErrNotOffered", err)
	}
	if got := ride.assignmentLog(); len(got) != 0 {
		t.Fatalf("assignments after foreign accept = %v, want none (force-assign hole)", got)
	}
	svc.offerChannelsMu.Lock()
	still, ok := svc.offerChannels[rideID]
	svc.offerChannelsMu.Unlock()
	if !ok || still.driverID != "driver-a" || still.token != offer.token {
		t.Fatalf("parked offer was touched by foreign accept: ok=%v offer=%+v", ok, still)
	}

	if err := svc.HandleAccept("driver-a", rideID); err != nil {
		t.Fatalf("offered driver accept: %v", err)
	}
	if got := ride.assignmentLog(); len(got) != 1 || got[0] != "driver-a" {
		t.Fatalf("assignments = %v, want [driver-a]", got)
	}
	tr := awaitTrace(t, traces)
	if tr.Outcome() != "accepted" {
		t.Errorf("trace outcome = %q, want accepted", tr.Outcome())
	}
}

func TestAcceptAssignsExactlyOnce(t *testing.T) {
	geo := &fakeGeoRepo{drivers: []model.NearbyDriverResult{{DriverID: "driver-a"}}}
	ride := &fakeRideRepo{}
	hub := newFakeHub("driver-a")
	svc := newTestDispatch(geo, ride, hub)
	logs := captureLogs(t)
	traces := collectTraces(svc, 1)

	const rideID = "ride-once"
	if err := svc.Dispatch(pendingRide(rideID)); err != nil {
		t.Fatalf("Dispatch: %v", err)
	}
	awaitParkedOffer(t, svc, rideID)
	if err := svc.HandleAccept("driver-a", rideID); err != nil {
		t.Fatalf("HandleAccept: %v", err)
	}
	tr := awaitTrace(t, traces)
	if tr.Outcome() != "accepted" {
		t.Fatalf("trace outcome = %q, want accepted", tr.Outcome())
	}
	if got := ride.assignmentLog(); len(got) != 1 || got[0] != "driver-a" {
		t.Fatalf("AssignDriver calls = %v, want exactly one for driver-a", got)
	}
	if reasons := tr.ReasonCounts(); reasons[skipAcceptFailed] != 0 {
		t.Errorf("accept_failed skips = %d, want 0 after a successful accept", reasons[skipAcceptFailed])
	}
	if lines := logs.linesContaining("reason=accept_failed"); len(lines) != 0 {
		t.Errorf("false accept_failed log lines after successful accept: %v", lines)
	}
	if lines := logs.linesContaining("failed to accept ride"); len(lines) != 0 {
		t.Errorf("false accept failure log lines after successful accept: %v", lines)
	}
}

func TestAcceptLosesAgainstConcurrentCancel(t *testing.T) {
	geo := &fakeGeoRepo{drivers: []model.NearbyDriverResult{{DriverID: "driver-a"}}}
	ride := &fakeRideRepo{}
	hub := newFakeHub("driver-a")
	svc := newTestDispatch(geo, ride, hub)
	traces := collectTraces(svc, 1)

	const rideID = "ride-cancel-wins"
	if err := svc.Dispatch(pendingRide(rideID)); err != nil {
		t.Fatalf("Dispatch: %v", err)
	}
	awaitParkedOffer(t, svc, rideID)

	// Cancel commits before the accept funnel's conditional AssignDriver.
	ride.setStatus("cancelled")

	err := svc.HandleAccept("driver-a", rideID)
	if !errors.Is(err, repository.ErrConflict) {
		t.Fatalf("HandleAccept after cancel = %v, want repository.ErrConflict", err)
	}
	if got := ride.assignmentLog(); len(got) != 0 {
		t.Fatalf("assignments = %v, want none after cancel", got)
	}
	if got := hub.rideUpdatesTo("driver-a"); len(got) != 1 || got[0] != "cancelled" {
		t.Fatalf("terminal ride.updated to driver = %v, want [cancelled]", got)
	}
	tr := awaitTrace(t, traces)
	if tr.Outcome() != "not_pending" {
		t.Errorf("trace outcome = %q, want not_pending", tr.Outcome())
	}
}

func TestHandleAcceptExpiredOfferReturnsError(t *testing.T) {
	oldTimeout := offerTimeout
	offerTimeout = 120 * time.Millisecond
	defer func() { offerTimeout = oldTimeout }()

	geo := &fakeGeoRepo{drivers: []model.NearbyDriverResult{{DriverID: "driver-a"}}}
	ride := &fakeRideRepo{}
	hub := newFakeHub("driver-a")
	svc := newTestDispatch(geo, ride, hub)
	traces := collectTraces(svc, 1)

	const rideID = "ride-expired"
	if err := svc.Dispatch(pendingRide(rideID)); err != nil {
		t.Fatalf("Dispatch: %v", err)
	}
	awaitParkedOffer(t, svc, rideID)
	tr := awaitTrace(t, traces)
	if tr.ReasonCounts()[skipOfferTimeout] != 1 {
		t.Fatalf("trace reasons = %v, want one offer_timeout", tr.ReasonCounts())
	}
	if got := hub.offerClosedReasonsTo("driver-a"); len(got) != 1 || got[0] != websocket.OfferClosedReasonExpired {
		t.Fatalf("offer_closed reasons = %v, want [expired]", got)
	}
	if err := svc.HandleAccept("driver-a", rideID); !errors.Is(err, ErrNoActiveOffer) {
		t.Fatalf("HandleAccept after timeout = %v, want ErrNoActiveOffer", err)
	}
	if got := ride.assignmentLog(); len(got) != 0 {
		t.Fatalf("assignments after expired accept = %v, want none", got)
	}
}

func TestHandleAcceptWrappedConflictMaps(t *testing.T) {
	geo := &fakeGeoRepo{drivers: []model.NearbyDriverResult{{DriverID: "driver-a"}}}
	ride := &fakeRideRepo{assignErr: fmt.Errorf("accept ride: %w: %w", repository.ErrConflict, sql.ErrNoRows)}
	hub := newFakeHub("driver-a")
	svc := newTestDispatch(geo, ride, hub)

	const rideID = "ride-wrapped-conflict"
	if err := svc.Dispatch(pendingRide(rideID)); err != nil {
		t.Fatalf("Dispatch: %v", err)
	}
	awaitParkedOffer(t, svc, rideID)
	err := svc.HandleAccept("driver-a", rideID)
	if err == nil {
		t.Fatal("HandleAccept succeeded on wrapped repository conflict")
	}
	if !errors.Is(err, repository.ErrConflict) {
		t.Fatalf("error = %v, want errors.Is(repository.ErrConflict)", err)
	}
	if !errIsConflict(err) {
		t.Fatalf("errIsConflict(%v) = false, want true", err)
	}
	awaitNoOpenTraces(t, svc)
}

func TestNoOfferSentAfterAcceptOrCancel(t *testing.T) {
	for _, terminalStatus := range []string{"cancelled", "accepted"} {
		t.Run(terminalStatus, func(t *testing.T) {
			geo := &fakeGeoRepo{drivers: []model.NearbyDriverResult{
				{DriverID: "driver-a"}, {DriverID: "driver-b"},
			}}
			ride := &fakeRideRepo{}
			hub := newFakeHub("driver-a", "driver-b")
			svc := newTestDispatch(geo, ride, hub)
			traces := collectTraces(svc, 1)

			rideID := "ride-no-late-offer-" + terminalStatus
			if err := svc.Dispatch(pendingRide(rideID)); err != nil {
				t.Fatalf("Dispatch: %v", err)
			}
			offer := awaitParkedOffer(t, svc, rideID)
			if offer.driverID != "driver-a" {
				t.Fatalf("first offered driver = %q, want driver-a", offer.driverID)
			}

			// Commit a terminal transition between candidates, then let the
			// first candidate decline so the loop moves to driver-b.
			ride.setStatus(terminalStatus)
			if err := svc.DeclineOffer("driver-a", rideID); err != nil {
				t.Fatalf("DeclineOffer: %v", err)
			}
			tr := awaitTrace(t, traces)
			if tr.Outcome() != "not_pending" {
				t.Errorf("trace outcome = %q, want not_pending", tr.Outcome())
			}
			if got := hub.offersSentTo("driver-b"); got != 0 {
				t.Errorf("ride.offer frames to later candidate driver-b = %d, want 0", got)
			}
			if got := hub.offersTo(); len(got) != 1 {
				t.Errorf("total ride.offer frames = %d, want 1 (only the first candidate)", len(got))
			}
			if got := ride.assignmentLog(); len(got) != 0 {
				t.Errorf("assignments = %v, want none", got)
			}
		})
	}
}

func TestDispatchLoopStopsPromptlyOnWithdraw(t *testing.T) {
	geo := &fakeGeoRepo{drivers: []model.NearbyDriverResult{{DriverID: "driver-a"}}}
	ride := &fakeRideRepo{}
	hub := newFakeHub("driver-a")
	svc := newTestDispatch(geo, ride, hub)
	traces := collectTraces(svc, 1)

	const rideID = "ride-withdraw"
	if err := svc.Dispatch(pendingRide(rideID)); err != nil {
		t.Fatalf("Dispatch: %v", err)
	}
	awaitParkedOffer(t, svc, rideID)
	ride.setStatus("cancelled")

	start := time.Now()
	offered := svc.WithdrawOffer(rideID, websocket.OfferClosedReasonCancelled)
	if offered != "driver-a" {
		t.Fatalf("WithdrawOffer returned %q, want driver-a", offered)
	}
	tr := awaitTrace(t, traces)
	elapsed := time.Since(start)
	if elapsed >= 2*time.Second {
		t.Fatalf("loop took %s after WithdrawOffer; it must wake promptly, not after offerTimeout", elapsed)
	}
	if tr.Outcome() != "not_pending" {
		t.Errorf("trace outcome = %q, want not_pending", tr.Outcome())
	}
	if got := hub.offerClosedReasonsTo("driver-a"); len(got) != 1 || got[0] != websocket.OfferClosedReasonCancelled {
		t.Errorf("offer_closed reasons = %v, want [cancelled]", got)
	}
	svc.offerChannelsMu.Lock()
	_, stillParked := svc.offerChannels[rideID]
	svc.offerChannelsMu.Unlock()
	if stillParked {
		t.Error("offer remained parked after WithdrawOffer")
	}
	if got := ride.assignmentLog(); len(got) != 0 {
		t.Errorf("assignments after withdraw = %v, want none", got)
	}
}

func TestCancelVsFinishWithoutDriver(t *testing.T) {
	geo := &fakeGeoRepo{drivers: []model.NearbyDriverResult{{DriverID: "driver-a"}}}
	ride := &fakeRideRepo{status: "cancelled"}
	hub := newFakeHub("driver-a")
	svc := newTestDispatch(geo, ride, hub)
	traces := collectTraces(svc, 1)

	rideID := "ride-cancel-vs-finish"
	svc.traceRecorder().begin(rideID, 1)
	svc.finishWithoutDriver(&model.Ride{ID: rideID, RiderID: "rider-1", Status: "pending"})
	tr := awaitTrace(t, traces)

	if tr.Outcome() != "not_pending" {
		t.Errorf("trace outcome = %q, want not_pending", tr.Outcome())
	}
	if got := hub.rideUpdatesTo("rider-1"); len(got) != 0 {
		t.Errorf("rider pushes = %v, want none when no_driver_available loses the race", got)
	}
	if got := ride.statusUpdateLog(); len(got) != 0 {
		t.Errorf("status updates = %v, want none", got)
	}
}

func TestDeclineOfferSendsOfferClosedAndWakesLoop(t *testing.T) {
	geo := &fakeGeoRepo{drivers: []model.NearbyDriverResult{{DriverID: "driver-a"}}}
	ride := &fakeRideRepo{}
	hub := newFakeHub("driver-a")
	svc := newTestDispatch(geo, ride, hub)
	traces := collectTraces(svc, 1)
	logs := captureLogs(t)

	const rideID = "ride-decline-closed"
	if err := svc.Dispatch(pendingRide(rideID)); err != nil {
		t.Fatalf("Dispatch: %v", err)
	}
	awaitParkedOffer(t, svc, rideID)
	if err := svc.DeclineOffer("driver-a", rideID); err != nil {
		t.Fatalf("DeclineOffer: %v", err)
	}
	tr := awaitTrace(t, traces)
	if tr.ReasonCounts()[skipDriverDeclined] != 1 {
		t.Errorf("reasons = %v, want one driver_declined", tr.ReasonCounts())
	}
	if got := hub.offerClosedReasonsTo("driver-a"); len(got) != 1 || got[0] != websocket.OfferClosedReasonDeclined {
		t.Errorf("offer_closed reasons = %v, want [declined]", got)
	}
	// One decline = one skip line, never doubled by a second assignment path.
	if lines := logs.linesContaining("reason=driver_declined"); len(lines) != 1 {
		t.Errorf("driver_declined log lines = %d, want 1: %v", len(lines), strings.Join(lines, "\n"))
	}
}
