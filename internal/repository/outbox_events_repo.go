package repository

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/jmoiron/sqlx"

	"ride-hailing-api/internal/model"
	"ride-hailing-api/internal/observability"
)

const (
	defaultOutboxClaimLimit = 10
	maxOutboxClaimLimit     = 1000
	defaultOutboxClaimLease = 30 * time.Second
	defaultOutboxBackoffMin = time.Second
	defaultOutboxBackoffMax = time.Hour
)

// ErrOutboxLeaseLost means a finalize call no longer owns the event's claim:
// the lease expired and another relay re-claimed it, or a stale worker raced a
// previous finalize. The caller must not assume its dispatch outcome was
// recorded; the event will be re-delivered under the new claim (at-least-once).
var ErrOutboxLeaseLost = errors.New("outbox claim lease lost")

// OutboxClaimRequest asks the repository for the next batch of due events.
// Claim increments attempts; a crashed worker therefore cannot retry forever.
type OutboxClaimRequest struct {
	// ClaimerID identifies this worker/relay instance and is required.
	ClaimerID string
	// Limit bounds the claimed batch (default 10, max 1000).
	Limit int
	// Lease is how long the claim is valid before another worker may reclaim
	// the event. Zero applies a safe default.
	Lease time.Duration
	// Now is the caller's clock (zero uses the wall clock) so lease expiry and
	// backoff scheduling are deterministic in tests.
	Now time.Time
}

// OutboxFailureRequest records a failed delivery attempt. ID and ClaimerID
// must match the active claim; Now zero uses the wall clock. BackoffBase and
// BackoffMax control exponential retry delay (first failure waits Base; each
// subsequent failure doubles up to Max).
type OutboxFailureRequest struct {
	ID          string
	ClaimerID   string
	LastError   string
	Now         time.Time
	BackoffBase time.Duration
	BackoffMax  time.Duration
}

// OutboxRepository is the durable outbox boundary (migration 030,
// api_plans/[consistency]_conditional_transitions_and_outbox.md).
//
// EnqueueTx is the transactional producer entry point: callers write the
// authoritative state change and enqueue the event in one *sqlx.Tx so the
// event appears iff the state change commits. Claim/Finalize* are the relay
// side: SKIP LOCKED leases prevent double-processing, lease expiry recovers
// crashed workers, and exhausted attempts become terminal dead letters.
type OutboxRepository interface {
	Enqueue(ctx context.Context, event *model.OutboxEvent) error
	EnqueueTx(ctx context.Context, tx *sqlx.Tx, event *model.OutboxEvent) error
	Claim(ctx context.Context, req OutboxClaimRequest) ([]model.OutboxEvent, error)
	FinalizeSuccess(ctx context.Context, id, claimerID string, now time.Time) error
	FinalizeFailure(ctx context.Context, req OutboxFailureRequest) (*model.OutboxEvent, error)
	GetByID(ctx context.Context, id string) (*model.OutboxEvent, error)
	GetByDedupKey(ctx context.Context, dedupKey string) (*model.OutboxEvent, error)
}

var _ OutboxRepository = (*OutboxRepo)(nil)

// OutboxRepo is the Postgres implementation of OutboxRepository.
type OutboxRepo struct {
	db  *sqlx.DB
	now func() time.Time
}

func NewOutboxRepo(db *sqlx.DB) *OutboxRepo {
	return &OutboxRepo{db: db, now: func() time.Time { return time.Now().UTC() }}
}

func (r *OutboxRepo) nowUTC() time.Time {
	if r != nil && r.now != nil {
		return r.now().UTC()
	}
	return time.Now().UTC()
}

const outboxColumns = `id, aggregate_type, aggregate_id, event_type, payload, dedup_key,
	status, created_at, available_at, attempts, max_attempts, last_error,
	claimed_by, claimed_at, lease_until, processed_at, traceparent`

const outboxColumnsO = `o.id, o.aggregate_type, o.aggregate_id, o.event_type, o.payload,
	o.dedup_key, o.status, o.created_at, o.available_at, o.attempts, o.max_attempts,
	o.last_error, o.claimed_by, o.claimed_at, o.lease_until, o.processed_at, o.traceparent`

type outboxQueryer interface {
	GetContext(ctx context.Context, dest any, query string, args ...any) error
	SelectContext(ctx context.Context, dest any, query string, args ...any) error
}

