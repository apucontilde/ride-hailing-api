package features

import (
	"testing"

	"ride-hailing-api/internal/config"
)

func TestTurnRestrictionsFeatureFlagResolvesDefaultOff(t *testing.T) {
	off := NewFlags(config.FeatureFlags{})
	if off.IsEnabled(FeatureTurnRestrictions) || off.DefaultEnabled(FeatureTurnRestrictions) {
		t.Fatal("turn_restrictions must default off")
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
