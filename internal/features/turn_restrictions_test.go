package features

import (
	"testing"

	"ride-hailing-api/internal/config"
)

func TestTurnRestrictionsFeatureFlagResolvesFromConfig(t *testing.T) {
	disabled := NewFlags(config.FeatureFlags{})
	if disabled.IsEnabled(FeatureTurnRestrictions) || disabled.DefaultEnabled(FeatureTurnRestrictions) {
		t.Fatal("zero FeatureFlags must resolve turn_restrictions disabled")
	}
	on := NewFlags(config.FeatureFlags{TurnRestrictionsEnabled: true})
	if !on.IsEnabled(FeatureTurnRestrictions) || !on.DefaultEnabled(FeatureTurnRestrictions) {
		t.Fatal("turn_restrictions must resolve from TurnRestrictionsEnabled")
	}
	payload := VersionPayload(on)
	state, ok := payload[FeatureTurnRestrictions]
	if !ok {
		t.Fatalf("version payload missing %q: %v", FeatureTurnRestrictions, payload)
	}
	if !state.Enabled {
		t.Fatal("version payload turn_restrictions.enabled must be true when configured on")
	}
}
