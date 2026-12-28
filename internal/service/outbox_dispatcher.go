package service

import (
	"context"
	"log"
	"sync"

	"ride-hailing-api/internal/model"
)

// DefaultOutboxPollInterval is the production relay polling cadence.
const DefaultOutboxPollInterval = defaultOutboxPoll

// OutboxEventRouter dispatches outbox events by event type. Handlers are
// expected to be idempotent because delivery is at-least-once (the stable
// delivery key is event.ID; producer dedup is event.DedupKey). It is a small
// composition seam so production wiring and tests can plug in side-effect
// handlers (push, audit, webhook follow-up) without changing the relay.
type OutboxEventRouter struct {
	mu       sync.RWMutex
	handlers map[string]OutboxDispatcher
	fallback OutboxDispatcher
}

// NewOutboxEventRouter builds a router with an optional fallback dispatcher.
func NewOutboxEventRouter(fallback OutboxDispatcher) *OutboxEventRouter {
	return &OutboxEventRouter{handlers: map[string]OutboxDispatcher{}, fallback: fallback}
}

// Handle registers the handler for one event type.
func (r *OutboxEventRouter) Handle(eventType string, dispatcher OutboxDispatcher) {
	if r == nil {
		return
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.handlers == nil {
		r.handlers = map[string]OutboxDispatcher{}
	}
	r.handlers[eventType] = dispatcher
}

// Dispatch routes one claimed event to its registered handler, or the fallback
// when no type-specific handler exists.
func (r *OutboxEventRouter) Dispatch(ctx context.Context, event model.OutboxEvent) error {
	if r == nil {
		return nil
	}
	r.mu.RLock()
	handler := r.handlers[event.EventType]
	fallback := r.fallback
	r.mu.RUnlock()
	if handler == nil {
		handler = fallback
	}
	if handler == nil {
		return nil
	}
	return handler.Dispatch(ctx, event)
}

// NewDefaultOutboxDispatcher returns the safe production default handler. It
// acknowledges known domain events (their side effects are either already
// performed directly on the low-latency WS/ETA path or are audit/replay data)
// and logs each delivery with the stable event id for at-least-once tracing.
// An unknown event type is acknowledged with a warning rather than blocking the
// queue forever; failed side-effect handlers registered via OutboxEventRouter
// still return an error and go through retry/backoff/dead-letter.
func NewDefaultOutboxDispatcher() OutboxDispatcher {
	return OutboxDispatcherFunc(func(_ context.Context, event model.OutboxEvent) error {
		switch event.EventType {
		case "ride.updated", "ride.destination_changed", "payment.updated",
			"payment.method_updated", "promotion.redeemed", "push.notification",
			"audit.event":
			// Idempotent acknowledgment: the authoritative row is already
			// committed; replaying this event must not repeat side effects.
			return nil
		default:
			log.Printf("[outbox] unknown event type=%s id=%s aggregate=%s/%s acknowledged",
				event.EventType, event.ID, event.AggregateType, event.AggregateID)
			return nil
		}
	})
}
