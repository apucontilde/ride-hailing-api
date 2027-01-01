// Package features resolves global feature flags from deployment environment
// defaults. Flags are global-only (on or off for every region together);
// per-region overrides are intentionally not supported for now and will be
// revisited later. Opt-in flags default off; FeatureArrivalGeofence,
// FeatureRoutingRightOfWay and FeatureTurnRestrictions ship ON (owner decision)
// and can be disabled explicitly.
package features

import "ride-hailing-api/internal/config"

const (
	// FeatureTips gates POST /api/v1/rides/:id/tip and the rider tip UI.
	FeatureTips = "tips"
	// FeaturePGRouting gates pgRouting engine selection globally; native A*
	// remains the default and permanent fallback.
	FeaturePGRouting = "pgrouting"
	// FeaturePromotions gates the rider promotions list/apply API and the
	// admin promotion catalog routes.
	FeaturePromotions = "promotions"
	// FeatureArrivalGeofence gates the server-owned proximity arrival geofence
	// on the geo hot path (automatic accepted -> driver_arrived and the additive
	// driver.location proximity fields). It ships default ON.
	FeatureArrivalGeofence = "arrival_geofence"
	// FeatureRoutingRightOfWay gates the native engine's right-of-way stage 01
	// (one-way directionality + road-class preference) and the flag-on loader
	// path. It is default ON (owner decision) and read at boot/graph
	// construction only.
	FeatureRoutingRightOfWay = "routing_right_of_way"
	// FeatureTurnRestrictions gates the native engine's OSM turn-restriction
	// enforcement (right-of-way stage 02): loading road_turn_restrictions and
	// the state-expanded A* that enforces no_*/only_* rules. Default ON (owner
	// decision).
	FeatureTurnRestrictions = "turn_restrictions"
)

// All lists the feature keys exposed on GET /api/v1/version.
var All = []string{FeatureTips, FeaturePGRouting, FeaturePromotions, FeatureArrivalGeofence, FeatureRoutingRightOfWay, FeatureTurnRestrictions}

// Resolver resolves whether a global feature flag is enabled. A nil resolver
// is safe and resolves every feature to disabled (fail-closed).
type Resolver interface {
	// IsEnabled reports the global effective value for feature.
	IsEnabled(feature string) bool
	// DefaultEnabled reports the deployment-wide env default for feature.
	DefaultEnabled(feature string) bool
}

// Flags is the shared Resolver implementation over deployment-wide env
// defaults. Flags are global-only; no per-region override table is consulted.
type Flags struct {
	defaults config.FeatureFlags
}

var _ Resolver = (*Flags)(nil)

// NewFlags builds the production resolver from deployment defaults.
func NewFlags(defaults config.FeatureFlags) *Flags {
	return &Flags{defaults: defaults}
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
	case FeaturePromotions:
		return f.defaults.PromotionsEnabled
	case FeatureArrivalGeofence:
		return f.defaults.ArrivalGeofenceEnabled
	case FeatureRoutingRightOfWay:
		return f.defaults.RoutingRightOfWayEnabled
	case FeatureTurnRestrictions:
		return f.defaults.TurnRestrictionsEnabled
	default:
		return false
	}
}

// IsEnabled reports the global effective value for feature.
func (f *Flags) IsEnabled(feature string) bool {
	if f == nil {
		return false
	}
	return f.DefaultEnabled(feature)
}

// FeatureState is the additive per-feature shape in GET /api/v1/version.
type FeatureState struct {
	Enabled bool `json:"enabled"`
}

// VersionPayload builds the features object for GET /api/v1/version.
func VersionPayload(resolver Resolver) map[string]FeatureState {
	out := make(map[string]FeatureState, len(All))
	for _, feature := range All {
		state := FeatureState{Enabled: false}
		if resolver != nil {
			state.Enabled = resolver.DefaultEnabled(feature)
		}
		out[feature] = state
	}
	return out
}
