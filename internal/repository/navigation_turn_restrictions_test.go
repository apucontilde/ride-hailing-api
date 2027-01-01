package repository

import (
	"database/sql/driver"
	"errors"
	"strings"
	"testing"

	"ride-hailing-api/internal/config"
	"ride-hailing-api/internal/features"
	"ride-hailing-api/internal/routing"
)

func TestValidateTurnRestrictionsFailClosed(t *testing.T) {
	nodes := []routing.Node{
		{ID: 1, Lat: 10.0, Lng: 9.999},
		{ID: 2, Lat: 10.0, Lng: 10.0},
		{ID: 3, Lat: 10.0, Lng: 10.001},
	}
	edges := []routing.Edge{
		{ID: 10, Source: 1, Target: 2, Cost: 200},
		{ID: 12, Source: 2, Target: 3, Cost: 200},
		{ID: 13, Source: 2, Target: 3, Cost: 0}, // non-routable
	}
	validRows := []roadTurnRestrictionRow{
		{ID: 1, FromEdgeID: 10, ViaNodeID: 2, ToEdgeID: 12, Kind: routing.TurnRestrictionNo, Manoeuvre: "no_left_turn"},
		{ID: 2, FromEdgeID: 10, ViaNodeID: 2, ToEdgeID: 12, Kind: routing.TurnRestrictionOnly, Manoeuvre: "only_straight_on"},
	}
	got, err := validateTurnRestrictions("cr-sj", validRows, nodes, edges)
	if err != nil {
		t.Fatalf("valid rows rejected: %v", err)
	}
	if len(got) != 2 || got[0].FromEdgeID != 10 || got[0].ViaNodeID != 2 || got[0].ToEdgeID != 12 ||
		got[0].Kind != routing.TurnRestrictionNo || got[1].Kind != routing.TurnRestrictionOnly {
		t.Fatalf("valid rows translated = %+v", got)
	}

	cases := []struct {
		name    string
		row     roadTurnRestrictionRow
		wantSub []string
	}{
		{
			name:    "unknown_kind",
			row:     roadTurnRestrictionRow{ID: 7, FromEdgeID: 10, ViaNodeID: 2, ToEdgeID: 12, Kind: "maybe"},
			wantSub: []string{"row 7", `region "cr-sj"`, "unknown kind", "scripts/import-road-network.sh --region cr-sj --force"},
		},
		{
			name:    "missing_via_node",
			row:     roadTurnRestrictionRow{ID: 8, FromEdgeID: 10, ViaNodeID: 99, ToEdgeID: 12, Kind: "no"},
			wantSub: []string{"row 8", `region "cr-sj"`, "via node 99", "scripts/import-road-network.sh --region cr-sj --force"},
		},
		{
			name:    "dangling_from_edge",
			row:     roadTurnRestrictionRow{ID: 9, FromEdgeID: 999, ViaNodeID: 2, ToEdgeID: 12, Kind: "no"},
			wantSub: []string{"row 9", "from edge 999", "scripts/import-road-network.sh --region cr-sj --force"},
		},
		{
			name:    "non_routable_to_edge",
			row:     roadTurnRestrictionRow{ID: 10, FromEdgeID: 10, ViaNodeID: 2, ToEdgeID: 13, Kind: "no"},
			wantSub: []string{"row 10", "to edge 13", "not routable"},
		},
		{
			name:    "via_not_endpoint_of_from",
			row:     roadTurnRestrictionRow{ID: 11, FromEdgeID: 12, ViaNodeID: 1, ToEdgeID: 12, Kind: "no"},
			wantSub: []string{"row 11", "via node 1", "from edge 12"},
		},
		{
			name:    "via_not_endpoint_of_to",
			row:     roadTurnRestrictionRow{ID: 12, FromEdgeID: 10, ViaNodeID: 3, ToEdgeID: 10, Kind: "no"},
			wantSub: []string{"row 12", "via node 3", "from edge 10"},
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			_, err := validateTurnRestrictions("cr-sj", []roadTurnRestrictionRow{tc.row}, nodes, edges)
			if err == nil {
				t.Fatalf("invalid row %+v accepted; must fail closed", tc.row)
			}
			for _, sub := range tc.wantSub {
				if !strings.Contains(err.Error(), sub) {
					t.Errorf("error = %q, want substring %q", err.Error(), sub)
				}
			}
		})
	}
}

