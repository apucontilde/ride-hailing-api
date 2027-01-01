package repository

import (
	"math"
	"testing"

	"ride-hailing-api/internal/config"
	"ride-hailing-api/internal/features"
	"ride-hailing-api/internal/routing"
)

// The engine factory must pass the boot-time global right-of-way flag into the
// native repo (graph construction reads it once; toggling needs a restart).
// Owner decision: the flag defaults ON; explicit false or malformed values
// disable it (malformed fails closed off).
func TestRightOfWayFlagWiringAtFactoryBoundary(t *testing.T) {
	for _, k := range []string{
		"FEATURE_ROUTING_RIGHT_OF_WAY_ENABLED", "FEATURE_PGROUTING_ENABLED",
		"ROUTING_ELEVATION",
	} {
		t.Setenv(k, "")
	}

	onCfg := config.Load()
	onRepo, ok := NewRoutingRepository(nil, onCfg).(*CompositeNavigationRepo)
	if !ok {
		t.Fatal("factory did not return composite router")
	}
	onNative, ok := onRepo.native.(*NativeNavigationRepo)
	if !ok {
		t.Fatal("composite did not wrap native repo")
	}
	if !onNative.rightOfWay {
		t.Error("rightOfWay = false with default-on flag, want true")
	}

	for _, tc := range []struct {
		name string
		env  string
		want bool
	}{
		{name: "explicit_false", env: "false", want: false},
		{name: "malformed_fails_closed", env: "enabled", want: false},
		{name: "explicit_true", env: "true", want: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Setenv("FEATURE_ROUTING_RIGHT_OF_WAY_ENABLED", tc.env)
			cfg := config.Load()
			repo, repoOK := NewRoutingRepository(nil, cfg).(*CompositeNavigationRepo)
			if !repoOK {
				t.Fatal("factory did not return composite router")
			}
			native, nativeOK := repo.native.(*NativeNavigationRepo)
			if !nativeOK {
				t.Fatal("composite did not wrap native repo")
			}
			if native.rightOfWay != tc.want {
				t.Errorf("rightOfWay = %v with FEATURE_ROUTING_RIGHT_OF_WAY_ENABLED=%q, want %v", native.rightOfWay, tc.env, tc.want)
			}
		})
	}

	// The flag resolver path (used by router.Setup) must drive the same switch.
	flagRepo, ok := NewRoutingRepositoryWithFlags(nil, nil, onCfg,
		features.NewFlags(config.FeatureFlags{RoutingRightOfWayEnabled: true})).(*CompositeNavigationRepo)
	if !ok {
		t.Fatal("factory did not return composite router")
	}
	if native, ok := flagRepo.native.(*NativeNavigationRepo); !ok || !native.rightOfWay {
		t.Errorf("flag-resolver wiring did not enable right-of-way: %+v", flagRepo.native)
	}
}

func TestToRoutingEdgesMapsRightOfWayOnlyWhenEnabled(t *testing.T) {
	rows := []roadEdge{
		geometryRow(7, 1, 2, 123.5, 1, 2),
		geometryRow(8, 2, 3, 88, -1, 5),
	}

	off, err := toRoutingEdges(rows, "cr-sj", false)
	if err != nil {
		t.Fatalf("toRoutingEdges off: %v", err)
	}
	if len(off) != 2 {
		t.Fatalf("flag-off edges = %d, want 2", len(off))
	}
	for _, e := range off {
		if e.Oneway != 0 || e.Class != 0 {
			t.Errorf("flag-off edge %d mapped direction/class: %+v, want zero values", e.ID, e)
		}
	}
	if off[0].Cost != 123.5 || off[1].Cost != 88 {
		t.Errorf("flag-off costs = %v/%v, want metres 123.5/88", off[0].Cost, off[1].Cost)
	}
	if len(off[0].Geometry) != 2 {
		t.Errorf("flag-off edge geometry = %+v, want the validated stored geometry kept", off[0].Geometry)
	}

	on, err := toRoutingEdges(rows, "cr-sj", true)
	if err != nil {
		t.Fatalf("toRoutingEdges on: %v", err)
	}
	if on[0].Oneway != 1 || on[0].Class != 2 || on[1].Oneway != -1 || on[1].Class != 5 {
		t.Errorf("flag-on mapping = %+v/%+v, want oneway 1/class 2 and oneway -1/class 5", on[0], on[1])
	}
	if on[0].Cost != 123.5 || on[1].Cost != 88 {
		t.Errorf("flag-on costs changed: %v/%v, want pure metres", on[0].Cost, on[1].Cost)
	}
}

