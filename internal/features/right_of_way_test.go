package features

import (
	"testing"

	"ride-hailing-api/internal/config"
)

func TestRoutingRightOfWayFlagResolvedAndExposed(t *testing.T) {
	off := NewFlags(config.FeatureFlags{})
	if off.IsEnabled(FeatureRoutingRightOfWay) || off.DefaultEnabled(FeatureRoutingRightOfWay) {
		t.Fatal("routing_right_of_way must default off")
	}
	on := NewFlags(config.FeatureFlags{RoutingRightOfWayEnabled: true})
	if !on.IsEnabled(FeatureRoutingRightOfWay) || !on.DefaultEnabled(FeatureRoutingRightOfWay) {
		t.Fatal("routing_right_of_way must follow the config global default")
	}
	payload := VersionPayload(on)
	state, ok := payload[FeatureRoutingRightOfWay]
	if !ok {
		t.Fatalf("version payload missing %q", FeatureRoutingRightOfWay)
	}
	if !state.Enabled {
		t.Errorf("version payload %q = %+v, want enabled", FeatureRoutingRightOfWay, state)
	}
	if _, ok := VersionPayload(off)[FeatureRoutingRightOfWay]; !ok {
		t.Fatalf("version payload missing disabled %q", FeatureRoutingRightOfWay)
	}
	if payload[FeatureArrivalGeofence].Enabled {
		t.Error("right-of-way enabled must not accidentally enable arrival_geofence")
	}
}
