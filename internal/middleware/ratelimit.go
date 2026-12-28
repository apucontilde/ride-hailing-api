package middleware

import (
	"context"
	"log"
	"net/http"
	"strconv"
	"sync"
	"time"

	"github.com/gin-gonic/gin"

	"ride-hailing-api/internal/state"
)

const (
	rateLimitStoreTimeout    = 2 * time.Second
	rateLimitCleanupInterval = 5 * time.Minute
)

// memoryRateLimitStore is the default single-instance sliding-window store.
// It preserves the pre-shared-state RateLimiter behavior exactly: a mutex,
// a per-key slice of admitted hit timestamps, and a 5-minute cleanup ticker.
type memoryRateLimitStore struct {
	mu       sync.Mutex
	requests map[string][]time.Time
	window   time.Duration
}

func newMemoryRateLimitStore(window time.Duration) *memoryRateLimitStore {
	s := &memoryRateLimitStore{
		requests: make(map[string][]time.Time),
		window:   window,
	}
	go s.cleanup()
	return s
}

func (s *memoryRateLimitStore) Allow(_ context.Context, req state.RateLimitRequest) (state.RateLimitDecision, error) {
	if req.Limit <= 0 {
		return state.RateLimitDecision{Allowed: false, Remaining: 0, RetryAfter: req.Window}, nil
	}
	now := req.Now
	if now.IsZero() {
		now = time.Now()
	}
	cutoff := now.Add(-req.Window)

	s.mu.Lock()
	defer s.mu.Unlock()
	times := s.requests[req.Key]
	valid := make([]time.Time, 0, len(times)+1)
	for _, t := range times {
		if t.After(cutoff) {
			valid = append(valid, t)
		}
	}
	s.requests[req.Key] = valid

	if len(valid) >= req.Limit {
		retryAfter := time.Duration(0)
		if len(valid) > 0 {
			retryAfter = valid[0].Add(req.Window).Sub(now)
			if retryAfter < 0 {
				retryAfter = 0
			}
		}
		return state.RateLimitDecision{Allowed: false, Remaining: 0, RetryAfter: retryAfter}, nil
	}

	s.requests[req.Key] = append(valid, now)
	return state.RateLimitDecision{
		Allowed:   true,
		Remaining: req.Limit - len(s.requests[req.Key]),
	}, nil
}

func (s *memoryRateLimitStore) cleanup() {
	ticker := time.NewTicker(rateLimitCleanupInterval)
	defer ticker.Stop()
	for range ticker.C {
		cutoff := time.Now().Add(-s.window)
		s.mu.Lock()
		for key, times := range s.requests {
			valid := make([]time.Time, 0, len(times))
			for _, t := range times {
				if t.After(cutoff) {
					valid = append(valid, t)
				}
			}
			if len(valid) == 0 {
				delete(s.requests, key)
			} else {
				s.requests[key] = valid
			}
		}
		s.mu.Unlock()
	}
}

// RateLimiterOptions configures the shared-state rate limiter. Scope separates
// the per-route buckets (login/register/general/ride) in the shared store and
// also makes the key carry the authenticated user id when present. FailOpen
// controls the documented store-outage policy: false (default) fails closed
// with 503 RATE_LIMIT_UNAVAILABLE, true logs/metrics and allows the request.
// Now is a test seam; nil lets the Postgres backend use its database clock so
// replicas agree on window boundaries.
type RateLimiterOptions struct {
	Scope      string
	FailOpen   bool
	InstanceID string
	Observer   state.Observer
	Now        func() time.Time
}

type RateLimiter struct {
	limit      int
	window     time.Duration
	scope      string
	store      state.RateLimitStore
	failOpen   bool
	instanceID string
	observer   state.Observer
	now        func() time.Time
}

// NewRateLimiter constructs the default in-memory, single-instance limiter
// (unchanged response headers, 429 envelope, and sliding-window behavior).
func NewRateLimiter(limit int, window time.Duration) *RateLimiter {
	return newRateLimiter(limit, window, newMemoryRateLimitStore(window), RateLimiterOptions{})
}

// NewRateLimiterWithState constructs a limiter over a shared store
// (STATE_BACKEND=postgres in production). A nil store falls back to the
// single-instance in-memory implementation.
func NewRateLimiterWithState(store state.RateLimitStore, limit int, window time.Duration, opts RateLimiterOptions) *RateLimiter {
	if store == nil {
		return NewRateLimiter(limit, window)
	}
	rl := newRateLimiter(limit, window, store, opts)
	if pruner, ok := store.(state.RateLimitPruner); ok {
		go rl.sweep(pruner)
	}
	return rl
}

