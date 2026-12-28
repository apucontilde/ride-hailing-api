package service

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"log"
	"os"
	"strings"
	"sync"
	"time"

	"github.com/jmoiron/sqlx"

	"ride-hailing-api/internal/model"
	"ride-hailing-api/internal/observability"
	"ride-hailing-api/internal/repository"
)

const (
	defaultOutboxBatchSize  = 10
	defaultOutboxLease      = 30 * time.Second
	defaultOutboxBackoffMin = time.Second
	defaultOutboxBackoffMax = time.Hour
	defaultOutboxPoll       = time.Second
	outboxFinalizeTimeout   = 5 * time.Second
)

// OutboxDispatcher delivers one claimed event. Delivery is at-least-once: a
// relay may call Dispatch again for the same event after a crash/lease expiry,
// so dispatchers/consumers MUST be idempotent (use event.ID as the stable
// delivery key). Returning nil finalizes the event as processed; returning an
// error schedules a retry or dead-letters it at max_attempts.
type OutboxDispatcher interface {
	Dispatch(ctx context.Context, event model.OutboxEvent) error
}

// OutboxDispatcherFunc adapts a function to OutboxDispatcher.
type OutboxDispatcherFunc func(ctx context.Context, event model.OutboxEvent) error

func (f OutboxDispatcherFunc) Dispatch(ctx context.Context, event model.OutboxEvent) error {
	if f == nil {
		return errors.New("outbox dispatcher is nil")
	}
	return f(ctx, event)
}

// OutboxOutcome is a closed set of relay outcomes suitable for metrics and
// structured logging hooks.
type OutboxOutcome string

const (
	OutboxOutcomeDelivered      OutboxOutcome = "delivered"
	OutboxOutcomeRetried        OutboxOutcome = "retried"
	OutboxOutcomeDeadLettered   OutboxOutcome = "dead_lettered"
	OutboxOutcomeLeaseLost      OutboxOutcome = "lease_lost"
	OutboxOutcomeFinalizeFailed OutboxOutcome = "finalize_failed"
)

// OutboxObserver is the metrics/logging hook called once per event outcome.
// Implementations must be cheap and non-blocking.
type OutboxObserver interface {
	ObserveOutbox(ctx context.Context, event model.OutboxEvent, outcome OutboxOutcome, err error)
}

// OutboxObserverFunc adapts a function to OutboxObserver.
type OutboxObserverFunc func(ctx context.Context, event model.OutboxEvent, outcome OutboxOutcome, err error)

func (f OutboxObserverFunc) ObserveOutbox(ctx context.Context, event model.OutboxEvent, outcome OutboxOutcome, err error) {
	if f != nil {
		f(ctx, event, outcome, err)
	}
}

// OutboxBatchResult summarizes one RunOnce claim/dispatch pass.
type OutboxBatchResult struct {
	Claimed        int
	Processed      int
	Retried        int
	DeadLettered   int
	LeaseLost      int
	FinalizeFailed int
}

// OutboxService is the transactional-outbox producer/relay foundation:
// Enqueue/EnqueueTx for producers and RunOnce/Run for the relay worker. It is
// nil-safe and deliberately unwired: bootstrap code can opt in by constructing
// it with an OutboxRepo and a dispatcher and running RunOnce from a ticker
// (or calling Run directly).
type OutboxService struct {
	repo       repository.OutboxRepository
	dispatcher OutboxDispatcher

	claimerID   string
	batchSize   int
	lease       time.Duration
	backoffBase time.Duration
	backoffMax  time.Duration
	pollEvery   time.Duration
	now         func() time.Time
	observerMu  sync.RWMutex
	observer    OutboxObserver
}

// OutboxRelay is an alias for OutboxService in its relay-worker role.
type OutboxRelay = OutboxService

// NewOutboxService constructs a nil-safe outbox service/relay.
func NewOutboxService(repo repository.OutboxRepository, dispatcher OutboxDispatcher) *OutboxService {
	return &OutboxService{
		repo:        repo,
		dispatcher:  dispatcher,
		claimerID:   newOutboxClaimerID(),
		batchSize:   defaultOutboxBatchSize,
		lease:       defaultOutboxLease,
		backoffBase: defaultOutboxBackoffMin,
		backoffMax:  defaultOutboxBackoffMax,
		pollEvery:   defaultOutboxPoll,
		now:         func() time.Time { return time.Now().UTC() },
	}
}

func newOutboxClaimerID() string {
	buf := make([]byte, 8)
	if _, err := rand.Read(buf); err == nil {
		return fmt.Sprintf("outbox-%d-%s", os.Getpid(), hex.EncodeToString(buf))
	}
	return fmt.Sprintf("outbox-%d-%d", os.Getpid(), time.Now().UnixNano())
}

