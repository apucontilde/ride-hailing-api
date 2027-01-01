package config

import "testing"

func TestTurnRestrictionsFeatureFlagConfigFromEnv(t *testing.T) {
	cases := []struct {
		name string
		env  string
		want bool
	}{
		{name: "unset_defaults_on", want: true},
		{name: "empty_is_on", env: "", want: true},
		{name: "whitespace_is_on", env: "   ", want: true},
		{name: "explicit_true", env: "true", want: true},
		{name: "explicit_one", env: "1", want: true},
		{name: "explicit_on", env: "on", want: true},
		{name: "explicit_false", env: "false", want: false},
		{name: "explicit_zero", env: "0", want: false},
		{name: "explicit_off", env: "off", want: false},
		{name: "garbage_fails_closed", env: "enabled", want: false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Setenv("FEATURE_ROUTING_TURN_RESTRICTIONS_ENABLED", tc.env)
			if got := Load().Features.TurnRestrictionsEnabled; got != tc.want {
				t.Errorf("Features.TurnRestrictionsEnabled = %v, want %v", got, tc.want)
			}
		})
	}
}
