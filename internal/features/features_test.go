package features

import (
	"testing"

	"ride-hailing-api/internal/config"
)

func TestFlagsResolutionPrecedence(t *testing.T) {
	cases := []struct {
		name      string
		defaults  config.FeatureFlags
		overrides map[string]map[string]bool
		feature   string
		regionID  string
		want      bool
	}{
		{
			name:     "default_off_absent_region_uses_default",
			feature:  FeatureTips,
			regionID: "cr-sj",
			want:     false,
		},
		{
			name:     "default_on_absent_region_uses_default",
			defaults: config.FeatureFlags{TipsEnabled: true},
			feature:  FeatureTips,
			regionID: "cr-sj",
			want:     true,
		},
		{
			name:      "region_override_true_beats_default_off",
			defaults:  config.FeatureFlags{TipsEnabled: false},
			overrides: map[string]map[string]bool{FeatureTips: {"cr-sj": true}},
			feature:   FeatureTips,
			regionID:  "cr-sj",
			want:      true,
		},
		{
			name:      "region_override_false_beats_default_on",
			defaults:  config.FeatureFlags{TipsEnabled: true},
			overrides: map[string]map[string]bool{FeatureTips: {"cr-sj": false}},
			feature:   FeatureTips,
			regionID:  "cr-sj",
			want:      false,
		},
		{
			name:      "empty_region_uses_default",
			defaults:  config.FeatureFlags{PGRoutingEnabled: true},
			overrides: map[string]map[string]bool{FeaturePGRouting: {"cr-sj": false}},
			feature:   FeaturePGRouting,
			regionID:  "",
			want:      true,
		},
		{
			name:      "unknown_region_falls_back_to_default",
			defaults:  config.FeatureFlags{PGRoutingEnabled: true},
			overrides: map[string]map[string]bool{FeaturePGRouting: {"cr-sj": false}},
			feature:   FeaturePGRouting,
			regionID:  "unknown",
			want:      true,
		},
		{
			name:      "flags_are_independent",
			defaults:  config.FeatureFlags{TipsEnabled: true, PGRoutingEnabled: false},
			overrides: map[string]map[string]bool{FeaturePGRouting: {"cr-sj": true}},
			feature:   FeaturePGRouting,
			regionID:  "cr-sj",
			want:      true,
		},
		{
			name:     "unknown_feature_is_off",
			feature:  "unknown",
			regionID: "cr-sj",
			want:     false,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			flags := NewInMemoryFlags(tc.defaults, tc.overrides)
			if got := flags.IsEnabled(tc.feature, tc.regionID); got != tc.want {
				t.Errorf("IsEnabled(%q, %q) = %v, want %v", tc.feature, tc.regionID, got, tc.want)
			}
		})
	}
}

func TestNilResolverFailsClosed(t *testing.T) {
	var flags *Flags
	if flags.IsEnabled(FeatureTips, "cr-sj") {
		t.Fatal("nil Flags must resolve disabled")
	}
	if flags.DefaultEnabled(FeatureTips) {
		t.Fatal("nil Flags default must be false")
	}
	if got := flags.RegionOverrides(FeatureTips); got == nil || len(got) != 0 {
		t.Fatalf("nil Flags overrides = %#v, want empty non-nil map", got)
	}

	// A nil interface must also be safe.
	var resolver Resolver
	if resolver != nil {
		t.Fatal("sanity: nil interface should be nil")
	}
	payload := VersionPayload(resolver, "cr-sj")
	for _, feature := range All {
		state, ok := payload[feature]
		if !ok {
			t.Fatalf("missing feature %q in payload", feature)
		}
		if state.Enabled || state.RegionEnabled == nil || *state.RegionEnabled {
			t.Fatalf("nil resolver payload %q = %+v, want disabled + region_enabled=false", feature, state)
		}
		if state.Regions == nil {
			t.Fatalf("nil resolver payload %q regions is nil, want {}", feature)
		}
	}
}

func TestFlagsDBLessDefaultsAndOverridesAreIsolated(t *testing.T) {
	flags := NewFlags(nil, config.FeatureFlags{TipsEnabled: true})
	if !flags.IsEnabled(FeatureTips, "cr-sj") {
		t.Fatal("db-less NewFlags should use env default true")
	}
	flags.SetOverride(FeatureTips, "cr-sj", false)
	if flags.IsEnabled(FeatureTips, "cr-sj") {
		t.Fatal("in-memory override false should win")
	}
	// Mutating the returned map must not mutate the resolver.
	overrides := flags.RegionOverrides(FeatureTips)
	overrides["cr-sj"] = true
	if flags.IsEnabled(FeatureTips, "cr-sj") {
		t.Fatal("RegionOverrides must return a defensive copy")
	}
}

func TestVersionPayloadShapeAndRegionResolution(t *testing.T) {
	flags := NewInMemoryFlags(config.FeatureFlags{TipsEnabled: false}, map[string]map[string]bool{
		FeatureTips:      {"cr-sj": true},
		FeaturePGRouting: {"cr-sj": false},
	})

	// Without region_id: global defaults + overrides map, no region fields.
	payload := VersionPayload(flags, "")
	tips := payload[FeatureTips]
	if tips.Enabled {
		t.Errorf("tips.Enabled = true, want global default false")
	}
	if !tips.Regions["cr-sj"] {
		t.Errorf("tips.Regions[cr-sj] = false, want true")
	}
	if tips.RegionID != "" || tips.RegionEnabled != nil {
		t.Errorf("without region_id, region fields should be omitted: %+v", tips)
	}
	if payload[FeaturePGRouting].Enabled {
		t.Errorf("pgrouting.Enabled = true, want false")
	}

	// With region_id: resolved value is additive and does not change the global default.
	payload = VersionPayload(flags, "cr-sj")
	tips = payload[FeatureTips]
	if tips.Enabled {
		t.Errorf("tips.Enabled = true, want unchanged global default false")
	}
	if tips.RegionID != "cr-sj" || tips.RegionEnabled == nil || !*tips.RegionEnabled {
		t.Errorf("tips region resolution = %+v, want region_id=cr-sj region_enabled=true", tips)
	}
	if pg := payload[FeaturePGRouting]; pg.RegionEnabled == nil || *pg.RegionEnabled {
		t.Errorf("pgrouting region resolution = %+v, want false", pg)
	}
}
