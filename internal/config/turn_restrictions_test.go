package config

import "testing"

func TestTurnRestrictionsFeatureFlagConfigFromEnv(t *testing.T) {
	cases := []struct {
		name string
		env  string
		want bool
	}{
		{name: "unset_defaults_off", want: false},
		{name: "empty_is_off", env: "", want: false},
		{name: "explicit_true", env: "true", want: true},
		{name: "explicit_one", env: "1", want: true},
		{name: "explicit_false", env: "false", want: false},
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
