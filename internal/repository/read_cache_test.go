package repository

import (
	"database/sql/driver"
	"errors"
	"fmt"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"ride-hailing-api/internal/model"
)

func TestSnapshotCacheHitMaxAgeAndLogOnce(t *testing.T) {
	start := time.Date(2026, 12, 28, 12, 0, 0, 0, time.UTC)
	now := start
	cache := newSnapshotCache[string]("test-set", 100*time.Second)
	cache.now = func() time.Time { return now }
	var logs []string
	cache.logf = func(format string, args ...interface{}) { logs = append(logs, fmt.Sprintf(format, args...)) }

	loads := 0
	load := func(time.Time) (string, time.Time, time.Time, error) {
		loads++
		return fmt.Sprintf("v%d", loads), time.Time{}, time.Time{}, nil
	}
	get := func() string {
		t.Helper()
		v, err := cache.get("k", load, func(v string) string { return v }, alwaysUsable[string])
		if err != nil {
			t.Fatalf("get: %v", err)
		}
		return v
	}

	if got := get(); got != "v1" || loads != 1 {
		t.Fatalf("cold get = %q loads=%d, want v1/1", got, loads)
	}
	now = start.Add(10 * time.Second)
	if got := get(); got != "v1" || loads != 1 {
		t.Fatalf("warm get = %q loads=%d, want v1/1", got, loads)
	}
	// Warning threshold is 80% of max-age (80s). Still served, logs once.
	now = start.Add(80 * time.Second)
	if got := get(); got != "v1" || loads != 1 {
		t.Fatalf("stale-but-fresh get = %q loads=%d, want v1/1", got, loads)
	}
	if len(logs) != 1 {
		t.Fatalf("log-once warnings after first threshold crossing = %d, want 1", len(logs))
	}
	now = start.Add(90 * time.Second)
	if got := get(); got != "v1" || loads != 1 {
		t.Fatalf("second stale get = %q loads=%d, want v1/1", got, loads)
	}
	if len(logs) != 1 {
		t.Fatalf("log-once warnings after second stale get = %d, want still 1", len(logs))
	}
	// At exactly max-age the entry is no longer served.
	now = start.Add(100 * time.Second)
	if got := get(); got != "v2" || loads != 2 {
		t.Fatalf("max-age get = %q loads=%d, want v2/2", got, loads)
	}
	if len(logs) != 1 {
		t.Fatalf("warnings after refresh = %d, want 1", len(logs))
	}
	// A new snapshot gets its own log-once stale window.
	now = start.Add(180 * time.Second)
	if got := get(); got != "v2" || loads != 2 {
		t.Fatalf("second window get = %q loads=%d, want v2/2", got, loads)
	}
	if len(logs) != 2 {
		t.Fatalf("warnings after second stale window = %d, want 2", len(logs))
	}
}

func TestSnapshotCacheEffectiveBoundaryExpiry(t *testing.T) {
	start := time.Date(2026, 12, 28, 12, 0, 0, 0, time.UTC)
	now := start
	cache := newSnapshotCache[string]("effective", 100*time.Second)
	cache.now = func() time.Time { return now }
	boundary := start.Add(30 * time.Second)
	loads := 0
	load := func(time.Time) (string, time.Time, time.Time, error) {
		loads++
		if loads == 1 {
			return "old", time.Time{}, boundary, nil
		}
		return "new", time.Time{}, time.Time{}, nil
	}
	get := func() string {
		t.Helper()
		v, err := cache.get("k", load, func(v string) string { return v }, alwaysUsable[string])
		if err != nil {
			t.Fatalf("get: %v", err)
		}
		return v
	}

	if got := get(); got != "old" || loads != 1 {
		t.Fatalf("cold = %q loads=%d, want old/1", got, loads)
	}
	now = start.Add(29 * time.Second)
	if got := get(); got != "old" || loads != 1 {
		t.Fatalf("before boundary = %q loads=%d, want old/1", got, loads)
	}
	// The boundary expires the entry before max-age, and is exclusive.
	now = boundary
	if got := get(); got != "new" || loads != 2 {
		t.Fatalf("at boundary = %q loads=%d, want new/2", got, loads)
	}
	now = boundary.Add(time.Second)
	if got := get(); got != "new" || loads != 2 {
		t.Fatalf("after boundary = %q loads=%d, want new/2", got, loads)
	}
}

