package repository

import (
	"database/sql"
	"time"

	"github.com/jmoiron/sqlx"

	"ride-hailing-api/internal/model"
)

// FareRepository is the LOCAL read side of the pricing engine (api_plans/
// STATUS.md [fare]). Every method reads the MAIN database: a
// region's price, timezone and default flag resolve locally even when that
// region's road network lives in another Postgres, so a down city datasource
// degrades to an estimate and never to a pricing outage.
type FareRepository interface {
	// GetFareRegion returns the pricing attributes of one region. A region
	// that has never been seeded is ErrNotFound.
	GetFareRegion(regionID string) (*model.FareRegion, error)
	// GetActiveFareRate returns the rate card effective at `at` — effective_from
	// <= at AND (effective_to IS NULL OR effective_to > at), newest first. A
	// region/class with no such row is ErrNotFound, which the service turns
	// into a configuration error (never a fallback to another region's card).
	GetActiveFareRate(regionID, vehicleType string, at time.Time) (*model.FareRate, error)
	// GetFareRateByID returns a card by its primary key, ignoring the
	// effective window. It is the completion recompute seam
	// (api_plans/01_[fare]_actuals_recompute_on_completion.md): a finished ride
	// prices against the card it BOOKED (rides.fare_rate_id), so a rate change
	// between booking and completion cannot retroactively reprice it. A card
	// row is immutable, so this is deterministic; a missing row is ErrNotFound.
	GetFareRateByID(rateID string) (*model.FareRate, error)
	// ListDemandWindows returns every demand window of a region; an empty table
	// or region yields an empty slice, never nil.
	ListDemandWindows(regionID string) ([]model.FareDemandWindow, error)
	// DefaultRegionID returns the routing registry's default_region = TRUE row,
	// the fallback used when a ride has NO region at all (a straight-line
	// estimate, or the legacy unscoped path). It is NOT a cross-region price
	// fallback. No default row is ErrNotFound.
	DefaultRegionID() (string, error)
	// ListActiveFareTaxFeeRules returns the effective version of every tax/fee
	// rule for the region at `at` (one active row per code, newest
	// effective_from wins). An empty set is an empty slice, never nil.
	ListActiveFareTaxFeeRules(regionID string, at time.Time) ([]model.FareTaxFeeRule, error)
	// GetRideFareBreakdown returns a ride's persisted booked/final integer-minor
	// breakdown and booked rule snapshot. A legacy ride with no stored snapshot
	// is ErrNotFound (callers fall back to the legacy fields at the boundary).
	GetRideFareBreakdown(rideID string) (*model.RideFareBreakdown, error)
	// SaveRideFareBreakdown writes/updates the ride's breakdown snapshot. It is
	// an additive rides-domain column update guarded by currency consistency.
	SaveRideFareBreakdown(b *model.RideFareBreakdown) error
}

var _ FareRepository = (*FareRepo)(nil)

// FareRepo is the DB-backed FareRepository plus the in-process immutable read
// caches from api_plans/api_plans/STATUS.md [cache]. Every row set it
// caches (fare_regions, active fare_rates, fare_rates by id,
// fare_demand_windows, and the routing default-region row) is operator-only
// authored via make seed-fares / cmd/faretool or manual SQL; there is no runtime
// write path. Live fleet state (CountNearbyDrivers) is never cached here.
//
// Refresh semantics: a successful load is cached for at most the declared
// max-age; active fare-card entries also expire at the resolved row's own
// effective_to and at the next not-yet-effective row's effective_from (plan
// D3). Failures (including a DB error) are never cached. After an operator
// write, the next restart picks it up immediately; otherwise the change is
// visible within the affected entry's max-age / effective boundary.
type FareRepo struct {
	db *sqlx.DB

	regionCache   *snapshotCache[*model.FareRegion]
	rateCache     *snapshotCache[*model.FareRate]
	rateByIDCache *snapshotCache[*model.FareRate]
	windowsCache  *snapshotCache[[]model.FareDemandWindow]
	defaultCache  *snapshotCache[string]
	rulesCache    *snapshotCache[[]model.FareTaxFeeRule]
}

