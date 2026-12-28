// Package features resolves opt-in, default-off feature flags from the
// deployment-wide environment defaults plus optional per-region overrides in
// the region_features table. A region row overrides the env default in both
// directions; absent/empty/unknown regions fall back to the env default.
package features

import (
	"log"
	"sync"
	"time"

	"github.com/jmoiron/sqlx"

	"ride-hailing-api/internal/config"
)

const (
	// FeatureTips gates POST /api/v1/rides/:id/tip and the rider tip UI.
	FeatureTips = "tips"
	// FeaturePGRouting gates per-region pgRouting engine selection.
	FeaturePGRouting = "pgrouting"
)

// All lists the feature keys exposed on GET /api/v1/version.
var All = []string{FeatureTips, FeaturePGRouting}

// Resolver resolves whether a feature is enabled for an optional region. A
// nil resolver is safe and resolves every feature to disabled (fail-closed).
type Resolver interface {
	// IsEnabled reports the effective value for feature in regionID. An
	// explicit region override wins; otherwise the env default applies.
	IsEnabled(feature, regionID string) bool
	// DefaultEnabled reports the deployment-wide env default for feature.
	DefaultEnabled(feature string) bool
	// RegionOverrides returns a copy of the explicit region overrides for
	// feature (region id -> enabled). It never returns nil.
	RegionOverrides(feature string) map[string]bool
}

// overrideTTL is the small read-through cache window for region_features rows.
// The table is operator-edited configuration, so a short TTL keeps per-request
// flag checks cheap without requiring a restart after an ops change.
const overrideTTL = 30 * time.Second

// Flags is the shared Resolver implementation. With a non-nil db it reads
// region_features through a short-lived cache; with a nil db (db-less test
// harnesses) it resolves purely from defaults + in-memory overrides.
type Flags struct {
	defaults config.FeatureFlags
	db       *sqlx.DB
	ttl      time.Duration

	mu        sync.Mutex
	overrides map[string]map[string]bool
	loadedAt  time.Time
	loaded    bool
	inMemory  bool
}

var _ Resolver = (*Flags)(nil)

// NewFlags builds the production resolver. db may be nil (db-less harnesses or
// unit tests), in which case only the env defaults are used until SetOverride
// is called.
func NewFlags(db *sqlx.DB, defaults config.FeatureFlags) *Flags {
	if db == nil {
		return NewInMemoryFlags(defaults, nil)
	}
	return &Flags{
		defaults:  defaults,
		db:        db,
		ttl:       overrideTTL,
		overrides: make(map[string]map[string]bool),
	}
}

// NewInMemoryFlags builds a resolver over static overrides, for tests and
// db-less harnesses. The map shape is feature key -> region id -> enabled.
func NewInMemoryFlags(defaults config.FeatureFlags, overrides map[string]map[string]bool) *Flags {
	f := &Flags{
		defaults:  defaults,
		overrides: make(map[string]map[string]bool),
		loaded:    true,
		inMemory:  true,
	}
	for feature, regions := range overrides {
		for regionID, enabled := range regions {
			f.SetOverride(feature, regionID, enabled)
		}
	}
	return f
}