// Enqueue inserts a pending event outside a caller transaction. A duplicate
// non-null dedup_key is an idempotent no-op: the existing row is loaded into
// event and nil is returned.
func (r *OutboxRepo) Enqueue(ctx context.Context, event *model.OutboxEvent) error {
	if r == nil || r.db == nil {
		return errors.New("enqueue outbox event: outbox repository is not configured")
	}
	return r.enqueue(ctx, r.db, event, r.nowUTC())
}

// EnqueueTx inserts a pending event using the caller's transaction so it
// commits/rolls back atomically with the authoritative state change.
func (r *OutboxRepo) EnqueueTx(ctx context.Context, tx *sqlx.Tx, event *model.OutboxEvent) error {
	if tx == nil {
		return errors.New("enqueue outbox event: transaction is nil")
	}
	return r.enqueue(ctx, tx, event, r.nowUTC())
}

func (r *OutboxRepo) enqueue(ctx context.Context, q outboxQueryer, event *model.OutboxEvent, now time.Time) error {
	if event == nil {
		return errors.New("enqueue outbox event: event is nil")
	}
	if err := prepareOutboxEvent(event, now); err != nil {
		return fmt.Errorf("enqueue outbox event: %w", err)
	}

	var inserted model.OutboxEvent
	err := q.GetContext(ctx, &inserted, `
		INSERT INTO outbox_events
			(aggregate_type, aggregate_id, event_type, payload, dedup_key,
			 status, available_at, attempts, max_attempts, last_error, traceparent)
		VALUES ($1, $2, $3, $4::jsonb, $5, $6, $7, 0, $8, '', $9)
		ON CONFLICT (dedup_key) WHERE dedup_key IS NOT NULL DO NOTHING
		RETURNING `+outboxColumns,
		event.AggregateType, event.AggregateID, event.EventType,
		string(event.Payload), event.DedupKey, model.OutboxStatusPending,
		event.AvailableAt, event.MaxAttempts, event.TraceParent)
	if err == nil {
		*event = inserted
		return nil
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return wrapDB("enqueue outbox event", err)
	}

	// Duplicate dedup_key: return the already-enqueued row unchanged.
	if event.DedupKey == nil {
		return errors.New("enqueue outbox event: insert returned no row without dedup key")
	}
	var existing model.OutboxEvent
	if selErr := q.GetContext(ctx, &existing,
		`SELECT `+outboxColumns+` FROM outbox_events WHERE dedup_key = $1`,
		*event.DedupKey); selErr != nil {
		return wrapDB("load outbox event by dedup key", selErr)
	}
	*event = existing
	return nil
}

func prepareOutboxEvent(event *model.OutboxEvent, now time.Time) error {
	if event == nil {
		return errors.New("outbox event is nil")
	}
	event.AggregateType = strings.TrimSpace(event.AggregateType)
	event.AggregateID = strings.TrimSpace(event.AggregateID)
	event.EventType = strings.TrimSpace(event.EventType)
	event.TraceParent = strings.TrimSpace(event.TraceParent)
	if event.TraceParent != "" {
		tc, ok := observability.ParseTraceParent(event.TraceParent)
		if !ok {
			event.TraceParent = ""
		} else {
			event.TraceParent = tc.TraceParent()
		}
	}

	payload, err := model.NormalizeOutboxPayload(event.Payload)
	if err != nil {
		return err
	}
	event.Payload = payload

	dedupKey, err := model.NormalizeOutboxDedupKey(event.DedupKey)
	if err != nil {
		return err
	}
	event.DedupKey = dedupKey

	event.Status = strings.ToLower(strings.TrimSpace(event.Status))
	if event.Status == "" {
		event.Status = model.OutboxStatusPending
	}
	if event.Status != model.OutboxStatusPending {
		return fmt.Errorf("status %q cannot be enqueued; only pending events are accepted", event.Status)
	}
	if event.MaxAttempts == 0 {
		event.MaxAttempts = model.DefaultOutboxMaxAttempts
	}
	// Enqueue always starts a fresh lifecycle; ignore caller-supplied relay
	// state rather than persisting an inconsistent row.
	event.Attempts = 0
	event.LastError = ""
	event.ClaimedBy = nil
	event.ClaimedAt = nil
	event.LeaseUntil = nil
	event.ProcessedAt = nil
	if event.AvailableAt.IsZero() {
		event.AvailableAt = now
	} else {
		event.AvailableAt = event.AvailableAt.UTC()
	}
	return event.Validate()
}

