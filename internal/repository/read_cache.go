package repository

import (
	"log"
	"sync"
	"sync/atomic"
	"time"

	"ride-hailing-api/internal/model"
)

// In-process immutable read caches (api_plans/[cache]_immutable_read_caches.md).
//
// These caches hold ONLY row sets whose write path is operator-only:
//   - routing_regions (written by scripts/import-road-network.sh / an operator)
//   - fare_regions, fare_rates, fare_demand_windows (written by make seed-fares /
//     cmd/faretool / an operator)
//   - the routing default_region row (same operator-owned registry)
//
// They deliberately do NOT cache live fleet state (CountNearbyDrivers /
// FindNearbyDrivers / GetDriverLocation), ride rows or the state machine, auth
// sessions/tokens, or the PostGIS snap. Those must stay fresh per request.
//
// Mechanism (plan D1-D5):
//   - immutable snapshots published through an atomic.Pointer; readers never
//     take the writer mutex on a hit;
//   - one load per key per miss, shared by concurrent callers (single-flight
//     using the same done-channel pattern as the per-region graph cache);
//   - a declared max-age backstop plus an optional effective-dated boundary
//     (min(now+maxAge, boundary)); a served entry older than the warning
//     threshold logs exactly once per stale window;
//   - failures are never cached, so a database outage retries on the next call.
//
// Invalidation/operator semantics: an operator change (`make seed-fares`,
// `cmd/faretool`, an import) is picked up after the affected entry's max-age or
// on the process restart contract that already applies to the road graph
// (AGENTS.md fact 5). A rate-card change is additionally bounded by the row's
// own effective_from/effective_to boundary (plan D3). There is no Redis or any
// external dependency; with 2+ API replicas each pod holds its own snapshot
// islands, which is the documented trigger to revisit shared state.
//
// Declared staleness budgets (D5). The restart contract for the road graph is
// the ceiling; these finite max-ages are stricter and observable via the
// log-once warning below.
const (
	regionRegistryCacheMaxAge = 5 * time.Minute
	fareRegionCacheMaxAge     = 5 * time.Minute
	activeFareRateCacheMaxAge = 5 * time.Minute
	fareRateByIDCacheMaxAge   = 5 * time.Minute
	demandWindowCacheMaxAge   = 5 * time.Minute
	defaultRegionCacheMaxAge  = 5 * time.Minute
)

// readCacheLog is the logger used by the cache warning lines. It is a package
// variable so tests can capture the log-once warning without touching the
// process-wide logger; production keeps log.Printf.
var readCacheLog = log.Printf

// readCacheWarnFraction/readCacheWarnDivisor place the stale-serving warning at
// 80% of an entry's declared max-age: it fires only while the entry is still
// being served (before the hard max-age refresh) and exactly once per entry
// snapshot/stale window.
const (
	readCacheWarnFraction = 4
	readCacheWarnDivisor  = 5
)

type cacheEntry[T any] struct {
	value     T
	validFrom time.Time
	boundary  time.Time
	loadedAt  time.Time
	expiresAt time.Time
	warned    atomic.Bool
}

type cacheLoadCall[T any] struct {
	done      chan struct{}
	value     T
	validFrom time.Time
	boundary  time.Time
	loadedAt  time.Time
	err       error
}

// snapshotCache is a tiny keyed set of immutable snapshots. Entries are stored
// in a copy-on-write map published with atomic.Pointer so readers are lock-free
// on the hit path. A per-key single-flight entry serializes misses without
// blocking other keys.
type snapshotCache[T any] struct {
	name   string
	maxAge time.Duration
	// now is injectable for tests. It is only replaced before concurrent use.
	now  func() time.Time
	logf func(string, ...interface{})

	entries atomic.Pointer[map[string]*cacheEntry[T]]

	mu      sync.Mutex
	loading map[string]*cacheLoadCall[T]
}

func newSnapshotCache[T any](name string, maxAge time.Duration) *snapshotCache[T] {
	if maxAge <= 0 {
		maxAge = activeFareRateCacheMaxAge
	}
	return &snapshotCache[T]{
		name:   name,
		maxAge: maxAge,
		now:    time.Now,
		logf:   readCacheLog,
	}
}

