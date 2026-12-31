package service

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"ride-hailing-api/internal/model"
	"ride-hailing-api/internal/repository"
)

// Optional repository capabilities used by the service layer so db-less test
// fakes that implement only repository.RideRepository keep working unchanged,
// while the production Postgres repository gets conditional-write +
// transactional-outbox behaviour.
type transactionalRideRepo interface {
	TransitionRideStatus(ctx context.Context, req repository.RideTransitionRequest) (*model.Ride, error)
}

type assignDriverOutboxRepo interface {
	AssignDriverWithOutbox(ctx context.Context, rideID, driverID string, events []model.OutboxEvent) (*model.Ride, error)
}

type versionedDestinationRepo interface {
	ReplaceDestinationIfVersion(ctx context.Context, rideID string, expectedVersion *int64, dest model.RideStop) (*model.Ride, error)
}

type destinationSnapRepo interface {
	ReplaceDestinationWithSnaps(ctx context.Context, rideID string, expectedVersion *int64, change repository.DestinationChange) (*model.Ride, error)
}

// rideUpdatedOutboxEvent builds the durable ride.updated event written in the
// same transaction as a committed ride transition. The dedup key makes a
// producer retry idempotent while the transition CAS already ensures only one
// winner can enqueue the event.
func rideUpdatedOutboxEvent(rideID, fromStatus, toStatus, actor, reason string, at time.Time) model.OutboxEvent {
	payload, _ := json.Marshal(map[string]any{
		"ride_id":         rideID,
		"previous_status": fromStatus,
		"status":          toStatus,
		"actor":           actor,
		"reason":          reason,
		"timestamp":       at.UTC().Format(time.RFC3339Nano),
	})
	dedup := fmt.Sprintf("ride:%s:%s", rideID, toStatus)
	return model.OutboxEvent{
		AggregateType: "ride",
		AggregateID:   rideID,
		EventType:     "ride.updated",
		Payload:       payload,
		DedupKey:      &dedup,
	}
}

// executeRideTransition applies the shared expected-state transition pattern.
// It prefers the repository's transactional conditional write (which also
// enqueues the ride.updated outbox event atomically) and falls back to the
// original UpdateRideStatusFrom seam for db-less fakes/tests. A lost race is
// reported as updated=false, matching the pre-existing cancel/advance contract;
// unexpected persistence errors propagate.
func executeRideTransition(ctx context.Context, repo repository.RideRepository, rideID, fromStatus, toStatus, actor, reason string, expectedFrom []string, timestamp *time.Time, expectedVersion *int64) (*model.Ride, bool, error) {
	if txRepo, ok := repo.(transactionalRideRepo); ok {
		now := time.Now()
		if timestamp != nil {
			now = *timestamp
		}
		event := rideUpdatedOutboxEvent(rideID, fromStatus, toStatus, actor, reason, now)
		updated, err := txRepo.TransitionRideStatus(ctx, repository.RideTransitionRequest{
			RideID:          rideID,
			ExpectedFrom:    expectedFrom,
			ToStatus:        toStatus,
			Timestamp:       timestamp,
			ExpectedVersion: expectedVersion,
			OutboxEvents:    []model.OutboxEvent{event},
		})
		if err != nil {
			if errors.Is(err, repository.ErrConflict) || errors.Is(err, repository.ErrNotFound) {
				return nil, false, nil
			}
			return nil, false, err
		}
		return updated, true, nil
	}
	updated, err := repo.UpdateRideStatusFrom(rideID, expectedFrom, toStatus, timestamp)
	if err != nil {
		return nil, false, err
	}
	if !updated {
		return nil, false, nil
	}
	return nil, true, nil
}
