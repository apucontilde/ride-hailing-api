package repository

import (
	"testing"

	"ride-hailing-api/internal/config"
	"ride-hailing-api/internal/features"
	"ride-hailing-api/internal/model"
)

type fakeRegionBackend struct {
	name           string
	routeCalls     []string
	snapCalls      int
	shortestCalls  int
	registeredCall int
}

func (f *fakeRegionBackend) GetShortestPath(_, _, _, _ float64) ([]RouteResult, error) {
	f.shortestCalls++
	return []RouteResult{{NodeID: 1, NodeSeq: 0, Lat: 1, Lng: 2, AggCost: float64(len(f.name))}}, nil
}

func (f *fakeRegionBackend) RegisteredRegions() ([]model.RegionRef, error) {
	f.registeredCall++
	return []model.RegionRef{{RegionID: f.name}}, nil
}

func (f *fakeRegionBackend) Snap(_, _ float64, _, _ string) (model.SnapResult, bool) {
	f.snapCalls++
	return model.SnapResult{VertexID: 7, DistanceM: 1}, true
}

func (f *fakeRegionBackend) RouteInRegion(regionID, datasource string, _, _, _, _ float64) ([]RouteResult, error) {
	f.routeCalls = append(f.routeCalls, regionID+"|"+datasource)
	return []RouteResult{{NodeID: int(f.name[0]), NodeSeq: 0, Lat: 1, Lng: 2, AggCost: 42}}, nil
}

func newCompositeTestRepo(flags features.Resolver, probe func(string) bool) (*CompositeNavigationRepo, *fakeRegionBackend, *fakeRegionBackend) {
	native := &fakeRegionBackend{name: "native"}
	pgrouting := &fakeRegionBackend{name: "pgrouting"}
	return &CompositeNavigationRepo{
		native:         native,
		pgrouting:      pgrouting,
		flags:          flags,
		extensionProbe: probe,
	}, native, pgrouting
}

func TestCompositeRoutingSelectsPerRegionAndFallsBackToNative(t *testing.T) {
	flags := features.NewInMemoryFlags(config.FeatureFlags{PGRoutingEnabled: false}, map[string]map[string]bool{
		features.FeaturePGRouting: {
			"cr-sj":  true,  // global off, region override on
			"cr-lc":  false, // explicit off
			"cr-pm":  true,  // enabled but extension missing
			"cr-lib": true,  // enabled, separate datasource with extension
		},
	})
	repo, native, pgrouting := newCompositeTestRepo(flags, func(datasource string) bool {
		return datasource == "" || datasource == "remote-good"
	})

	cases := []struct {
		name        string
		regionID    string
		datasource  string
		wantPGRoute bool
	}{
		{name: "global_default_off_uses_native", regionID: "unknown", datasource: "", wantPGRoute: false},
		{name: "region_override_true_uses_pgrouting", regionID: "cr-sj", datasource: "", wantPGRoute: true},
		{name: "region_override_false_uses_native", regionID: "cr-lc", datasource: "", wantPGRoute: false},
		{name: "extension_missing_falls_back_native", regionID: "cr-pm", datasource: "remote-bad", wantPGRoute: false},
		{name: "other_region_with_extension_still_pgrouting", regionID: "cr-lib", datasource: "remote-good", wantPGRoute: true},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			beforeN, beforeP := len(native.routeCalls), len(pgrouting.routeCalls)
			if _, err := repo.RouteInRegion(tc.regionID, tc.datasource, 1, 2, 3, 4); err != nil {
				t.Fatalf("RouteInRegion: %v", err)
			}
			gotP := len(pgrouting.routeCalls) > beforeP && pgrouting.routeCalls[len(pgrouting.routeCalls)-1] == tc.regionID+"|"+tc.datasource
			gotN := len(native.routeCalls) > beforeN && native.routeCalls[len(native.routeCalls)-1] == tc.regionID+"|"+tc.datasource
			if tc.wantPGRoute {
				if !gotP || gotN {
					t.Fatalf("want pgRouting only, got native=%v pgrouting=%v", gotN, gotP)
				}
			} else {
				if gotP || !gotN {
					t.Fatalf("want native only, got native=%v pgrouting=%v", gotN, gotP)
				}
			}
		})
	}
}

func TestCompositeRoutingFlagOffNeverUsesPGRoutingEvenWhenExtensionPresent(t *testing.T) {
	flags := features.NewInMemoryFlags(config.FeatureFlags{PGRoutingEnabled: false}, nil)
	repo, _, pgrouting := newCompositeTestRepo(flags, func(string) bool { return true })
	if _, err := repo.RouteInRegion("cr-sj", "", 1, 2, 3, 4); err != nil {
		t.Fatal(err)
	}
	if len(pgrouting.routeCalls) != 0 {
		t.Fatalf("pgrouting called with flag off: %v", pgrouting.routeCalls)
	}
}

func TestCompositeRoutingGetShortestPathAndRegistryStayNative(t *testing.T) {
	flags := features.NewInMemoryFlags(config.FeatureFlags{PGRoutingEnabled: true}, nil)
	repo, native, pgrouting := newCompositeTestRepo(flags, func(string) bool { return true })

	if _, err := repo.GetShortestPath(1, 2, 3, 4); err != nil {
		t.Fatal(err)
	}
	if native.shortestCalls != 1 || pgrouting.shortestCalls != 0 {
		t.Fatalf("GetShortestPath calls native=%d pgrouting=%d, want 1/0", native.shortestCalls, pgrouting.shortestCalls)
	}

	if _, err := repo.RegisteredRegions(); err != nil {
		t.Fatal(err)
	}
	if native.registeredCall != 1 || pgrouting.registeredCall != 0 {
		t.Fatalf("RegisteredRegions calls native=%d pgrouting=%d, want 1/0", native.registeredCall, pgrouting.registeredCall)
	}

	if _, ok := repo.Snap(1, 2, "", "cr-sj"); !ok {
		t.Fatal("Snap returned not covered")
	}
	if native.snapCalls != 1 || pgrouting.snapCalls != 0 {
		t.Fatalf("Snap calls native=%d pgrouting=%d, want 1/0", native.snapCalls, pgrouting.snapCalls)
	}
}

func TestCompositeRoutingExtensionAvailabilityIsCachedPerDatasource(t *testing.T) {
	flags := features.NewInMemoryFlags(config.FeatureFlags{PGRoutingEnabled: true}, nil)
	probeCalls := 0
	repo, _, _ := newCompositeTestRepo(flags, func(datasource string) bool {
		probeCalls++
		return datasource == "remote"
	})

	for i := 0; i < 3; i++ {
		if _, err := repo.RouteInRegion("cr-sj", "remote", 1, 2, 3, 4); err != nil {
			t.Fatal(err)
		}
	}
	if probeCalls != 1 {
		t.Fatalf("extension probe calls = %d, want 1 cached per datasource", probeCalls)
	}
	// Another datasource is probed independently.
	if _, err := repo.RouteInRegion("cr-sj", "remote-2", 1, 2, 3, 4); err != nil {
		t.Fatal(err)
	}
	if probeCalls != 2 {
		t.Fatalf("extension probe calls after second datasource = %d, want 2", probeCalls)
	}
}
