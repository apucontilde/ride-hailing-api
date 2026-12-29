package service

import (
	"context"
	"errors"
	"fmt"
	"log"
	"strings"
	"time"

	"ride-hailing-api/internal/model"
	"ride-hailing-api/internal/repository"
	"ride-hailing-api/internal/websocket"
)

// AdminCancelRide is the policy-guarded admin/support-ops ride cancellation
// intervention. The HTTP layer must authorize CanManageAdminRides, require a
// reason + idempotency key, and audit the call; this service method then runs
// the same atomic cancellation/fee/outbox/event/broadcast path as the public
// cancel endpoints with actor "system" and the explicit AdminOverride flag so
// an operator may use any active catalog reason without impersonating a rider
// or driver.
func (s *RideService) AdminCancelRide(ctx context.Context, rideID, reasonCode, note string) (*model.Ride, error) {
	if s == nil || s.rideRepo == nil {
		return nil, errors.New("ride repository is not configured")
	}
	if ctx == nil {
		ctx = context.Background()
	}
	ride, err := s.rideRepo.FindByID(rideID)
	if err != nil {
		return nil, err
	}
	reasonCode = model.NormalizeCancellationReasonCode(reasonCode)
	if reasonCode == "" {
		reasonCode = model.CancellationReasonOther
	}
	note = strings.TrimSpace(note)
	if ride.Status == "cancelled" {
		// Idempotent repeat: no second fee/ledger/outbox row.
		return ride, nil
	}
	if !model.IsCancellableStatus(ride.Status) {
		return nil, fmt.Errorf("%w: status=%s", ErrCannotCancel, ride.Status)
	}

	if s.cancellations == nil {
		return nil, errors.New("cancellation repository is not configured")
	}

	now := time.Now().UTC()
	event := rideUpdatedOutboxEvent(rideID, ride.Status, "cancelled", "system", reasonCode, now)
	result, err := s.cancellations.CancelRideAtomic(ctx, repository.CancelRideRequest{
		RideID:        rideID,
		Actor:         "system",
		ReasonCode:    reasonCode,
		Note:          note,
		ExpectedFrom:  model.ValidCancellationStatuses(),
		Now:           now,
		OutboxEvents:  []model.OutboxEvent{event},
		AdminOverride: true,
	})
	if err != nil {
		if verr := cancellationValidationError(err); verr != nil {
			return nil, verr
		}
		if errors.Is(err, repository.ErrConflict) {
			fresh, ferr := s.rideRepo.FindByID(rideID)
			if ferr != nil {
				return nil, ferr
			}
			if fresh.Status == "cancelled" {
				return fresh, nil
			}
			return nil, fmt.Errorf("%w: status=%s", ErrCannotCancel, fresh.Status)
		}
		return nil, err
	}
	if result.AlreadyCancelled {
		return result.Ride, nil
	}
	eventReason := reasonCode
	if result.Reason != nil && result.Reason.Code != "" {
		eventReason = result.Reason.Code
	}
	if eerr := s.rideRepo.CreateEvent(&model.RideEvent{
		RideID:     rideID,
		FromStatus: ride.Status,
		ToStatus:   "cancelled",
		Actor:      "system",
		Reason:     eventReason,
	}); eerr != nil {
		log.Printf("ride %s: failed to record admin cancelled event: %v", rideID, eerr)
	}
	fresh := result.Ride
	offeredDriverID := ""
	if s.offerWithdrawer != nil {
		offeredDriverID = s.offerWithdrawer.WithdrawOffer(rideID, websocket.OfferClosedReasonCancelled)
	}
	s.broadcastCancelled(fresh, "system", offeredDriverID)
	return fresh, nil
}
