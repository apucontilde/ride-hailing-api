package config

import "testing"

// FEATURE_ROUTING_RIGHT_OF_WAY_ENABLED (right-of-way stage 01): owner decision
// is default ON (unset/empty = on); malformed/garbage values fail closed off.
func TestRoutingRightOfWayFeatureFlagConfigFromEnv(t *testing.T) {
	cases := []struct {
		name string
		env  map[string]string
		want bool
	}{
		{name: "unset_defaults_on", want: true},
		{name: "empty_is_on", env: map[string]string{"FEATURE_ROUTING_RIGHT_OF_WAY_ENABLED": ""}, want: true},
		{name: "whitespace_is_on", env: map[string]string{"FEATURE_ROUTING_RIGHT_OF_WAY_ENABLED": "   "}, want: true},
		{name: "explicit_false", env: map[string]string{"FEATURE_ROUTING_RIGHT_OF_WAY_ENABLED": "false"}, want: false},
		{name: "explicit_zero", env: map[string]string{"FEATURE_ROUTING_RIGHT_OF_WAY_ENABLED": "0"}, want: false},
		{name: "explicit_off", env: map[string]string{"FEATURE_ROUTING_RIGHT_OF_WAY_ENABLED": "off"}, want: false},
		{name: "explicit_true", env: map[string]string{"FEATURE_ROUTING_RIGHT_OF_WAY_ENABLED": "true"}, want: true},
		{name: "explicit_one", env: map[string]string{"FEATURE_ROUTING_RIGHT_OF_WAY_ENABLED": "1"}, want: true},
		{name: "explicit_t_uppercase", env: map[string]string{"FEATURE_ROUTING_RIGHT_OF_WAY_ENABLED": " TRUE "}, want: true},
		{name: "explicit_on", env: map[string]string{"FEATURE_ROUTING_RIGHT_OF_WAY_ENABLED": "on"}, want: true},
		{name: "garbage_fails_closed", env: map[string]string{"FEATURE_ROUTING_RIGHT_OF_WAY_ENABLED": "enabled"}, want: false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Setenv("FEATURE_ROUTING_RIGHT_OF_WAY_ENABLED", "")
			for k, v := range tc.env {
				t.Setenv(k, v)
			}
			if got := Load().Features.RoutingRightOfWayEnabled; got != tc.want {
				t.Errorf("Features.RoutingRightOfWayEnabled = %v, want %v", got, tc.want)
			}
		})
	}
}

// The flag is independent of the other global feature flags.
func TestRoutingRightOfWayFlagIndependentFromOthers(t *testing.T) {
	for _, k := range []string{
		"FEATURE_TIPS_ENABLED", "FEATURE_PGROUTING_ENABLED", "FEATURE_PROMOTIONS_ENABLED",
		"FEATURE_ARRIVAL_GEOFENCE_ENABLED", "FEATURE_ROUTING_RIGHT_OF_WAY_ENABLED",
	} {
		t.Setenv(k, "")
	}
	t.Setenv("FEATURE_ROUTING_RIGHT_OF_WAY_ENABLED", "true")
	got := Load().Features
	if !got.RoutingRightOfWayEnabled || got.TipsEnabled || got.PGRoutingEnabled || got.PromotionsEnabled {
		t.Errorf("features = %+v, want only right-of-way enabled", got)
	}
}