func geometryRow(id, source, target int64, cost float64, oneway, roadClass int16) roadEdge {
	geomID := id
	geomJSON := `{"type":"LineString","coordinates":[[-84.09,9.92],[-84.08,9.93]]}`
	geomType := "LINESTRING"
	srid := int64(4326)
	npoints := int64(2)
	srcLat, srcLng := 9.92, -84.09
	tgtLat, tgtLng := 9.93, -84.08
	return roadEdge{
		ID: id, Source: source, Target: target, Cost: cost,
		GeometryID: &geomID, GeomJSON: &geomJSON, GeomType: &geomType,
		GeomSRID: &srid, GeomNPoints: &npoints,
		SrcLat: &srcLat, SrcLng: &srcLng, TgtLat: &tgtLat, TgtLng: &tgtLng,
		Oneway: oneway, RoadClass: roadClass,
	}
}

// A class-only right-of-way profile must not flip the elevation-aware response
// flags, and AggCost must stay true metres (never the weighted search cost).
func TestClassOnlyProfileKeepsMetersAndElevationAwareFalse(t *testing.T) {
	g := routing.NewGraph(
		[]routing.Node{{ID: 1, Lat: 0, Lng: 0}, {ID: 2, Lat: 0, Lng: 0.01}},
		[]routing.Edge{{ID: 1, Source: 1, Target: 2, Cost: 100, Class: routing.RoadClassResidential}},
	)
	classOnly := routing.CostWeights{}.WithClassFactors(routing.DefaultRoadClassFactors)
	if err := classOnly.Validate(); err != nil {
		t.Fatalf("class profile invalid: %v", err)
	}
	p, err := g.RouteWithWeightsIDs(1, 2, classOnly)
	if err != nil {
		t.Fatalf("route: %v", err)
	}
	if p.Cost != 140 {
		t.Errorf("weighted cost = %v, want 100 * 1.4 = 140", p.Cost)
	}
	if p.Meters != 100 {
		t.Errorf("meters = %v, want true 100", p.Meters)
	}
	rows, err := shapeRouteResults(g, p, classOnly)
	if err != nil {
		t.Fatalf("shapeRouteResults: %v", err)
	}
	last := rows[len(rows)-1]
	if last.AggCost != 100 {
		t.Errorf("AggCost = %v, want true metres 100 (never weighted cost)", last.AggCost)
	}
	if math.Abs(last.DurationS-100.0/11.0) > 1e-12 {
		t.Errorf("DurationS = %v, want flat 100/11", last.DurationS)
	}
	if last.ElevationAware || last.AscentM != 0 || last.DescentM != 0 {
		t.Errorf("class-only totals = aware %v ascent %v descent %v, want false/0/0",
			last.ElevationAware, last.AscentM, last.DescentM)
	}

	// With elevation live too, composition multiplies the search cost and keeps
	// meters/duration semantics; ElevationAware is true.
	withElev := classOnly.WithClassFactors(routing.DefaultRoadClassFactors)
	withElev.AscentW = 12
	withElev.DescentW = 0.3
	withElev.MaxGrade = 0.15
	withElev.DeadbandM = 0
	p2, err := g.RouteWithWeightsIDs(1, 2, withElev)
	if err != nil {
		t.Fatalf("elevation+class route: %v", err)
	}
	if p2.Meters != 100 {
		t.Errorf("meters = %v, want 100", p2.Meters)
	}
	if math.Abs(p2.Cost-140) > 1e-9 {
		t.Errorf("flat-terrain elevation+class cost = %v, want 140", p2.Cost)
	}
	rows2, err := shapeRouteResults(g, p2, withElev)
	if err != nil {
		t.Fatalf("shapeRouteResults elevation: %v", err)
	}
	if !rows2[len(rows2)-1].ElevationAware {
		t.Error("ElevationAware = false with elevation weights present, want true")
	}
}