func newRateLimiter(limit int, window time.Duration, store state.RateLimitStore, opts RateLimiterOptions) *RateLimiter {
	return &RateLimiter{
		limit:      limit,
		window:     window,
		scope:      opts.Scope,
		store:      store,
		failOpen:   opts.FailOpen,
		instanceID: opts.InstanceID,
		observer:   opts.Observer,
		now:        opts.Now,
	}
}

func (rl *RateLimiter) sweep(pruner state.RateLimitPruner) {
	ticker := time.NewTicker(rateLimitCleanupInterval)
	defer ticker.Stop()
	for range ticker.C {
		ctx, cancel := context.WithTimeout(context.Background(), rateLimitStoreTimeout)
		if _, err := pruner.DeleteRateLimitHitsBefore(ctx, time.Now().Add(-rl.window)); err != nil {
			rl.observe(ctx, "prune", "store_error", err)
		}
		cancel()
	}
}

func (rl *RateLimiter) observe(ctx context.Context, op, outcome string, err error) {
	state.Emit(rl.observer, ctx, state.Event{
		Component:  "rate_limit",
		Op:         op,
		Outcome:    outcome,
		InstanceID: rl.instanceID,
		Err:        err,
	})
}

// keyFor preserves the single-instance IP-only key when Scope is empty. A
// scoped shared limiter keys by route and, when authenticated, by user id
// (falling back to client IP for unauthenticated routes), so replicas share
// the same per-user/IP/route window.
func (rl *RateLimiter) keyFor(c *gin.Context) string {
	ip := c.ClientIP()
	if rl.scope == "" {
		return ip
	}
	if raw, ok := c.Get("user_id"); ok {
		if uid, ok := raw.(string); ok && uid != "" {
			return rl.scope + "|user:" + uid
		}
	}
	return rl.scope + "|ip:" + ip
}

func (rl *RateLimiter) Middleware() gin.HandlerFunc {
	return func(c *gin.Context) {
		var now time.Time
		if rl.now != nil {
			now = rl.now()
		}
		ctx, cancel := context.WithTimeout(c.Request.Context(), rateLimitStoreTimeout)
		decision, err := rl.store.Allow(ctx, state.RateLimitRequest{
			Key:    rl.keyFor(c),
			Limit:  rl.limit,
			Window: rl.window,
			Now:    now,
		})
		cancel()

		if err != nil {
			log.Printf("rate limit: state store failed: %v", err)
			rl.observe(c.Request.Context(), "allow", "store_error", err)
			if rl.failOpen {
				rl.observe(c.Request.Context(), "allow", "fail_open", err)
				remaining := rl.limit - 1
				if remaining < 0 {
					remaining = 0
				}
				c.Header("X-RateLimit-Limit", strconv.Itoa(rl.limit))
				c.Header("X-RateLimit-Remaining", strconv.Itoa(remaining))
				c.Next()
				return
			}
			rl.observe(c.Request.Context(), "allow", "fail_closed", err)
			c.Set("error_code", "RATE_LIMIT_UNAVAILABLE")
			c.Header("Cache-Control", "no-store")
			c.Header("Retry-After", "1")
			c.Header("X-RateLimit-Limit", strconv.Itoa(rl.limit))
			c.Header("X-RateLimit-Remaining", "0")
			c.AbortWithStatusJSON(http.StatusServiceUnavailable, gin.H{
				"error": gin.H{"code": "RATE_LIMIT_UNAVAILABLE", "message": "rate limiter temporarily unavailable"},
			})
			return
		}

		if !decision.Allowed {
			rl.observe(c.Request.Context(), "allow", "limited", nil)
			c.Set("error_code", "RATE_LIMITED")
			retryAfter := int(rl.window.Seconds())
			// api_plans/[cache]_http_cache_semantics.md D2/G6: the 429 and its
			// replayed X-RateLimit-* headers must never be stored by a cache.
			c.Header("Cache-Control", "no-store")
			c.Header("Retry-After", strconv.Itoa(retryAfter))
			c.Header("X-RateLimit-Limit", strconv.Itoa(rl.limit))
			c.Header("X-RateLimit-Remaining", "0")
			c.AbortWithStatusJSON(http.StatusTooManyRequests, gin.H{
				"error": gin.H{"code": "RATE_LIMITED", "message": "too many requests"},
			})
			return
		}

		remaining := decision.Remaining
		if remaining < 0 {
			remaining = 0
		}
		c.Header("X-RateLimit-Limit", strconv.Itoa(rl.limit))
		c.Header("X-RateLimit-Remaining", strconv.Itoa(remaining))
		c.Next()
	}
}
