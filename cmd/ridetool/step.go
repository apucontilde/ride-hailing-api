package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"strings"
	"time"
)

const (
	defaultStepTimeout  = 30 * time.Second
	defaultPollInterval = 500 * time.Millisecond
)

// Stepper advances a driver ride over the public API, re-reading the ride after
// every action and never fabricating a transition.
type Stepper struct {
	Client       *Client
	Out          io.Writer
	Timeout      time.Duration
	PollInterval time.Duration
	Delay        time.Duration
}

// StepOptions selects the ride and optional target status. With To empty,
// Step advances exactly one edge. With To set, Step walks forward edges until
// the ride is at (or past) To.
type StepOptions struct {
	RideID string
	To     string
}

func (s *Stepper) timeout() time.Duration {
	if s.Timeout > 0 {
		return s.Timeout
	}
	return defaultStepTimeout
}

func (s *Stepper) pollInterval() time.Duration {
	if s.PollInterval > 0 {
		return s.PollInterval
	}
	return defaultPollInterval
}

func sleepContext(ctx context.Context, d time.Duration) error {
	if d <= 0 {
		return ctx.Err()
	}
	timer := time.NewTimer(d)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-timer.C:
		return nil
	}
}

// Step advances the driver ride.
func (s *Stepper) Step(ctx context.Context, opts StepOptions) error {
	if s.Client == nil {
		return errors.New("step: API client is required")
	}
	if s.Out == nil {
		s.Out = io.Discard
	}
	if ctx == nil {
		ctx = context.Background()
	}

	requestedTo := strings.TrimSpace(opts.To)
	target := ""
	if requestedTo != "" {
		parsed, err := ParseStepTarget(requestedTo)
		if err != nil {
			return err
		}
		target = parsed
	}

	ride, err := s.loadDriverRide(ctx, strings.TrimSpace(opts.RideID))
	if err != nil {
		return err
	}

	// Terminal rides never have a next edge.
	if ride.Status == StatusCompleted {
		writeFormat(s.Out, "ride %s is already completed (terminal); nothing to step\n", ride.ID)
		return nil
	}
	if ride.Status == StatusCancelled || ride.Status == StatusNoDriverAvailable {
		return fmt.Errorf("ride %s is %s (terminal); cannot advance further", ride.ID, ride.Status)
	}

	currentOrder, ok := StatusOrder(ride.Status)
	if !ok {
		return fmt.Errorf("ride %s has unknown status %q", ride.ID, ride.Status)
	}

	if target == "" {
		// Exactly one real edge.
		updated, err := s.stepOnce(ctx, ride)
		if err != nil {
			return err
		}
		if updated.Status == ride.Status {
			writeFormat(s.Out, "ride %s is %s; no driver edge available\n", updated.ID, updated.Status)
		}
		return nil
	}

	targetOrder, _ := StatusOrder(target)
	if targetOrder <= currentOrder {
		writeFormat(s.Out, "ride %s is already %s (target %s); nothing to do\n", ride.ID, ride.Status, target)
		return nil
	}

	maxSteps := targetOrder - currentOrder
	for i := 0; i < maxSteps; i++ {
		if IsTerminalStatus(ride.Status) {
			if ride.Status == StatusCompleted {
				break
			}
			return fmt.Errorf("ride %s is %s (terminal); cannot reach %s", ride.ID, ride.Status, target)
		}
		if order, ok := StatusOrder(ride.Status); ok && order >= targetOrder {
			break
		}
		updated, err := s.stepOnce(ctx, ride)
		if err != nil {
			return err
		}
		ride = updated
		if IsTerminalStatus(ride.Status) && ride.Status != StatusCompleted {
			return fmt.Errorf("ride %s is %s (terminal); cannot reach %s", ride.ID, ride.Status, target)
		}
		if s.Delay > 0 && i < maxSteps-1 && ride.Status != StatusCompleted {
			if err := sleepContext(ctx, s.Delay); err != nil {
				return err
			}
		}
	}

	if order, ok := StatusOrder(ride.Status); ok && order >= targetOrder {
		return nil
	}
	return fmt.Errorf("ride %s is %s; did not reach %s", ride.ID, ride.Status, target)
}

func (s *Stepper) loadDriverRide(ctx context.Context, rideID string) (*Ride, error) {
	if rideID != "" {
		ride, err := s.Client.GetRide(ctx, "driver", rideID)
		if err != nil {
			return nil, fmt.Errorf("load ride %s: %w", rideID, err)
		}
		return ride, nil
	}
	ride, err := s.Client.CurrentRide(ctx, "driver")
	if err != nil {
		return nil, fmt.Errorf("load driver current ride: %w", err)
	}
	if ride == nil {
		return nil, errors.New("driver has no current ride; pass --ride <id> or wait for an offer")
	}
	return ride, nil
}