// Claim atomically leases up to req.Limit due events. Pending events whose
// available_at <= now and processing events whose lease has expired are
// candidates; FOR UPDATE SKIP LOCKED lets concurrent relays claim disjoint
// batches without blocking each other.
func (r *OutboxRepo) Claim(ctx context.Context, req OutboxClaimRequest) ([]model.OutboxEvent, error) {
	if r == nil || r.db == nil {
		return nil, errors.New("claim outbox events: outbox repository is not configured")
	}
	claimerID := strings.TrimSpace(req.ClaimerID)
	if claimerID == "" {
		return nil, errors.New("claim outbox events: claimer id is required")
	}
	limit := req.Limit
	if limit <= 0 {
		limit = defaultOutboxClaimLimit
	}
	if limit > maxOutboxClaimLimit {
		limit = maxOutboxClaimLimit
	}
	lease := req.Lease
	if lease <= 0 {
		lease = defaultOutboxClaimLease
	}
	now := req.Now
	if now.IsZero() {
		now = r.nowUTC()
	} else {
		now = now.UTC()
	}

	events := []model.OutboxEvent{}
	err := r.db.SelectContext(ctx, &events, `
		WITH claimable AS (
			SELECT id
			FROM outbox_events
			WHERE (status = 'pending' AND available_at <= $1)
			   OR (status = 'processing' AND lease_until IS NOT NULL AND lease_until <= $1)
			ORDER BY available_at ASC, created_at ASC, id ASC
			FOR UPDATE SKIP LOCKED
			LIMIT $2
		)
		UPDATE outbox_events o
		SET status = 'processing',
			claimed_by = $3,
			claimed_at = $1,
			lease_until = $1 + make_interval(secs => $4::double precision),
			attempts = o.attempts + 1
		FROM claimable c
		WHERE o.id = c.id
		RETURNING `+outboxColumnsO,
		now, limit, claimerID, lease.Seconds())
	if err != nil {
		return nil, wrapDB("claim outbox events", err)
	}
	return events, nil
}

// FinalizeSuccess moves a still-owned processing event to terminal processed.
// It returns ErrOutboxLeaseLost when the claim is no longer owned by claimerID.
func (r *OutboxRepo) FinalizeSuccess(ctx context.Context, id, claimerID string, now time.Time) error {
	if r == nil || r.db == nil {
		return errors.New("finalize outbox event: outbox repository is not configured")
	}
	id = strings.TrimSpace(id)
	claimerID = strings.TrimSpace(claimerID)
	if id == "" || claimerID == "" {
		return errors.New("finalize outbox event: id and claimer id are required")
	}
	if now.IsZero() {
		now = r.nowUTC()
	} else {
		now = now.UTC()
	}

	var updated model.OutboxEvent
	err := r.db.GetContext(ctx, &updated, `
		UPDATE outbox_events o
		SET status = 'processed',
			processed_at = $3,
			claimed_by = NULL,
			claimed_at = NULL,
			lease_until = NULL
		WHERE o.id = $1 AND o.status = 'processing' AND o.claimed_by = $2
		RETURNING `+outboxColumnsO,
		id, claimerID, now)
	if errors.Is(err, sql.ErrNoRows) {
		return fmt.Errorf("finalize outbox event %s: %w", id, ErrOutboxLeaseLost)
	}
	if err != nil {
		return wrapDB("finalize outbox event", err)
	}
	return nil
}