func NewFareRepo(db *sqlx.DB) *FareRepo {
	return &FareRepo{
		db:            db,
		regionCache:   newSnapshotCache[*model.FareRegion]("fare_regions", fareRegionCacheMaxAge),
		rateCache:     newSnapshotCache[*model.FareRate]("active fare_rates", activeFareRateCacheMaxAge),
		rateByIDCache: newSnapshotCache[*model.FareRate]("fare_rates by id", fareRateByIDCacheMaxAge),
		windowsCache:  newSnapshotCache[[]model.FareDemandWindow]("fare_demand_windows", demandWindowCacheMaxAge),
		defaultCache:  newSnapshotCache[string]("routing_regions default", defaultRegionCacheMaxAge),
		rulesCache:    newSnapshotCache[[]model.FareTaxFeeRule]("fare_tax_fee_rules", fareTaxFeeRuleCacheMaxAge),
	}
}

// setReadCacheClock injects a clock into every FareRepo cache. Intended for
// tests (the fake-clock acceptance gates); production uses time.Now.
func (r *FareRepo) setReadCacheClock(now func() time.Time) {
	r.regionCache.setNow(now)
	r.rateCache.setNow(now)
	r.rateByIDCache.setNow(now)
	r.windowsCache.setNow(now)
	r.defaultCache.setNow(now)
	r.rulesCache.setNow(now)
}

func cloneFareRegion(in *model.FareRegion) *model.FareRegion {
	if in == nil {
		return nil
	}
	cp := *in
	return &cp
}

func cloneFareRate(in *model.FareRate) *model.FareRate {
	if in == nil {
		return nil
	}
	cp := *in
	if in.EffectiveTo != nil {
		t := *in.EffectiveTo
		cp.EffectiveTo = &t
	}
	return &cp
}

func cloneDemandWindows(in []model.FareDemandWindow) []model.FareDemandWindow {
	out := make([]model.FareDemandWindow, len(in))
	copy(out, in)
	return out
}

func (r *FareRepo) GetFareRegion(regionID string) (*model.FareRegion, error) {
	return r.regionCache.get(
		regionID,
		func(time.Time) (*model.FareRegion, time.Time, time.Time, error) {
			region := &model.FareRegion{}
			err := r.db.Get(region, `
				SELECT region_id, currency, timezone, created_at, updated_at
				FROM fare_regions WHERE region_id = $1`, regionID)
			if err != nil {
				return nil, time.Time{}, time.Time{}, wrapDB("load fare region", err)
			}
			return region, time.Time{}, time.Time{}, nil
		},
		cloneFareRegion,
		alwaysUsable[*model.FareRegion],
	)
}

// activeFareRatesSQL returns every row for (region, vehicle_type) whose
// effective window has not already ended at $3, newest effective_from first.
// The active row is the first one with effective_from <= at; the remaining
// future rows tell us the next effective boundary (plan D3).
const activeFareRatesSQL = `
	SELECT id, region_id, vehicle_type, currency,
	       base_fare_cents, per_km_cents, per_min_cents,
	       grade_uplift_factor::float8 AS grade_uplift_factor,
	       grade_uplift_cap::float8 AS grade_uplift_cap,
	       effective_from, effective_to, created_at
	FROM fare_rates
	WHERE region_id = $1 AND vehicle_type = $2
	  AND (effective_to IS NULL OR effective_to > $3)
	ORDER BY effective_from DESC`

// selectActiveFareRate mirrors the SQL effective-window query over rows
// ordered effective_from DESC. It returns the active row at `at` and the next
// instant at which the answer can change: the earlier of the active row's
// effective_to and the smallest future effective_from that would become active.
// A future row whose window never becomes valid (effective_to <= effective_from)
// is ignored. No active row is ErrNotFound.
func selectActiveFareRate(rows []model.FareRate, at time.Time) (*model.FareRate, time.Time, error) {
	var active *model.FareRate
	var boundary time.Time
	for i := range rows {
		row := &rows[i]
		// Mirror the SQL's ended-window exclusion even for direct unit tests.
		if row.EffectiveTo != nil && !row.EffectiveTo.After(at) {
			continue
		}
		if !row.EffectiveFrom.After(at) {
			if active == nil {
				active = row
				if row.EffectiveTo != nil {
					boundary = *row.EffectiveTo
				}
			}
			continue
		}
		// A future row becomes a candidate only if its own window will be
		// valid when it starts (effective_to IS NULL OR effective_to > from).
		if row.EffectiveTo != nil && !row.EffectiveTo.After(row.EffectiveFrom) {
			continue
		}
		if boundary.IsZero() || row.EffectiveFrom.Before(boundary) {
			boundary = row.EffectiveFrom
		}
	}
	if active == nil {
		return nil, time.Time{}, wrapDB("load active fare rate", sql.ErrNoRows)
	}
	return active, boundary, nil
}