// SetOverride sets an explicit region override in memory. It is intended for
// tests and db-less harnesses; DB-backed instances normally read rows from
// region_features. Setting an empty region id is a no-op.
func (f *Flags) SetOverride(feature, regionID string, enabled bool) {
	if f == nil || regionID == "" {
		return
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.overrides == nil {
		f.overrides = make(map[string]map[string]bool)
	}
	if f.overrides[feature] == nil {
		f.overrides[feature] = make(map[string]bool)
	}
	f.overrides[feature][regionID] = enabled
}

// Invalidate drops the cached region_overrides snapshot so the next read
// re-queries the database. In-memory instances are unaffected.
func (f *Flags) Invalidate() {
	if f == nil || f.inMemory {
		return
	}
	f.mu.Lock()
	f.loaded = false
	f.loadedAt = time.Time{}
	f.mu.Unlock()
}

// DefaultEnabled reports the global env default for feature.
func (f *Flags) DefaultEnabled(feature string) bool {
	if f == nil {
		return false
	}
	switch feature {
	case FeatureTips:
		return f.defaults.TipsEnabled
	case FeaturePGRouting:
		return f.defaults.PGRoutingEnabled
	default:
		return false
	}
}

// IsEnabled resolves feature for regionID: an explicit region row wins;
// otherwise (including empty/unknown region ids) the global env default applies.
func (f *Flags) IsEnabled(feature, regionID string) bool {
	if f == nil {
		return false
	}
	if regionID == "" {
		return f.DefaultEnabled(feature)
	}

	f.mu.Lock()
	defer f.mu.Unlock()
	f.refreshLocked()
	if regions, ok := f.overrides[feature]; ok {
		if enabled, ok := regions[regionID]; ok {
			return enabled
		}
	}
	return f.DefaultEnabled(feature)
}

// RegionOverrides returns a copy of the explicit overrides for feature.
func (f *Flags) RegionOverrides(feature string) map[string]bool {
	out := make(map[string]bool)
	if f == nil {
		return out
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	f.refreshLocked()
	for regionID, enabled := range f.overrides[feature] {
		out[regionID] = enabled
	}
	return out
}

// refreshLocked reloads region_features when the cache is stale. On a query
// error it keeps the previous snapshot and falls back to env defaults, so a
// transient database problem never turns a feature on (or crashes a request).
// Caller holds f.mu.
func (f *Flags) refreshLocked() {
	if f.inMemory || f.db == nil {
		return
	}
	if f.loaded && time.Since(f.loadedAt) < f.ttl {
		return
	}
	if f.ttl <= 0 {
		f.ttl = overrideTTL
	}

	var rows []struct {
		FeatureKey string `db:"feature_key"`
		RegionID   string `db:"region_id"`
		Enabled    bool   `db:"enabled"`
	}
	if err := f.db.Select(&rows, `SELECT feature_key, region_id, enabled FROM region_features`); err != nil {
		log.Printf("[features] failed to load region_features; falling back to env defaults: %v", err)
		f.loaded = true
		f.loadedAt = time.Now()
		return
	}

	next := make(map[string]map[string]bool)
	for _, row := range rows {
		if next[row.FeatureKey] == nil {
			next[row.FeatureKey] = make(map[string]bool)
		}
		next[row.FeatureKey][row.RegionID] = row.Enabled
	}
	f.overrides = next
	f.loaded = true
	f.loadedAt = time.Now()
}

// FeatureState is the additive per-feature shape in GET /api/v1/version.
// Enabled is the global env default; Regions carries every explicit override;
// when the caller asks for ?region_id=, RegionID and RegionEnabled report the
// effective resolved value for that region without changing the global default.
type FeatureState struct {
	Enabled       bool            `json:"enabled"`
	Regions       map[string]bool `json:"regions"`
	RegionID      string          `json:"region_id,omitempty"`
	RegionEnabled *bool           `json:"region_enabled,omitempty"`
}

// VersionPayload builds the features object for GET /api/v1/version.
func VersionPayload(resolver Resolver, regionID string) map[string]FeatureState {
	out := make(map[string]FeatureState, len(All))
	for _, feature := range All {
		state := FeatureState{
			Enabled: false,
			Regions: map[string]bool{},
		}
		if resolver != nil {
			state.Enabled = resolver.DefaultEnabled(feature)
			if overrides := resolver.RegionOverrides(feature); overrides != nil {
				state.Regions = overrides
			}
		}
		if regionID != "" {
			state.RegionID = regionID
			enabled := false
			if resolver != nil {
				enabled = resolver.IsEnabled(feature, regionID)
			}
			state.RegionEnabled = &enabled
		}
		out[feature] = state
	}
	return out
}