type turnRestrictionDBFixture struct {
	restrictionRows [][]driver.Value
	restrictionErr  error
	restrictionSeen int
}

func (f *turnRestrictionDBFixture) handler(query string, _ []driver.NamedValue) ([]string, [][]driver.Value, error) {
	switch {
	case strings.Contains(query, "road_turn_restrictions"):
		f.restrictionSeen++
		if f.restrictionErr != nil {
			return nil, nil, f.restrictionErr
		}
		return []string{"id", "from_edge_id", "via_node_id", "to_edge_id", "kind", "manoeuvre"}, f.restrictionRows, nil
	case strings.Contains(query, "FROM road_network_vertices_pgr"):
		return []string{"id", "lat", "lng", "elevation_m"}, [][]driver.Value{
			{int64(1), 10.0, 9.999, nil},
			{int64(2), 10.0, 10.0, nil},
			{int64(3), 10.0, 10.001, nil},
			{int64(5), 10.001, 10.0, nil},
		}, nil
	case strings.Contains(query, "FROM road_network_edges_pgr"):
		return roadGeometryColumns, [][]driver.Value{
			roadGeometryRow(10, 1, 2, 200, int64(10),
				`{"type":"LineString","coordinates":[[9.999,10.0],[10.0,10.0]]}`,
				"LINESTRING", int64(4326), int64(2),
				10.0, 9.999, 10.0, 10.0),
			roadGeometryRow(12, 2, 3, 200, int64(12),
				`{"type":"LineString","coordinates":[[10.0,10.0],[10.001,10.0]]}`,
				"LINESTRING", int64(4326), int64(2),
				10.0, 10.0, 10.0, 10.001),
			roadGeometryRow(13, 2, 5, 200, int64(13),
				`{"type":"LineString","coordinates":[[10.0,10.0],[10.0,10.001]]}`,
				"LINESTRING", int64(4326), int64(2),
				10.0, 10.0, 10.001, 10.0),
		}, nil
	default:
		return nil, nil, errors.New("unexpected query: " + query)
	}
}

func TestRegionGraphFlagOffNeverQueriesTurnRestrictions(t *testing.T) {
	fixture := &turnRestrictionDBFixture{
		restrictionErr: errors.New(`relation "road_turn_restrictions" does not exist`),
	}
	db := newScriptedDB(fixture.handler).open(t)
	repo := newNativeRepo(db, nil, 0) // flag off default

	g, _, err := repo.regionGraph("cr-sj", "")
	if err != nil {
		t.Fatalf("flag-off regionGraph: %v", err)
	}
	if fixture.restrictionSeen != 0 {
		t.Fatalf("flag off queried road_turn_restrictions %d times, want 0", fixture.restrictionSeen)
	}
	p, err := g.RouteWithWeightsIDs(1, 3, routing.CostWeights{})
	if err != nil {
		t.Fatalf("route without restrictions: %v", err)
	}
	if p.Cost != 400 {
		t.Fatalf("flag-off route 1->3 cost = %v, want direct 400", p.Cost)
	}
}

func TestRegionGraphFlagOnMissingTableFailsClosed(t *testing.T) {
	fixture := &turnRestrictionDBFixture{
		restrictionErr: errors.New(`pq: relation "road_turn_restrictions" does not exist`),
	}
	db := newScriptedDB(fixture.handler).open(t)
	repo := newNativeRepo(db, nil, 0).configureTurnRestrictions(true)

	_, _, err := repo.regionGraph("cr-sj", "")
	if err == nil {
		t.Fatal("flag on with missing table must fail graph load")
	}
	for _, sub := range []string{"road_turn_restrictions", "cr-sj", "scripts/import-road-network.sh --region cr-sj --force"} {
		if !strings.Contains(err.Error(), sub) {
			t.Errorf("error = %q, want substring %q", err.Error(), sub)
		}
	}
	if fixture.restrictionSeen != 1 {
		t.Errorf("restriction query count = %d, want 1", fixture.restrictionSeen)
	}
	if len(repo.CachedRegionIDs()) != 0 {
		t.Errorf("failed load must not be cached, cached = %v", repo.CachedRegionIDs())
	}
}

