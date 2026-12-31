package repository

import (
	"database/sql"
	"errors"
	"fmt"

	"github.com/lib/pq"
)

// Error taxonomy. Handlers classify with errors.Is and choose a status code and
// a public message; the cause is always preserved so ErrorLogger can print it.
//
// These are the only two client-actionable outcomes a repository can report.
// Everything else is an internal failure and must reach a handler as an error
// that is NOT ErrNotFound/ErrConflict, so it becomes a 500.
var (
	// ErrNotFound: no such row, or no row the caller is allowed to see.
	ErrNotFound = errors.New("not found")

	// ErrConflict: a uniqueness or state conflict the caller could resolve —
	// duplicate email/phone, a ride already accepted, a stale state machine.
	ErrConflict = errors.New("conflict")

	// ErrPaymentAttemptInProgress: another caller already owns the ride's
	// active (pending/processing) payment attempt. Handlers map it to 409
	// CONFLICT; a caller must never start a second concurrent charge.
	ErrPaymentAttemptInProgress = errors.New("payment attempt already in progress")

	// ErrPaymentAttemptConflict: a CAS-guarded attempt transition lost its
	// expected prior state (for example a second finalize on an already
	// terminal attempt).
	ErrPaymentAttemptConflict = errors.New("payment attempt state conflict")

	// ErrPaymentMethodLocked: the ride's status/payment lifecycle no longer
	// allows changing its payment method (terminal ride without a failed
	// payment, or a paid ride).
	ErrPaymentMethodLocked = errors.New("payment method is locked for this ride")

	// ErrPaymentMethodNotFound: a ride, ride tip, or payment-method change
	// references a payment method that does not belong to the calling rider
	// (or does not exist). Kept separate from ErrNotFound so handlers can
	// answer a targeted 404 without leaking whether the id exists for someone
	// else.
	ErrPaymentMethodNotFound = errors.New("payment method not found")

	// ErrStaleVersion: an optimistic-concurrency write carried a version that
	// no longer matches the stored row (another edit won). Always wrapped with
	// ErrConflict as well so callers can map it to 409 CONFLICT while keeping
	// the specific cause observable.
	ErrStaleVersion = errors.New("stale version")

	// Cash-payment confirmation outcomes (migration 051). The 409-class
	// sentinels are also wrapped with ErrConflict so generic conflict mapping
	// works; ErrCashPaymentInconsistent is an internal invariant failure (5xx,
	// retryable) and never answers a partial paid.
	ErrCashPaymentNotSupported    = errors.New("ride does not use cash payment")
	ErrCashPaymentNotCompleted    = errors.New("ride is not completed")
	ErrCashPaymentNotConfirmable  = errors.New("cash payment is not pending confirmation")
	ErrCashPaymentInconsistent    = errors.New("cash payment state is inconsistent")
	ErrCashPaymentOperationDenied = errors.New("cash payment operation is not allowed")
)

// staleVersionError annotates a zero-row guarded UPDATE. It is both
// ErrStaleVersion and ErrConflict (multiple %w) so existing conflict handlers
// answer 409 and callers that care can distinguish the cause.
func staleVersionError(op string) error {
	return fmt.Errorf("%s: %w: %w", op, ErrStaleVersion, ErrConflict)
}

// ErrPinUncovered is a routing DATA gap: this pin's nearest road vertex is
// farther than the positive ROUTING_SNAP_RADIUS_M gate, so no region covers it. It is not part of
// the taxonomy above because no handler maps it to a status — the service
// catches it and degrades the trip to the straight-line estimate (HTTP 200 +
// is_estimate). Letting it propagate is what turned a data gap into a 500
// INTERNAL, which the rider app then draws as a confident road-less route.
//
// It is deliberately NOT routing.ErrNoRoute, which keeps its honest meaning:
// the graph WAS searched and has no path between two COVERED pins. That is a
// routing failure and stays an error.
var ErrPinUncovered = errors.New("pin not covered by the snap radius")

// Postgres SQLSTATEs worth telling apart. Anything else is internal: a
// connection failure must never be reported to a user as a conflict.
const (
	sqlStateUniqueViolation     = "23505"
	sqlStateForeignKeyViolation = "23503"
	sqlStateCheckViolation      = "23514"
)

// wrapDB classifies err and prefixes op for the log line.
//
// The taxonomy sentinel and the original cause are both wrapped with %w so
// that BOTH errors.Is(err, repository.ErrNotFound) and
// errors.Is(err, sql.ErrNoRows) are true. Go 1.20+ accepts multiple %w verbs
// and this module is `go 1.25.0`, so a caller can keep testing the driver error
// directly while the handler tests the taxonomy.
//
// `op` is for humans reading the log line, never for the client: keep it a
// short verb-noun ("load user by email") and do not put user input in it.
func wrapDB(op string, err error) error {
	if err == nil {
		return nil
	}
	if errors.Is(err, sql.ErrNoRows) {
		return fmt.Errorf("%s: %w: %w", op, ErrNotFound, err)
	}
	var pqErr *pq.Error
	if errors.As(err, &pqErr) {
		switch pqErr.Code {
		case sqlStateUniqueViolation, sqlStateForeignKeyViolation, sqlStateCheckViolation:
			return fmt.Errorf("%s: %w: %w", op, ErrConflict, err)
		}
	}
	return fmt.Errorf("%s: %w", op, err)
}
