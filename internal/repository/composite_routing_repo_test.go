package repository

import (
	"testing"

	"ride-hailing-api/internal/config"
	"ride-hailing-api/internal/features"
	"ride-hailing-api/internal/model"
	"ride-hailing-api/internal/routing"
)

type fakeRegionBackend struct {
	name           string
	routeCalls     []string
	edgeRouteCalls []string
	snapCalls      int
	edgeSnapCalls  int
	registeredCall int
}

func (f *fakeRegionBackend) RegisteredRegions() ([]model.RegionRef, error) {
	f.registeredCall++
	return []model.RegionRef{{RegionID: f.name}}, nil
}

func (f *fakeRegionBackend) Snap(_, _ float64, _, _ string) (model.SnapResult, bool) {
	f.snapCalls++
	return model.SnapResult{VertexID: 7, DistanceM: 1}, true
}

func (f *fakeRegionBackend) SnapWithError(lat, lng float64, datasource, regionID string) (model.SnapResult, bool, error) {
	snap, ok := f.Snap(lat, lng, datasource, regionID)
	return snap, ok, nil
}

func (f *fakeRegionBackend) RouteInRegion(regionID, datasource string, _, _, _, _ float64) ([]RouteResult, error) {
	f.routeCalls = append(f.routeCalls, regionID+"|"+datasource)
	return []RouteResult{{NodeID: int(f.name[0]), NodeSeq: 0, Lat: 1, Lng: 2, AggCost: 42}}, nil
}

func (f *fakeRegionBackend) RouteInRegionVertices(regionID, datasource string, _, _ int64) ([]RouteResult, error) {
	f.routeCalls = append(f.routeCalls, regionID+"|"+datasource)
	return []RouteResult{{NodeID: int(f.name[0]), NodeSeq: 0, Lat: 1, Lng: 2, AggCost: 42}}, nil
}

func (f *fakeRegionBackend) SnapEdgeWithError(_, _ float64, _, _ string) (model.SnapResult, bool, error) {
	f.edgeSnapCalls++
	return model.SnapResult{VertexID: 7, DistanceM: 1, Edge: routing.EdgeSnapResult{Valid: true, EdgeID: 7}}, true, nil
}

