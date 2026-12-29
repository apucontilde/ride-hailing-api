package features

import (
	"testing"

	"ride-hailing-api/internal/config"
)

func TestFlagsResolveGlobalDefaultsOnly(t *testing.T) {
	cases := []struct {
		name     string
		defaults config.FeatureFlags
		feature  string
		want     bool
	}{
		{name: "tips_default_off", feature: FeatureTips, want: false},
		{name: "tips_default_on", defaults: config.FeatureFlags{TipsEnabled: true}, feature: FeatureTips, want: true},
		{name: "pgrouting_default_off", feature: FeaturePGRouting, want: false},
		{name: "pgrouting_default_on", defaults: config.FeatureFlags{PGRoutingEnabled: true}, feature: FeaturePGRouting, want: true},
		{name: "promotions_default_off", feature: FeaturePromotions, want: false},
		{name: "promotions_default_on", defaults: config.FeatureFlags{PromotionsEnabled: true}, feature: FeaturePromotions, want: true},
		{name: "arrival_geofence_default_off", feature: FeatureArrivalGeofence, want: false},
		{name: "arrival_geofence_default_on", defaults: config.FeatureFlags{ArrivalGeofenceEnabled: true}, feature: FeatureArrivalGeofence, want: true},
		{name: "unknown_feature_is_off", feature: "unknown", want: false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			flags := NewFlags(tc.defaults)
			if got := flags.IsEnabled(tc.feature); got != tc.want {
				t.Errorf("IsEnabled(%q) = %v, want %v", tc.feature, got, tc.want)
			}
			if got := flags.DefaultEnabled(tc.feature); got != tc.want {
				t.Errorf("DefaultEnabled(%q) = %v, want %v", tc.feature, got, tc.want)
			}
		})
	}
}

func TestFlagsAreIndependent(t *testing.T) {
	flags := NewFlags(config.FeatureFlags{
		TipsEnabled:            true,
		PGRoutingEnabled:       false,
		PromotionsEnabled:      true,
		ArrivalGeofenceEnabled: false,
	})
	if !flags.IsEnabled(FeatureTips) || flags.IsEnabled(FeaturePGRouting) || !flags.IsEnabled(FeaturePromotions) || flags.IsEnabled(FeatureArrivalGeofence) {
		t.Fatalf("flags not independent: tips=%v pgrouting=%v promotions=%v arrival_geofence=%v",
			flags.IsEnabled(FeatureTips), flags.IsEnabled(FeaturePGRouting),
			flags.IsEnabled(FeaturePromotions), flags.IsEnabled(FeatureArrivalGeofence))
	}
}

func TestNilResolverFailsClosed(t *testing.T) {
	var flags *Flags
	if flags.IsEnabled(FeatureTips) {
		t.Fatal("nil Flags must resolve disabled")
	}
	if flags.DefaultEnabled(FeatureTips) {
		t.Fatal("nil Flags default must be false")
	}

	var resolver Resolver
	payload := VersionPayload(resolver)
	for _, feature := range All {
		state, ok := payload[feature]
		if !ok {
			t.Fatalf("missing feature %q in payload", feature)
		}
		if state.Enabled {
			t.Fatalf("nil resolver payload %q = %+v, want disabled", feature, state)
		}
	}
}

func TestVersionPayloadShapeUsesGlobalEnabledOnly(t *testing.T) {
	flags := NewFlags(config.FeatureFlags{
		TipsEnabled:            true,
		PGRoutingEnabled:       false,
		PromotionsEnabled:      true,
		ArrivalGeofenceEnabled: true,
	})
	payload := VersionPayload(flags)
	if len(payload) != len(All) {
		t.Fatalf("payload len = %d, want %d", len(payload), len(All))
	}
	if !payload[FeatureTips].Enabled {
		t.Error("tips.Enabled = false, want true")
	}
	if payload[FeaturePGRouting].Enabled {
		t.Error("pgrouting.Enabled = true, want false")
	}
	if !payload[FeaturePromotions].Enabled {
		t.Error("promotions.Enabled = false, want true")
	}
	if !payload[FeatureArrivalGeofence].Enabled {
		t.Error("arrival_geofence.Enabled = false, want true")
	}

	disabled := VersionPayload(NewFlags(config.FeatureFlags{}))
	if disabled[FeatureArrivalGeofence].Enabled {
		t.Error("arrival_geofence.Enabled = true for disabled default, want false")
	}
}
