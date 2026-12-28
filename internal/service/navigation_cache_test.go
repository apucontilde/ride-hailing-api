package service

import (
	"testing"

	"ride-hailing-api/internal/model"
)

// The derived proximity order is memoized per pin for the current registry
// snapshot (api_plans/[cache]_immutable_read_caches.md D2), and invalidated as
// soon as the registry content changes.
func TestOrderedRegionsByProximityCachesPerPinAndInvalidatesOnRegistryChange(t *testing.T) {
	regions := registry()
	var svc NavigationService // zero value must be ready to use

	first := svc.orderedRegionsByProximity(regions, sjPin[0], sjPin[1])
	second := svc.orderedRegionsByProximity(regions, sjPin[0], sjPin[1])
	if len(first) == 0 || len(second) == 0 {
		t.Fatal("ordered regions must not be empty")
	}
	if &first[0] != &second[0] {
		t.Fatal("same pin + same registry did not reuse the cached proximity order")
	}
	if first[0].RegionID != "cr-sj" {
		t.Fatalf("nearest region = %q, want cr-sj", first[0].RegionID)
	}

	// A different registry snapshot (operator added a region near the pin)
	// must not reuse the stale ordering.
	updated := append([]model.RegionRef(nil), regions...)
	updated = append(updated, model.RegionRef{
		RegionID: "cr-new",
		Level:    "city",
		BBox:     [4]float64{-84.09, 9.929, -84.07, 9.931},
	})
	third := svc.orderedRegionsByProximity(updated, sjPin[0], sjPin[1])
	if &third[0] == &second[0] {
		t.Fatal("registry change reused the stale cached proximity order")
	}
	if third[0].RegionID != "cr-new" {
		t.Fatalf("nearest after registry change = %q, want cr-new", third[0].RegionID)
	}

	// A different pin gets its own ordering.
	pin := [2]float64{10.02, -84.97}
	lcOrdered := svc.orderedRegionsByProximity(updated, pin[0], pin[1])
	if lcOrdered[0].RegionID != "cr-lc" {
		t.Fatalf("nearest for LC pin = %q, want cr-lc", lcOrdered[0].RegionID)
	}
}

// Caching ordering must not cache snapping: coverage is still checked via Snap
// on every resolve.
func TestResolveRegionUsesCachedOrderButStillSnapsEachCall(t *testing.T) {
	repo := newRegionRepo(registry(), cover(sjPin, "cr-sj"))
	svc := NewNavigationService(repo)
	for i := 0; i < 2; i++ {
		ref, _, ok := svc.ResolveRegion(sjPin[0], sjPin[1])
		if !ok || ref.RegionID != "cr-sj" {
			t.Fatalf("resolve %d = %+v ok=%v, want cr-sj", i, ref, ok)
		}
	}
	if len(repo.snapCalls) != 2 {
		t.Fatalf("snap calls = %d, want 2 (snap is live, never cached)", len(repo.snapCalls))
	}
}

func TestProximityOrderCacheIsBounded(t *testing.T) {
	regions := registry()
	var svc NavigationService
	for i := 0; i < maxProximityOrderEntries+50; i++ {
		lat := 9.0 + float64(i)*0.001
		lng := -84.0 - float64(i)*0.001
		_ = svc.orderedRegionsByProximity(regions, lat, lng)
	}
	if len(svc.proximityEntries) > maxProximityOrderEntries {
		t.Fatalf("proximity cache entries = %d, want <= %d", len(svc.proximityEntries), maxProximityOrderEntries)
	}
}