func TestRegionGraphFlagOnLoadsAndEnforcesRestrictions(t *testing.T) {
	fixture := &turnRestrictionDBFixture{
		restrictionRows: [][]driver.Value{
			{int64(1), int64(10), int64(2), int64(12), "no", "no_left_turn"},
		},
	}
	db := newScriptedDB(fixture.handler).open(t)
	repo := newNativeRepo(db, nil, 0).configureTurnRestrictions(true)

	g, _, err := repo.regionGraph("cr-sj", "")
	if err != nil {
		t.Fatalf("flag-on regionGraph: %v", err)
	}
	p, err := g.RouteWithWeightsIDs(1, 3, routing.CostWeights{})
	if err != nil {
		t.Fatalf("restricted route 1->3: %v", err)
	}
	// Direct 1-2-3 via edges 10->12 is banned; legal detour is 1-2-5-2-3 (4 edges).
	if p.Cost != 800 || p.Meters != 800 || len(p.Nodes) != 5 {
		t.Fatalf("restricted route = cost %v meters %v nodes %v, want 800/800/5-node detour", p.Cost, p.Meters, p.Nodes)
	}
}

func TestRegionGraphFlagOnInvalidRowFailsClosedWithRowID(t *testing.T) {
	fixture := &turnRestrictionDBFixture{
		restrictionRows: [][]driver.Value{
			// via node 5 is not incident to from edge 10 (1->2).
			{int64(5), int64(10), int64(5), int64(12), "no", "no_left_turn"},
		},
	}
	db := newScriptedDB(fixture.handler).open(t)
	repo := newNativeRepo(db, nil, 0).configureTurnRestrictions(true)

	_, _, err := repo.regionGraph("cr-sj", "")
	if err == nil {
		t.Fatal("invalid restriction row must fail graph load")
	}
	for _, sub := range []string{"row 5", `region "cr-sj"`, "via node 5", "scripts/import-road-network.sh --region cr-sj --force"} {
		if !strings.Contains(err.Error(), sub) {
			t.Errorf("error = %q, want substring %q", err.Error(), sub)
		}
	}
}

func TestRoutingRepositoryFactoryWiresTurnRestrictionFlag(t *testing.T) {
	t.Setenv("FEATURE_ROUTING_TURN_RESTRICTIONS_ENABLED", "")
	defaultCfg := config.Load()
	defaultRepo := NewRoutingRepositoryWithFlags(nil, nil, defaultCfg, features.NewFlags(defaultCfg.Features)).(*CompositeNavigationRepo)
	nativeDefault, ok := defaultRepo.native.(*NativeNavigationRepo)
	if !ok {
		t.Fatalf("factory native backend type = %T, want *NativeNavigationRepo", defaultRepo.native)
	}
	if !nativeDefault.turnRestrictions {
		t.Fatal("factory did not enable turn restrictions by default; want on (owner decision)")
	}

	enabledCfg := &config.Config{Features: config.FeatureFlags{TurnRestrictionsEnabled: true}}
	enabled := NewRoutingRepositoryWithFlags(nil, nil, enabledCfg, features.NewFlags(enabledCfg.Features)).(*CompositeNavigationRepo)
	nativeEnabled, ok := enabled.native.(*NativeNavigationRepo)
	if !ok {
		t.Fatalf("factory native backend type = %T, want *NativeNavigationRepo", enabled.native)
	}
	if !nativeEnabled.turnRestrictions {
		t.Fatal("factory did not wire FEATURE_ROUTING_TURN_RESTRICTIONS_ENABLED=true to the native repo")
	}

	disabledCfg := &config.Config{}
	disabled := NewRoutingRepositoryWithFlags(nil, nil, disabledCfg, features.NewFlags(disabledCfg.Features)).(*CompositeNavigationRepo)
	nativeDisabled, ok := disabled.native.(*NativeNavigationRepo)
	if !ok {
		t.Fatalf("factory native backend type = %T, want *NativeNavigationRepo", disabled.native)
	}
	if nativeDisabled.turnRestrictions {
		t.Fatal("factory ignored disabled turn-restriction config; want off")
	}
}