func (r *FareRepo) GetActiveFareRate(regionID, vehicleType string, at time.Time) (*model.FareRate, error) {
	// Key by region + vehicle; the effective window is part of the entry's
	// validity (validFrom/boundary), so a lookup outside the cached row's
	// window misses and reloads. In the service path `at` is the request's
	// `now`, so an entry is reused until min(now+maxAge, effective boundary).
	key := regionID + "\x00" + vehicleType
	return r.rateCache.get(
		key,
		func(time.Time) (*model.FareRate, time.Time, time.Time, error) {
			var rows []model.FareRate
			if err := r.db.Select(&rows, activeFareRatesSQL, regionID, vehicleType, at); err != nil {
				return nil, time.Time{}, time.Time{}, wrapDB("load active fare rate", err)
			}
			rate, boundary, err := selectActiveFareRate(rows, at)
			if err != nil {
				return nil, time.Time{}, time.Time{}, err
			}
			// validFrom is the lookup instant this snapshot answered: a later
			// request (>= validFrom) is still inside the same effective window
			// until boundary; a historical lookup (< validFrom) misses.
			return rate, at, boundary, nil
		},
		cloneFareRate,
		func(_ *model.FareRate, validFrom, boundary time.Time) bool {
			if at.Before(validFrom) {
				return false
			}
			if !boundary.IsZero() && !at.Before(boundary) {
				return false
			}
			return true
		},
	)
}

// GetFareRateByID loads a rate card by primary key, with NO effective-window
// filter: the completion recompute prices a finished ride against the card it
// booked, even if that card was superseded or closed since. Card rows are
// immutable, so the result is cached under the same declared max-age backstop
// (plan D2: safe to hold; D5: still bounded/observable).
func (r *FareRepo) GetFareRateByID(rateID string) (*model.FareRate, error) {
	return r.rateByIDCache.get(
		rateID,
		func(time.Time) (*model.FareRate, time.Time, time.Time, error) {
			rate := &model.FareRate{}
			err := r.db.Get(rate, `
				SELECT id, region_id, vehicle_type, currency,
				       base_fare_cents, per_km_cents, per_min_cents,
				       grade_uplift_factor::float8 AS grade_uplift_factor,
				       grade_uplift_cap::float8 AS grade_uplift_cap,
				       effective_from, effective_to, created_at
				FROM fare_rates
				WHERE id = $1`, rateID)
			if err != nil {
				return nil, time.Time{}, time.Time{}, wrapDB("load fare rate by id", err)
			}
			return rate, time.Time{}, time.Time{}, nil
		},
		cloneFareRate,
		alwaysUsable[*model.FareRate],
	)
}

func (r *FareRepo) ListDemandWindows(regionID string) ([]model.FareDemandWindow, error) {
	return r.windowsCache.get(
		regionID,
		func(time.Time) ([]model.FareDemandWindow, time.Time, time.Time, error) {
			// Initialized, never nil, so callers can range over it.
			windows := []model.FareDemandWindow{}
			err := r.db.Select(&windows, `
				SELECT id, region_id, name, day_mask, start_minute, end_minute,
				       multiplier::float8 AS multiplier, created_at
				FROM fare_demand_windows
				WHERE region_id = $1
				ORDER BY start_minute`, regionID)
			if err != nil {
				return nil, time.Time{}, time.Time{}, wrapDB("load fare demand windows", err)
			}
			return windows, time.Time{}, time.Time{}, nil
		},
		cloneDemandWindows,
		alwaysUsable[[]model.FareDemandWindow],
	)
}

func (r *FareRepo) DefaultRegionID() (string, error) {
	return r.defaultCache.get(
		"default_region",
		func(time.Time) (string, time.Time, time.Time, error) {
			var regionID string
			err := r.db.Get(&regionID, `
				SELECT region_id FROM routing_regions
				WHERE default_region = TRUE
				ORDER BY region_id
				LIMIT 1`)
			if err != nil {
				return "", time.Time{}, time.Time{}, wrapDB("load default region", err)
			}
			return regionID, time.Time{}, time.Time{}, nil
		},
		func(v string) string { return v },
		alwaysUsable[string],
	)
}