// get returns the cached value for key when it is fresh and still accepted by
// usable, otherwise it loads exactly one value for concurrent callers. load
// returns the value, its validity start (validFrom; zero means no lower bound)
// and its effective boundary (zero means only maxAge applies). A load error is
// returned to the waiters of that attempt but never cached; a later call
// retries. clone protects the cached snapshot from caller mutation.
func (c *snapshotCache[T]) get(
	key string,
	load func(now time.Time) (value T, validFrom, boundary time.Time, err error),
	clone func(T) T,
	usable func(value T, validFrom, boundary time.Time) bool,
) (T, error) {
	var zero T
	for {
		now := c.now()
		if entry := c.lookup(key); entry != nil {
			if now.Before(entry.expiresAt) && usable(entry.value, entry.validFrom, entry.boundary) {
				c.warnIfStale(entry, now)
				return clone(entry.value), nil
			}
		}

		c.mu.Lock()
		// Re-check under the writer lock: a load may have published between the
		// lock-free check above and this critical section.
		now = c.now()
		if entry := c.lookup(key); entry != nil {
			if now.Before(entry.expiresAt) && usable(entry.value, entry.validFrom, entry.boundary) {
				c.mu.Unlock()
				c.warnIfStale(entry, now)
				return clone(entry.value), nil
			}
		}
		if call, ok := c.loading[key]; ok {
			c.mu.Unlock()
			<-call.done
			if call.err != nil {
				return zero, call.err
			}
			if usable(call.value, call.validFrom, call.boundary) {
				return clone(call.value), nil
			}
			// This caller's lookup window differs from the in-flight load's
			// (e.g. a historical fare lookup). Retry with its own load.
			continue
		}
		call := &cacheLoadCall[T]{done: make(chan struct{})}
		if c.loading == nil {
			c.loading = make(map[string]*cacheLoadCall[T])
		}
		c.loading[key] = call
		c.mu.Unlock()

		value, validFrom, boundary, err := load(now)
		loadedAt := now
		call.value, call.validFrom, call.boundary, call.loadedAt, call.err = value, validFrom, boundary, loadedAt, err

		var entry *cacheEntry[T]
		if err == nil && usable(value, validFrom, boundary) {
			expiresAt := loadedAt.Add(c.maxAge)
			if !boundary.IsZero() && boundary.Before(expiresAt) {
				expiresAt = boundary
			}
			// A load for a lookup instant whose effective window already lies in
			// the cache clock's past is returned to this caller but not stored:
			// it could never be valid for a later request.
			if expiresAt.After(loadedAt) {
				entry = &cacheEntry[T]{
					value:     value,
					validFrom: validFrom,
					boundary:  boundary,
					loadedAt:  loadedAt,
					expiresAt: expiresAt,
				}
			}
		}

		c.mu.Lock()
		if entry != nil {
			c.storeLocked(key, entry)
		}
		delete(c.loading, key)
		c.mu.Unlock()
		close(call.done) // publish call fields before waking waiters

		if err != nil {
			return zero, err
		}
		return clone(value), nil
	}
}

func (c *snapshotCache[T]) lookup(key string) *cacheEntry[T] {
	p := c.entries.Load()
	if p == nil {
		return nil
	}
	return (*p)[key]
}

// storeLocked publishes a new immutable map snapshot. Caller holds c.mu.
func (c *snapshotCache[T]) storeLocked(key string, entry *cacheEntry[T]) {
	old := c.entries.Load()
	next := make(map[string]*cacheEntry[T], 1)
	if old != nil {
		for k, v := range *old {
			next[k] = v
		}
	}
	next[key] = entry
	c.entries.Store(&next)
}

// warnIfStale logs once per cached snapshot when a still-served entry has aged
// past the warning threshold (80% of max-age). The hard expiry at maxAge still
// prevents ever serving an entry older than the declared max-age.
func (c *snapshotCache[T]) warnIfStale(entry *cacheEntry[T], now time.Time) {
	if entry.warned.Load() {
		return
	}
	threshold := c.maxAge * readCacheWarnFraction / readCacheWarnDivisor
	if threshold <= 0 {
		threshold = c.maxAge
	}
	age := now.Sub(entry.loadedAt)
	if age < threshold {
		return
	}
	if entry.warned.CompareAndSwap(false, true) {
		c.logf("[cache] %s: serving snapshot aged %s (max-age %s); operator write/restart or refresh will update it",
			c.name, age.Round(time.Millisecond), c.maxAge)
	}
}

func (c *snapshotCache[T]) setNow(now func() time.Time) {
	if now != nil {
		c.now = now
	}
}

func alwaysUsable[T any](T, time.Time, time.Time) bool { return true }

func cloneRegionRefs(in []model.RegionRef) []model.RegionRef {
	out := make([]model.RegionRef, len(in))
	copy(out, in)
	return out
}

func newRegionRegistryCache() *snapshotCache[[]model.RegionRef] {
	return newSnapshotCache[[]model.RegionRef]("routing_regions registry", regionRegistryCacheMaxAge)
}