func TestSnapshotCacheUsableLookupWindow(t *testing.T) {
	start := time.Date(2026, 12, 28, 12, 0, 0, 0, time.UTC)
	now := start
	cache := newSnapshotCache[string]("window", time.Hour)
	cache.now = func() time.Time { return now }
	lookupAt := start
	loads := 0
	load := func(time.Time) (string, time.Time, time.Time, error) {
		loads++
		return fmt.Sprintf("v%d", loads), lookupAt, lookupAt.Add(time.Minute), nil
	}
	get := func(at time.Time) string {
		t.Helper()
		lookupAt = at
		v, err := cache.get("k", load, func(v string) string { return v }, func(_ string, validFrom, boundary time.Time) bool {
			if at.Before(validFrom) {
				return false
			}
			return boundary.IsZero() || at.Before(boundary)
		})
		if err != nil {
			t.Fatalf("get(%v): %v", at, err)
		}
		return v
	}

	if got := get(start); got != "v1" {
		t.Fatalf("initial = %q, want v1", got)
	}
	if got := get(start.Add(30 * time.Second)); got != "v1" {
		t.Fatalf("forward within window = %q, want cached v1", got)
	}
	if got := get(start.Add(-time.Second)); got != "v2" {
		t.Fatalf("historical lookup = %q, want reload v2", got)
	}
	if got := get(start.Add(time.Minute)); got != "v3" {
		t.Fatalf("at boundary = %q, want reload v3", got)
	}
}