// SetClaimerID overrides the relay identity used for leases (tests,
// deployment-assigned worker names).
func (s *OutboxService) SetClaimerID(id string) {
	if s == nil {
		return
	}
	if trimmed := strings.TrimSpace(id); trimmed != "" {
		s.claimerID = trimmed
	}
}

// SetBatchSize overrides the per-claim batch size.
func (s *OutboxService) SetBatchSize(n int) {
	if s != nil && n > 0 {
		s.batchSize = n
	}
}

// SetLease overrides the claim lease duration.
func (s *OutboxService) SetLease(d time.Duration) {
	if s != nil && d > 0 {
		s.lease = d
	}
}

// SetBackoff overrides the retry backoff policy.
func (s *OutboxService) SetBackoff(base, max time.Duration) {
	if s == nil {
		return
	}
	if base > 0 {
		s.backoffBase = base
	}
	if max > 0 {
		s.backoffMax = max
	}
}

// SetPollInterval overrides Run's polling cadence.
func (s *OutboxService) SetPollInterval(d time.Duration) {
	if s != nil && d > 0 {
		s.pollEvery = d
	}
}

// SetClock overrides the clock used for claim/finalize timestamps.
func (s *OutboxService) SetClock(now func() time.Time) {
	if s == nil {
		return
	}
	if now != nil {
		s.now = now
	} else {
		s.now = func() time.Time { return time.Now().UTC() }
	}
}

// SetObserver installs a metrics/logging outcome hook. Safe to call while the
// relay loop is already running (main starts Run before router wiring).
func (s *OutboxService) SetObserver(observer OutboxObserver) {
	if s != nil {
		s.observerMu.Lock()
		s.observer = observer
		s.observerMu.Unlock()
	}
}

func (s *OutboxService) clockNow() time.Time {
	if s != nil && s.now != nil {
		return s.now().UTC()
	}
	return time.Now().UTC()
}

// Enqueue appends an event outside a caller transaction. A nil/unconfigured
// service is a no-op so call sites can be wired before the outbox is enabled.
func (s *OutboxService) Enqueue(ctx context.Context, event *model.OutboxEvent) error {
	if s == nil || s.repo == nil {
		return nil
	}
	if ctx == nil {
		ctx = context.Background()
	}
	captureOutboxTrace(ctx, event)
	return s.repo.Enqueue(ctx, event)
}

// captureOutboxTrace propagates the producer's active W3C trace context into
// the durable event so the relay worker continues the same trace.
func captureOutboxTrace(ctx context.Context, event *model.OutboxEvent) {
	if event == nil || event.TraceParent != "" {
		return
	}
	if tp := observability.TraceParentFromContext(ctx); tp != "" {
		event.TraceParent = tp
	}
}

// EnqueueTx appends an event inside the caller's transaction so it commits or
// rolls back atomically with the authoritative state change. A nil/unconfigured
// service is a no-op.
func (s *OutboxService) EnqueueTx(ctx context.Context, tx *sqlx.Tx, event *model.OutboxEvent) error {
	if s == nil || s.repo == nil {
		return nil
	}
	if tx == nil {
		return errors.New("enqueue outbox event: transaction is nil")
	}
	if ctx == nil {
		ctx = context.Background()
	}
	captureOutboxTrace(ctx, event)
	return s.repo.EnqueueTx(ctx, tx, event)
}