// stepOnce performs the action for the ride's current status, re-reads the
// server state to confirm it, prints the confirmed transition, and returns the
// fresh ride.
func (s *Stepper) stepOnce(ctx context.Context, ride *Ride) (*Ride, error) {
	switch ride.Status {
	case StatusPending:
		if err := s.Client.AcceptRide(ctx, ride.ID); err != nil {
			return nil, fmt.Errorf("accept ride %s: %w", ride.ID, err)
		}
		fresh, err := s.Client.GetRide(ctx, "driver", ride.ID)
		if err != nil {
			return nil, fmt.Errorf("confirm accepted ride %s: %w", ride.ID, err)
		}
		if fresh.Status != StatusAccepted {
			return nil, fmt.Errorf("accept ride %s: server reports status %s, expected accepted", ride.ID, fresh.Status)
		}
		writeLine(s.Out, FormatTransition(ride.Status, fresh.Status, "driver"))
		return fresh, nil

	case StatusAccepted:
		// Arrival is owned by the server geofence: push real fixes at pickup
		// and poll until the server advances the ride.
		fresh, err := s.waitForArrival(ctx, ride)
		if err != nil {
			return nil, err
		}
		switch fresh.Status {
		case StatusDriverArrived:
			writeLine(s.Out, FormatTransition(ride.Status, fresh.Status, "system"))
		case StatusCancelled, StatusNoDriverAvailable:
			return nil, fmt.Errorf("ride %s became %s while waiting for geofence arrival", ride.ID, fresh.Status)
		default:
			writeFormat(s.Out, "ride %s moved to %s outside ridetool (observed)\n", ride.ID, fresh.Status)
		}
		return fresh, nil

	case StatusDriverArrived:
		return s.advance(ctx, ride, StatusInProgress)

	case StatusInProgress:
		return s.advance(ctx, ride, StatusCompleted)

	case StatusCompleted:
		return ride, nil

	default:
		return nil, fmt.Errorf("ride %s is %s; no driver transition available", ride.ID, ride.Status)
	}
}

func (s *Stepper) advance(ctx context.Context, ride *Ride, to string) (*Ride, error) {
	from := ride.Status
	if err := s.Client.AdvanceStatus(ctx, ride.ID, to); err != nil {
		return nil, fmt.Errorf("advance ride %s from %s to %s: %w", ride.ID, from, to, err)
	}
	fresh, err := s.Client.GetRide(ctx, "driver", ride.ID)
	if err != nil {
		return nil, fmt.Errorf("confirm ride %s %s: %w", ride.ID, to, err)
	}
	if fresh.Status != to {
		return nil, fmt.Errorf("advance ride %s from %s to %s: server reports status %s", ride.ID, from, to, fresh.Status)
	}
	writeLine(s.Out, FormatTransition(from, to, "driver"))
	return fresh, nil
}

// waitForArrival pushes a pickup location fix, polls the ride by id, and repeats
// until the geofence moves the ride off accepted or the timeout expires. It
// never calls any arrival endpoint.
func (s *Stepper) waitForArrival(ctx context.Context, ride *Ride) (*Ride, error) {
	timeout := s.timeout()
	deadline := time.Now().Add(timeout)
	fixes := 0
	for {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		if err := s.Client.PushDriverLocation(ctx, ride.PickupLat, ride.PickupLng); err != nil {
			return nil, fmt.Errorf("push driver location at pickup %s for ride %s: %w",
				FormatLatLng(ride.PickupLat, ride.PickupLng), ride.ID, err)
		}
		fixes++
		fresh, err := s.Client.GetRide(ctx, "driver", ride.ID)
		if err != nil {
			return nil, fmt.Errorf("poll ride %s for geofence arrival: %w", ride.ID, err)
		}
		if fresh.Status != StatusAccepted {
			return fresh, nil
		}

		remaining := time.Until(deadline)
		if remaining <= 0 {
			break
		}
		wait := s.pollInterval()
		if wait > remaining {
			wait = remaining
		}
		if err := sleepContext(ctx, wait); err != nil {
			return nil, err
		}
	}
	return nil, fmt.Errorf(
		"geofence arrival did not fire within %s: ride %s is still accepted after %d pickup location fix(es) at %s; no arrival endpoint was called",
		timeout, ride.ID, fixes, FormatLatLng(ride.PickupLat, ride.PickupLng))
}