func (f *fakeRegionBackend) RouteInRegionEdges(regionID, datasource string, _, _ routing.EdgeSnapResult) ([]RouteResult, error) {
	f.edgeRouteCalls = append(f.edgeRouteCalls, regionID+"|"+datasource)
	f.routeCalls = append(f.routeCalls, regionID+"|"+datasource)
	return []RouteResult{{NodeSeq: 0, Lat: 1, Lng: 2, AggCost: 42}}, nil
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

func TestCompositeRoutingSelectsGloballyAndFallsBackToNative(t *testing.T) {
	flags := features.NewFlags(config.FeatureFlags{PGRoutingEnabled: true})
	repo, native, pgrouting := newCompositeTestRepo(flags, func(datasource string) bool {
		return datasource == "" || datasource == "remote-good"
	})

	cases := []struct {
		name        string
		regionID    string
		datasource  string
		wantPGRoute bool
	}{
		{name: "global_on_uses_pgrouting", regionID: "cr-sj", datasource: "", wantPGRoute: true},
		{name: "other_region_also_uses_pgrouting", regionID: "cr-lc", datasource: "", wantPGRoute: true},
		{name: "extension_missing_falls_back_native", regionID: "cr-pm", datasource: "remote-bad", wantPGRoute: false},
		{name: "separate_datasource_with_extension_uses_pgrouting", regionID: "cr-lib", datasource: "remote-good", wantPGRoute: true},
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
	flags := features.NewFlags(config.FeatureFlags{PGRoutingEnabled: false})
	repo, _, pgrouting := newCompositeTestRepo(flags, func(string) bool { return true })
	if _, err := repo.RouteInRegion("cr-sj", "", 1, 2, 3, 4); err != nil {
		t.Fatal(err)
	}
	if len(pgrouting.routeCalls) != 0 {
		t.Fatalf("pgrouting called with flag off: %v", pgrouting.routeCalls)
	}
}

func TestCompositeRoutingRegistryAndSnapStayNative(t *testing.T) {
	flags := features.NewFlags(config.FeatureFlags{PGRoutingEnabled: true})
	repo, native, pgrouting := newCompositeTestRepo(flags, func(string) bool { return true })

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

func TestCompositeEdgeSnapRoutesAlwaysUseNativeFallback(t *testing.T) {
	flags := features.NewFlags(config.FeatureFlags{PGRoutingEnabled: true})
	probeCalls := 0
	repo, native, pgrouting := newCompositeTestRepo(flags, func(string) bool {
		probeCalls++
		return true
	})
	from := routing.EdgeSnapResult{Valid: true, EdgeID: 1}
	to := routing.EdgeSnapResult{Valid: true, EdgeID: 2}
	for i := 0; i < 2; i++ {
		if _, err := repo.RouteInRegionEdges("cr-sj", "remote", from, to); err != nil {
			t.Fatalf("RouteInRegionEdges: %v", err)
		}
	}
	if len(native.edgeRouteCalls) != 2 {
		t.Fatalf("native edge route calls = %d, want 2 (pgRouting selected still falls back to native A*)", len(native.edgeRouteCalls))
	}
	if len(pgrouting.edgeRouteCalls) != 0 {
		t.Fatalf("pgRouting edge route calls = %v, want none (partial-edge geometry is native-only)", pgrouting.edgeRouteCalls)
	}
	if probeCalls != 1 {
		t.Fatalf("extension probe calls = %d, want 1 cached per datasource", probeCalls)
	}
	if len(repo.edgeSnapWarned) != 1 {
		t.Fatalf("edge-snap fallback warnings = %d, want one warning key for region|datasource", len(repo.edgeSnapWarned))
	}
	// Edge snapping stays on the native authority too.
	if _, _, err := repo.SnapEdgeWithError(1, 2, "remote", "cr-sj"); err != nil {
		t.Fatalf("SnapEdgeWithError: %v", err)
	}
	if native.edgeSnapCalls != 1 || pgrouting.edgeSnapCalls != 0 {
		t.Fatalf("edge snap calls native=%d pgrouting=%d, want 1/0", native.edgeSnapCalls, pgrouting.edgeSnapCalls)
	}
}

func TestCompositeEdgeSnapFlagOffNeverUsesPGRoutingOrProbes(t *testing.T) {
	flags := features.NewFlags(config.FeatureFlags{PGRoutingEnabled: false})
	probeCalls := 0
	repo, native, pgrouting := newCompositeTestRepo(flags, func(string) bool {
		probeCalls++
		return true
	})
	if _, err := repo.RouteInRegionEdges("cr-sj", "", routing.EdgeSnapResult{}, routing.EdgeSnapResult{}); err != nil {
		t.Fatal(err)
	}
	if len(native.edgeRouteCalls) != 1 || len(pgrouting.edgeRouteCalls) != 0 {
		t.Fatalf("calls native=%d pgrouting=%d, want native only", len(native.edgeRouteCalls), len(pgrouting.edgeRouteCalls))
	}
	if probeCalls != 0 || len(repo.edgeSnapWarned) != 0 {
		t.Fatalf("flag off must not probe or warn: probes=%d warnings=%d", probeCalls, len(repo.edgeSnapWarned))
	}
}

func TestCompositeEdgeSnapWithoutNativeFailsClosed(t *testing.T) {
	repo := &CompositeNavigationRepo{}
	if _, err := repo.RouteInRegionEdges("cr-sj", "", routing.EdgeSnapResult{}, routing.EdgeSnapResult{}); err == nil {
		t.Fatal("edge-snap routing without a native authority must fail closed, not fall back")
	}
}

func TestCompositeRoutingExtensionAvailabilityIsCachedPerDatasource(t *testing.T) {
	flags := features.NewFlags(config.FeatureFlags{PGRoutingEnabled: true})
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