// RunOnce claims one due batch, dispatches each event, and finalizes it. It is
// the ticker-invocable worker entrypoint; a nil/unconfigured service is a
// no-op. Per-event failures are returned joined after all claimed events have
// been attempted so one bad event cannot starve the rest of the batch.
func (s *OutboxService) RunOnce(ctx context.Context) (OutboxBatchResult, error) {
	var result OutboxBatchResult
	if ctx == nil {
		ctx = context.Background()
	}
	if s == nil || s.repo == nil {
		return result, nil
	}
	if s.claimerID == "" {
		s.claimerID = newOutboxClaimerID()
	}
	if s.batchSize <= 0 {
		s.batchSize = defaultOutboxBatchSize
	}
	if s.lease <= 0 {
		s.lease = defaultOutboxLease
	}
	if s.backoffBase <= 0 {
		s.backoffBase = defaultOutboxBackoffMin
	}
	if s.backoffMax <= 0 {
		s.backoffMax = defaultOutboxBackoffMax
	}
	if s.backoffMax < s.backoffBase {
		s.backoffMax = s.backoffBase
	}
	dispatcher := s.dispatcher
	if dispatcher == nil {
		return result, errors.New("outbox relay: dispatcher is not configured")
	}

	events, err := s.repo.Claim(ctx, repository.OutboxClaimRequest{
		ClaimerID: s.claimerID,
		Limit:     s.batchSize,
		Lease:     s.lease,
		Now:       s.clockNow(),
	})
	if err != nil {
		return result, err
	}
	result.Claimed = len(events)

	var errs []error
	for i := range events {
		event := events[i]
		eventCtx := ctx
		if event.TraceParent != "" {
			eventCtx = observability.ContextWithTraceParent(ctx, event.TraceParent)
		}
		eventCtx, span := observability.StartSpan(eventCtx, "outbox.dispatch", observability.SpanKindConsumer,
			observability.Attr("outbox.event_type", event.EventType),
			observability.Attr("outbox.aggregate_type", event.AggregateType),
			observability.Attr("outbox.aggregate_id", event.AggregateID),
			observability.Attr("outbox.attempt", event.Attempts),
		)
		if dispatchErr := dispatchOutboxEvent(eventCtx, dispatcher, event); dispatchErr != nil {
			span.End(dispatchErr)
			finalizeCtx, cancel := outboxFinalizeContext(ctx)
			updated, finErr := s.repo.FinalizeFailure(finalizeCtx, repository.OutboxFailureRequest{
				ID:          event.ID,
				ClaimerID:   s.claimerID,
				LastError:   dispatchErr.Error(),
				Now:         s.clockNow(),
				BackoffBase: s.backoffBase,
				BackoffMax:  s.backoffMax,
			})
			cancel()
			if finErr != nil {
				if errors.Is(finErr, repository.ErrOutboxLeaseLost) {
					result.LeaseLost++
					s.observe(ctx, event, OutboxOutcomeLeaseLost, finErr)
				} else {
					result.FinalizeFailed++
					s.observe(ctx, event, OutboxOutcomeFinalizeFailed, finErr)
				}
				errs = append(errs, finErr)
				continue
			}
			if updated != nil && updated.IsDeadLetter() {
				result.DeadLettered++
				if updated.LastError == "" {
					updated.LastError = model.TruncateOutboxError(dispatchErr.Error())
				}
				s.observe(ctx, *updated, OutboxOutcomeDeadLettered, dispatchErr)
			} else {
				result.Retried++
				if updated != nil {
					event = *updated
				}
				s.observe(ctx, event, OutboxOutcomeRetried, dispatchErr)
			}
			continue
		}

		span.End(nil)
		finalizeCtx, cancel := outboxFinalizeContext(ctx)
		finErr := s.repo.FinalizeSuccess(finalizeCtx, event.ID, s.claimerID, s.clockNow())
		cancel()
		if finErr != nil {
			if errors.Is(finErr, repository.ErrOutboxLeaseLost) {
				result.LeaseLost++
				s.observe(ctx, event, OutboxOutcomeLeaseLost, finErr)
			} else {
				result.FinalizeFailed++
				s.observe(ctx, event, OutboxOutcomeFinalizeFailed, finErr)
			}
			errs = append(errs, finErr)
			continue
		}
		result.Processed++
		event.Status = model.OutboxStatusProcessed
		s.observe(ctx, event, OutboxOutcomeDelivered, nil)
	}
	return result, errors.Join(errs...)
}

func outboxFinalizeContext(ctx context.Context) (context.Context, context.CancelFunc) {
	base := context.WithoutCancel(ctx)
	return context.WithTimeout(base, outboxFinalizeTimeout)
}

func dispatchOutboxEvent(ctx context.Context, dispatcher OutboxDispatcher, event model.OutboxEvent) (err error) {
	defer func() {
		if recovered := recover(); recovered != nil {
			err = fmt.Errorf("outbox dispatcher panic: %v", recovered)
		}
	}()
	return dispatcher.Dispatch(ctx, event)
}

func (s *OutboxService) observe(ctx context.Context, event model.OutboxEvent, outcome OutboxOutcome, err error) {
	s.observerMu.RLock()
	observer := s.observer
	s.observerMu.RUnlock()
	if observer != nil {
		observer.ObserveOutbox(ctx, event, outcome, err)
	}
	if outcome == OutboxOutcomeDelivered {
		return
	}
	log.Printf("[outbox] event=%s type=%s aggregate=%s/%s outcome=%s err=%v",
		event.ID, event.EventType, event.AggregateType, event.AggregateID, outcome, err)
}

// Run polls RunOnce on a ticker until ctx is cancelled. It is a minimal
// worker-loop entrypoint for bootstrap code; tests can call RunOnce directly
// for deterministic single-pass assertions. A nil/unconfigured service blocks
// until ctx is cancelled and returns nil.
func (s *OutboxService) Run(ctx context.Context, interval time.Duration) error {
	if ctx == nil {
		ctx = context.Background()
	}
	if s == nil || s.repo == nil {
		<-ctx.Done()
		return nil
	}
	if interval <= 0 {
		interval = s.pollEvery
		if interval <= 0 {
			interval = defaultOutboxPoll
		}
	}
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for {
		if _, err := s.RunOnce(ctx); err != nil && ctx.Err() == nil {
			log.Printf("[outbox] relay tick failed: %v", err)
		}
		select {
		case <-ctx.Done():
			return nil
		case <-ticker.C:
		}
	}
}