func TestSnapshotCacheSingleFlightAndOtherKeysNotBlocked(t *testing.T) {
	cache := newSnapshotCache[string]("sf", time.Minute)
	var calls int32
	entered := make(chan struct{})
	release := make(chan struct{})
	load := func(time.Time) (string, time.Time, time.Time, error) {
		if atomic.AddInt32(&calls, 1) == 1 {
			close(entered)
		}
		<-release
		return "shared", time.Time{}, time.Time{}, nil
	}

	const n = 8
	start := make(chan struct{})
	var wg sync.WaitGroup
	results := make(chan string, n)
	errs := make(chan error, n)
	for i := 0; i < n; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			<-start
			v, err := cache.get("k", load, func(v string) string { return v }, alwaysUsable[string])
			if err != nil {
				errs <- err
				return
			}
			results <- v
		}()
	}
	close(start)
	<-entered
	// Another key completes while "k" is in flight.
	fastDone := make(chan error, 1)
	go func() {
		_, err := cache.get("other", func(time.Time) (string, time.Time, time.Time, error) {
			return "fast", time.Time{}, time.Time{}, nil
		}, func(v string) string { return v }, alwaysUsable[string])
		fastDone <- err
	}()
	select {
	case err := <-fastDone:
		if err != nil {
			t.Fatalf("other key: %v", err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("a different cache key was blocked by an in-flight load")
	}
	// Give the remaining goroutines a moment to join the in-flight call.
	time.Sleep(25 * time.Millisecond)
	close(release)
	wg.Wait()
	close(results)
	close(errs)
	for err := range errs {
		t.Fatalf("waiter error: %v", err)
	}
	count := 0
	for v := range results {
		count++
		if v != "shared" {
			t.Fatalf("waiter value = %q, want shared", v)
		}
	}
	if count != n {
		t.Fatalf("results = %d, want %d", count, n)
	}
	if got := atomic.LoadInt32(&calls); got != 1 {
		t.Fatalf("loader calls = %d, want exactly 1 single-flighted load", got)
	}
}

func TestSnapshotCacheFailuresAreNotCached(t *testing.T) {
	cache := newSnapshotCache[string]("fail", time.Minute)
	loads := 0
	load := func(time.Time) (string, time.Time, time.Time, error) {
		loads++
		if loads == 1 {
			return "", time.Time{}, time.Time{}, errors.New("db down")
		}
		return "ok", time.Time{}, time.Time{}, nil
	}
	if _, err := cache.get("k", load, func(v string) string { return v }, alwaysUsable[string]); err == nil {
		t.Fatal("first load must surface the error")
	}
	if loads != 1 {
		t.Fatalf("loads after failure = %d, want 1", loads)
	}
	v, err := cache.get("k", load, func(v string) string { return v }, alwaysUsable[string])
	if err != nil {
		t.Fatalf("second load: %v", err)
	}
	if v != "ok" || loads != 2 {
		t.Fatalf("second load = %q loads=%d, want ok/2", v, loads)
	}
	// Once successful it is a cache hit.
	if _, err := cache.get("k", load, func(v string) string { return v }, alwaysUsable[string]); err != nil {
		t.Fatal(err)
	}
	if loads != 2 {
		t.Fatalf("loads after hit = %d, want 2", loads)
	}
}

func TestSnapshotCacheConcurrentSafety(t *testing.T) {
	cache := newSnapshotCache[int]("concurrent", time.Minute)
	now := time.Date(2026, 12, 28, 12, 0, 0, 0, time.UTC)
	cache.now = func() time.Time { return now }
	var loads int32
	var wg sync.WaitGroup
	for g := 0; g < 32; g++ {
		wg.Add(1)
		go func(g int) {
			defer wg.Done()
			for i := 0; i < 50; i++ {
				key := fmt.Sprintf("k%d", (g+i)%5)
				v, err := cache.get(key, func(time.Time) (int, time.Time, time.Time, error) {
					atomic.AddInt32(&loads, 1)
					return int(atomic.LoadInt32(&loads)), time.Time{}, time.Time{}, nil
				}, func(v int) int { return v }, alwaysUsable[int])
				if err != nil || v <= 0 {
					t.Errorf("get(%s) = %d, %v", key, v, err)
					return
				}
			}
		}(g)
	}
	wg.Wait()
}

// ---- effective-dated fare selection ------------------------------------

func TestSelectActiveFareRate(t *testing.T) {
	base := time.Date(2026, 12, 28, 12, 0, 0, 0, time.UTC)
	ptr := func(t time.Time) *time.Time { return &t }
	rate := func(id string, from time.Time, to *time.Time) model.FareRate {
		return model.FareRate{ID: id, RegionID: "cr-sj", VehicleType: "sedan", EffectiveFrom: from, EffectiveTo: to}
	}

	t.Run("active_card_boundary_is_next_future_effective_from", func(t *testing.T) {
		rows := []model.FareRate{
			rate("new", base.Add(24*time.Hour), nil),
			rate("old", base.Add(-48*time.Hour), nil),
		}
		got, boundary, err := selectActiveFareRate(rows, base)
		if err != nil {
			t.Fatalf("select: %v", err)
		}
		if got.ID != "old" {
			t.Fatalf("active = %q, want old", got.ID)
		}
		if !boundary.Equal(base.Add(24 * time.Hour)) {
			t.Fatalf("boundary = %v, want next effective_from %v", boundary, base.Add(24*time.Hour))
		}
	})

	t.Run("boundary_is_min_of_active_effective_to_and_next_effective_from", func(t *testing.T) {
		activeTo := base.Add(12 * time.Hour)
		rows := []model.FareRate{
			rate("future", base.Add(24*time.Hour), nil),
			rate("active", base.Add(-48*time.Hour), ptr(activeTo)),
		}
		got, boundary, err := selectActiveFareRate(rows, base)
		if err != nil || got.ID != "active" {
			t.Fatalf("got %+v / %v, want active", got, err)
		}
		if !boundary.Equal(activeTo) {
			t.Fatalf("boundary = %v, want active effective_to %v", boundary, activeTo)
		}
	})

	t.Run("future_only_is_not_effective", func(t *testing.T) {
		rows := []model.FareRate{rate("future", base.Add(time.Hour), nil)}
		if _, _, err := selectActiveFareRate(rows, base); !errors.Is(err, ErrNotFound) {
			t.Fatalf("err = %v, want ErrNotFound", err)
		}
	})

	t.Run("expired_only_is_never_served", func(t *testing.T) {
		rows := []model.FareRate{rate("expired", base.Add(-48*time.Hour), ptr(base.Add(-time.Hour)))}
		if _, _, err := selectActiveFareRate(rows, base); !errors.Is(err, ErrNotFound) {
			t.Fatalf("err = %v, want ErrNotFound", err)
		}
	})

	t.Run("invalid_future_window_does_not_move_boundary", func(t *testing.T) {
		activeTo := ptr(base.Add(12 * time.Hour))
		badFrom := base.Add(2 * time.Hour)
		rows := []model.FareRate{
			rate("bad-future", badFrom, ptr(badFrom)), // zero-length window never active
			rate("active", base.Add(-time.Hour), activeTo),
		}
		got, boundary, err := selectActiveFareRate(rows, base)
		if err != nil || got.ID != "active" {
			t.Fatalf("got %+v / %v, want active", got, err)
		}
		if !boundary.Equal(*activeTo) {
			t.Fatalf("boundary = %v, want active effective_to %v", boundary, *activeTo)
		}
	})
}

// ---- FareRepo cache behavior against a scripted DB ---------------------

func fareRateRow(id string, from time.Time, to *time.Time, baseCents int) []driver.Value {
	var toVal driver.Value
	if to != nil {
		toVal = *to
	}
	created := from
	return []driver.Value{
		id, "cr-sj", "sedan", "USD", int64(baseCents), int64(150), int64(50),
		float64(0), float64(0), from, toVal, created,
	}
}

var fareRateColumns = []string{
	"id", "region_id", "vehicle_type", "currency",
	"base_fare_cents", "per_km_cents", "per_min_cents",
	"grade_uplift_factor", "grade_uplift_cap",
	"effective_from", "effective_to", "created_at",
}

func TestFareRepoActiveRateEffectiveBoundaryAndMaxAge(t *testing.T) {
	fixedNow := time.Date(2026, 12, 28, 12, 0, 0, 0, time.UTC)
	now := fixedNow
	boundary := fixedNow.Add(2 * time.Minute) // inside the 5m max-age
	oldFrom := fixedNow.Add(-48 * time.Hour)

	var rows [][]driver.Value
	db := newScriptedDB(func(query string, args []driver.NamedValue) ([]string, [][]driver.Value, error) {
		if strings.Contains(query, "FROM fare_rates") {
			dbRows := rows
			return fareRateColumns, dbRows, nil
		}
		return nil, nil, fmt.Errorf("unexpected query: %s", query)
	})
	sqlDB := db.open(t)

	repo := NewFareRepo(sqlDB)
	repo.setReadCacheClock(func() time.Time { return now })
	if repo.rateCache.maxAge != activeFareRateCacheMaxAge {
		t.Fatalf("rate cache maxAge = %v, want declared %v", repo.rateCache.maxAge, activeFareRateCacheMaxAge)
	}

	// The SQL returns rows newest-effective_from first.
	rows = [][]driver.Value{
		fareRateRow("new", boundary, nil, 600),
		fareRateRow("old", oldFrom, &boundary, 400),
	}

	rate, err := repo.GetActiveFareRate("cr-sj", "sedan", now)
	if err != nil || rate.ID != "old" || rate.BaseFareCents != 400 {
		t.Fatalf("cold active rate = %+v / %v, want old 400", rate, err)
	}
	if db.queryCount() != 1 {
		t.Fatalf("cold queries = %d, want 1", db.queryCount())
	}

	// Within the effective window and max-age: cache hit, same old card.
	now = fixedNow.Add(time.Minute)
	rate, err = repo.GetActiveFareRate("cr-sj", "sedan", now)
	if err != nil || rate.ID != "old" {
		t.Fatalf("cached rate = %+v / %v, want old", rate, err)
	}
	if db.queryCount() != 1 {
		t.Fatalf("cached queries = %d, want still 1", db.queryCount())
	}

	// At the effective boundary the entry expires even though max-age has not
	// elapsed: the future card is served, and the expired card never is.
	now = boundary
	rate, err = repo.GetActiveFareRate("cr-sj", "sedan", now)
	if err != nil || rate.ID != "new" || rate.BaseFareCents != 600 {
		t.Fatalf("at effective_from = %+v / %v, want new 600", rate, err)
	}
	if db.queryCount() != 2 {
		t.Fatalf("boundary reload queries = %d, want 2", db.queryCount())
	}

	// And the new card is cached within its window.
	now = boundary.Add(time.Minute)
	rate, err = repo.GetActiveFareRate("cr-sj", "sedan", now)
	if err != nil || rate.ID != "new" {
		t.Fatalf("new cached rate = %+v / %v, want new", rate, err)
	}
	if db.queryCount() != 2 {
		t.Fatalf("queries after new-card hit = %d, want 2", db.queryCount())
	}
}

func TestFareRepoActiveRateExpiredAndNotYetEffectiveAreNeverStale(t *testing.T) {
	fixedNow := time.Date(2026, 12, 28, 12, 0, 0, 0, time.UTC)
	now := fixedNow
	var rows [][]driver.Value
	db := newScriptedDB(func(query string, _ []driver.NamedValue) ([]string, [][]driver.Value, error) {
		if strings.Contains(query, "FROM fare_rates") {
			return fareRateColumns, rows, nil
		}
		return nil, nil, fmt.Errorf("unexpected query: %s", query)
	})
	repo := NewFareRepo(db.open(t))
	repo.setReadCacheClock(func() time.Time { return now })

	// Only a future card exists: not effective yet, error not cached.
	future := fixedNow.Add(30 * time.Second)
	rows = [][]driver.Value{fareRateRow("future", future, nil, 700)}
	if _, err := repo.GetActiveFareRate("cr-sj", "sedan", now); !errors.Is(err, ErrNotFound) {
		t.Fatalf("future card at now = %v, want ErrNotFound", err)
	}
	if db.queryCount() != 1 {
		t.Fatalf("queries after future-only miss = %d, want 1", db.queryCount())
	}
	if _, err := repo.GetActiveFareRate("cr-sj", "sedan", now); !errors.Is(err, ErrNotFound) {
		t.Fatalf("repeat future-only = %v, want ErrNotFound", err)
	}
	if db.queryCount() != 2 {
		t.Fatalf("ErrNotFound must not be cached; queries = %d, want 2", db.queryCount())
	}
	now = future
	rate, err := repo.GetActiveFareRate("cr-sj", "sedan", now)
	if err != nil || rate.ID != "future" || rate.BaseFareCents != 700 {
		t.Fatalf("at future effective_from = %+v / %v, want future 700", rate, err)
	}

	// A closed card is never served once effective_to has passed.
	oldFrom := fixedNow.Add(-48 * time.Hour)
	closed := fixedNow.Add(10 * time.Second)
	rows = [][]driver.Value{fareRateRow("closed", oldFrom, &closed, 300)}
	now = fixedNow.Add(20 * time.Second)
	if _, err := repo.GetActiveFareRate("cr-lc", "sedan", now); !errors.Is(err, ErrNotFound) {
		t.Fatalf("closed card past effective_to = %v, want ErrNotFound", err)
	}
}

func TestFareRepoMaxAgeRefreshWarningAndFailuresNotCached(t *testing.T) {
	fixedNow := time.Date(2026, 12, 28, 12, 0, 0, 0, time.UTC)
	now := fixedNow

	var mu sync.Mutex
	var cardBase int64 = 400
	failFareRegions := true
	db := newScriptedDB(func(query string, args []driver.NamedValue) ([]string, [][]driver.Value, error) {
		mu.Lock()
		defer mu.Unlock()
		switch {
		case strings.Contains(query, "FROM fare_regions"):
			if failFareRegions {
				return nil, nil, errors.New("db outage")
			}
			return []string{"region_id", "currency", "timezone", "created_at", "updated_at"},
				[][]driver.Value{{"cr-sj", "USD", "America/Costa_Rica", fixedNow, fixedNow}}, nil
		case strings.Contains(query, "FROM fare_rates") && strings.Contains(query, "WHERE id = $1"):
			return fareRateColumns, [][]driver.Value{{
				"rate-1", "cr-sj", "sedan", "USD", int64(500), int64(150), int64(50),
				float64(0), float64(0), fixedNow.Add(-time.Hour), nil, fixedNow,
			}}, nil
		case strings.Contains(query, "FROM fare_rates"):
			return fareRateColumns, [][]driver.Value{{
				"active", "cr-sj", "sedan", "USD", cardBase, int64(150), int64(50),
				float64(0), float64(0), fixedNow.Add(-time.Hour), nil, fixedNow,
			}}, nil
		case strings.Contains(query, "FROM fare_demand_windows"):
			return []string{"id", "region_id", "name", "day_mask", "start_minute", "end_minute", "multiplier", "created_at"}, nil, nil
		case strings.Contains(query, "default_region = TRUE"):
			return []string{"region_id"}, [][]driver.Value{{"cr-sj"}}, nil
		default:
			return nil, nil, fmt.Errorf("unexpected query: %s", query)
		}
	})
	repo := NewFareRepo(db.open(t))
	repo.setReadCacheClock(func() time.Time { return now })
	var logs []string
	repo.rateCache.logf = func(format string, args ...interface{}) { logs = append(logs, fmt.Sprintf(format, args...)) }

	// Cold then hit.
	rate, err := repo.GetActiveFareRate("cr-sj", "sedan", now)
	if err != nil || rate.BaseFareCents != 400 {
		t.Fatalf("cold rate = %+v / %v", rate, err)
	}
	// Simulate an operator write while the snapshot is still inside max-age.
	mu.Lock()
	cardBase = 999
	mu.Unlock()
	now = fixedNow.Add(2 * time.Minute)
	rate, err = repo.GetActiveFareRate("cr-sj", "sedan", now)
	if err != nil || rate.BaseFareCents != 400 {
		t.Fatalf("within max-age rate = %+v / %v, want cached 400", rate, err)
	}
	// Warning threshold (80% of 5m = 4m): served stale, logs exactly once.
	now = fixedNow.Add(4 * time.Minute)
	if _, getErr := repo.GetActiveFareRate("cr-sj", "sedan", now); getErr != nil {
		t.Fatal(getErr)
	}
	if _, getErr := repo.GetActiveFareRate("cr-sj", "sedan", now); getErr != nil {
		t.Fatal(getErr)
	}
	if len(logs) != 1 {
		t.Fatalf("warning logs = %d, want exactly 1 per stale window", len(logs))
	}
	// At max-age the cache refreshes and picks up the operator write.
	now = fixedNow.Add(5 * time.Minute)
	rate, err = repo.GetActiveFareRate("cr-sj", "sedan", now)
	if err != nil || rate.BaseFareCents != 999 {
		t.Fatalf("post-max-age rate = %+v / %v, want refreshed 999", rate, err)
	}

	// Failure (DB error) is never cached: first call errors, next succeeds.
	if _, getErr := repo.GetFareRegion("cr-sj"); getErr == nil {
		t.Fatal("first GetFareRegion must surface the DB error")
	}
	mu.Lock()
	failFareRegions = false
	mu.Unlock()
	region, err := repo.GetFareRegion("cr-sj")
	if err != nil || region.Currency != "USD" {
		t.Fatalf("second GetFareRegion = %+v / %v, want success", region, err)
	}
	// Cached region returns a fresh clone; mutation cannot poison the snapshot.
	region.Currency = "EUR"
	again, err := repo.GetFareRegion("cr-sj")
	if err != nil || again.Currency != "USD" {
		t.Fatalf("cloned GetFareRegion = %+v / %v, want immutable USD", again, err)
	}
}

func TestFareRepoCachesAllSetsAndClones(t *testing.T) {
	fixedNow := time.Date(2026, 12, 28, 12, 0, 0, 0, time.UTC)
	counts := map[string]int{}
	db := newScriptedDB(func(query string, args []driver.NamedValue) ([]string, [][]driver.Value, error) {
		switch {
		case strings.Contains(query, "FROM fare_regions"):
			counts["regions"]++
			return []string{"region_id", "currency", "timezone", "created_at", "updated_at"},
				[][]driver.Value{{"cr-sj", "USD", "America/Costa_Rica", fixedNow, fixedNow}}, nil
		case strings.Contains(query, "FROM fare_rates") && strings.Contains(query, "WHERE id = $1"):
			counts["rateByID"]++
			return fareRateColumns, [][]driver.Value{{
				"rate-1", "cr-sj", "sedan", "USD", int64(500), int64(150), int64(50),
				float64(0), float64(0), fixedNow.Add(-time.Hour), fixedNow.Add(time.Hour), fixedNow,
			}}, nil
		case strings.Contains(query, "FROM fare_demand_windows"):
			counts["windows"]++
			return []string{"id", "region_id", "name", "day_mask", "start_minute", "end_minute", "multiplier", "created_at"}, nil, nil
		case strings.Contains(query, "default_region = TRUE"):
			counts["default"]++
			return []string{"region_id"}, [][]driver.Value{{"cr-sj"}}, nil
		default:
			return nil, nil, fmt.Errorf("unexpected query: %s", query)
		}
	})
	repo := NewFareRepo(db.open(t))
	repo.setReadCacheClock(func() time.Time { return fixedNow })

	for i := 0; i < 2; i++ {
		if _, err := repo.GetFareRegion("cr-sj"); err != nil {
			t.Fatal(err)
		}
		rate, err := repo.GetFareRateByID("rate-1")
		if err != nil {
			t.Fatal(err)
		}
		// Clone deep-copies EffectiveTo.
		*rate.EffectiveTo = fixedNow.Add(99 * time.Hour)
		windows, err := repo.ListDemandWindows("cr-sj")
		if err != nil {
			t.Fatal(err)
		}
		if windows == nil || len(windows) != 0 {
			t.Fatalf("windows = %#v, want empty non-nil", windows)
		}
		id, err := repo.DefaultRegionID()
		if err != nil || id != "cr-sj" {
			t.Fatalf("default = %q / %v", id, err)
		}
	}
	for name, want := range map[string]int{"regions": 1, "rateByID": 1, "windows": 1, "default": 1} {
		if counts[name] != want {
			t.Errorf("%s queries = %d, want %d (warm calls must be cache hits)", name, counts[name], want)
		}
	}
	rate, err := repo.GetFareRateByID("rate-1")
	if err != nil {
		t.Fatal(err)
	}
	if !rate.EffectiveTo.Equal(fixedNow.Add(time.Hour)) {
		t.Fatalf("cached EffectiveTo = %v, want original %v (clone was shallow)", rate.EffectiveTo, fixedNow.Add(time.Hour))
	}
}

// ---- routing registry cache against a scripted DB ----------------------

var regionColumns = []string{
	"region_id", "level", "parent_region", "default_region",
	"bbox_lon_min", "bbox_lat_min", "bbox_lon_max", "bbox_lat_max", "datasource",
}

func regionRowValues() [][]driver.Value {
	return [][]driver.Value{{
		"cr-sj", "state", "cr", true,
		-84.5, 9.0, -83.5, 10.2, "",
	}}
}

func TestRoutingRegistryCacheHitExpiryFailureAndClone(t *testing.T) {
	start := time.Date(2026, 12, 28, 12, 0, 0, 0, time.UTC)

	t.Run("native", func(t *testing.T) {
		now := start
		fail := true
		db := newScriptedDB(func(query string, _ []driver.NamedValue) ([]string, [][]driver.Value, error) {
			if fail {
				return nil, nil, errors.New("db down")
			}
			return regionColumns, regionRowValues(), nil
		})
		repo := NewNavigationRepo(db.open(t), 50000)
		repo.regionCache.setNow(func() time.Time { return now })

		// Failed load is not cached.
		if _, err := repo.RegisteredRegions(); err == nil {
			t.Fatal("first load must surface the error")
		}
		if db.queryCount() != 1 {
			t.Fatalf("queries after failure = %d, want 1", db.queryCount())
		}
		fail = false
		got, err := repo.RegisteredRegions()
		if err != nil || len(got) != 1 || got[0].RegionID != "cr-sj" {
			t.Fatalf("second load = %+v / %v, want cr-sj", got, err)
		}
		if db.queryCount() != 2 {
			t.Fatalf("queries after success = %d, want 2", db.queryCount())
		}
		// Cache hit + returned slice is a defensive copy.
		got[0].RegionID = "tampered"
		again, err := repo.RegisteredRegions()
		if err != nil || again[0].RegionID != "cr-sj" {
			t.Fatalf("cached registry = %+v / %v, want uncorrupted cr-sj", again, err)
		}
		if db.queryCount() != 2 {
			t.Fatalf("queries after hit = %d, want 2", db.queryCount())
		}
		// Max-age expiry triggers a reload.
		now = start.Add(regionRegistryCacheMaxAge)
		if _, err := repo.RegisteredRegions(); err != nil {
			t.Fatal(err)
		}
		if db.queryCount() != 3 {
			t.Fatalf("queries after max-age = %d, want 3", db.queryCount())
		}
	})

	t.Run("pgrouting", func(t *testing.T) {
		now := start
		db := newScriptedDB(func(query string, _ []driver.NamedValue) ([]string, [][]driver.Value, error) {
			return regionColumns, regionRowValues(), nil
		})
		repo := NewPGRoutingRepo(db.open(t), 50000)
		repo.regionCache.setNow(func() time.Time { return now })
		for i := 0; i < 2; i++ {
			got, err := repo.RegisteredRegions()
			if err != nil || len(got) != 1 || got[0].RegionID != "cr-sj" {
				t.Fatalf("RegisteredRegions = %+v / %v", got, err)
			}
		}
		if db.queryCount() != 1 {
			t.Fatalf("warm pgrouting registry queries = %d, want 1", db.queryCount())
		}
		now = start.Add(regionRegistryCacheMaxAge)
		if _, err := repo.RegisteredRegions(); err != nil {
			t.Fatal(err)
		}
		if db.queryCount() != 2 {
			t.Fatalf("pgrouting registry queries after expiry = %d, want 2", db.queryCount())
		}
	})
}

// Compile-time assertion that driver.Rows is satisfied (guards helper drift).
var _ driver.Rows = (*scriptedRows)(nil)