// FinalizeFailure releases a still-owned claim, records the error, and either
// schedules an exponential retry or dead-letters the event when attempts
// reached max_attempts. It returns ErrOutboxLeaseLost when the claim is no
// longer owned by req.ClaimerID.
func (r *OutboxRepo) FinalizeFailure(ctx context.Context, req OutboxFailureRequest) (*model.OutboxEvent, error) {
	if r == nil || r.db == nil {
		return nil, errors.New("fail outbox event: outbox repository is not configured")
	}
	id := strings.TrimSpace(req.ID)
	claimerID := strings.TrimSpace(req.ClaimerID)
	if id == "" || claimerID == "" {
		return nil, errors.New("fail outbox event: id and claimer id are required")
	}
	now := req.Now
	if now.IsZero() {
		now = r.nowUTC()
	} else {
		now = now.UTC()
	}
	base := req.BackoffBase
	if base <= 0 {
		base = defaultOutboxBackoffMin
	}
	maxBackoff := req.BackoffMax
	if maxBackoff <= 0 {
		maxBackoff = defaultOutboxBackoffMax
	}
	if maxBackoff < base {
		maxBackoff = base
	}
	lastError := model.TruncateOutboxError(req.LastError)

	var updated model.OutboxEvent
	err := r.db.GetContext(ctx, &updated, `
		UPDATE outbox_events o
		SET status = CASE WHEN o.attempts >= o.max_attempts THEN 'dead' ELSE 'pending' END,
			processed_at = CASE WHEN o.attempts >= o.max_attempts THEN $2::timestamptz ELSE NULL END,
			last_error = $4,
			available_at = CASE
				WHEN o.attempts >= o.max_attempts THEN o.available_at
				ELSE $2::timestamptz + make_interval(secs => LEAST(
					$5::double precision * power(2, GREATEST(o.attempts - 1, 0)),
					$6::double precision))
			END,
			claimed_by = NULL,
			claimed_at = NULL,
			lease_until = NULL
		WHERE o.id = $1 AND o.status = 'processing' AND o.claimed_by = $3
		RETURNING `+outboxColumnsO,
		id, now, claimerID, lastError, base.Seconds(), maxBackoff.Seconds())
	if errors.Is(err, sql.ErrNoRows) {
		return nil, fmt.Errorf("fail outbox event %s: %w", id, ErrOutboxLeaseLost)
	}
	if err != nil {
		return nil, wrapDB("fail outbox event", err)
	}
	return &updated, nil
}

// GetByID loads one event, or ErrNotFound when absent.
func (r *OutboxRepo) GetByID(ctx context.Context, id string) (*model.OutboxEvent, error) {
	if r == nil || r.db == nil {
		return nil, errors.New("load outbox event: outbox repository is not configured")
	}
	id = strings.TrimSpace(id)
	if id == "" {
		return nil, errors.New("load outbox event: id is required")
	}
	var event model.OutboxEvent
	if err := r.db.GetContext(ctx, &event,
		`SELECT `+outboxColumns+` FROM outbox_events WHERE id = $1`, id); err != nil {
		return nil, wrapDB("load outbox event", err)
	}
	return &event, nil
}

// RecordConsumerReceipt records (consumer, eventID) for idempotent consumers
// (migration 044 outbox_consumer_receipts). It returns recorded=true when this
// call inserted the receipt (first delivery) and false when the receipt already
// existed (duplicate delivery after a crash/reclaim). Consumers should perform
// their side effect in the same local transaction as this insert, or skip the
// side effect when recorded is false.
func (r *OutboxRepo) RecordConsumerReceipt(ctx context.Context, consumer, eventID, outcome string, now time.Time) (bool, error) {
	if r == nil || r.db == nil {
		return false, errors.New("record outbox consumer receipt: outbox repository is not configured")
	}
	consumer = strings.TrimSpace(consumer)
	eventID = strings.TrimSpace(eventID)
	if consumer == "" || eventID == "" {
		return false, errors.New("record outbox consumer receipt: consumer and event id are required")
	}
	if strings.TrimSpace(outcome) == "" {
		outcome = "processed"
	}
	if now.IsZero() {
		now = r.nowUTC()
	} else {
		now = now.UTC()
	}
	res, err := r.db.ExecContext(ctx, `
		INSERT INTO outbox_consumer_receipts (consumer, event_id, outcome, processed_at)
		VALUES ($1, $2::uuid, $3, $4)
		ON CONFLICT (consumer, event_id) DO NOTHING`, consumer, eventID, outcome, now)
	if err != nil {
		return false, wrapDB("record outbox consumer receipt", err)
	}
	rows, err := res.RowsAffected()
	if err != nil {
		return false, wrapDB("record outbox consumer receipt rows", err)
	}
	return rows == 1, nil
}

// GetByDedupKey loads the event with the given non-null dedup key, or
// ErrNotFound when absent.
func (r *OutboxRepo) GetByDedupKey(ctx context.Context, dedupKey string) (*model.OutboxEvent, error) {
	if r == nil || r.db == nil {
		return nil, errors.New("load outbox event: outbox repository is not configured")
	}
	key, err := model.NormalizeOutboxDedupKey(&dedupKey)
	if err != nil {
		return nil, err
	}
	if key == nil {
		return nil, errors.New("load outbox event: dedup key is required")
	}
	var event model.OutboxEvent
	if err := r.db.GetContext(ctx, &event,
		`SELECT `+outboxColumns+` FROM outbox_events WHERE dedup_key = $1`, *key); err != nil {
		return nil, wrapDB("load outbox event by dedup key", err)
	}
	return &event, nil
}
