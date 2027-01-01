package repository

import (
	"database/sql/driver"
	"errors"
	"fmt"
	"strings"
	"testing"

	"ride-hailing-api/internal/routing"
)

var roadGeometryColumns = []string{
	"id", "source", "target", "cost",
	"geometry_id", "geom_geojson", "geom_type", "geom_srid", "geom_npoints",
	"src_lat", "src_lng", "tgt_lat", "tgt_lng",
}

// roadGeometryRow builds one driver row for the graph loader query. nil
// geometryID means the road_edges join found no row; nil geoJSON means the
// geometry column was NULL.
func roadGeometryRow(id, source, target int64, cost float64, geometryID any, geoJSON any, geomType any, srid any, npoints any, srcLat, srcLng, tgtLat, tgtLng any) []driver.Value {
	return []driver.Value{
		id, source, target, cost,
		geometryID, geoJSON, geomType, srid, npoints,
		srcLat, srcLng, tgtLat, tgtLng,
	}
}

func loadGeometryFixture(t *testing.T, rows ...[]driver.Value) []routing.Edge {
	t.Helper()
	db := newScriptedDB(func(string, []driver.NamedValue) ([]string, [][]driver.Value, error) {
		return roadGeometryColumns, rows, nil
	})
	edges, err := loadRegionEdges(db.open(t), "cr-sj", false)
	if err != nil {
		t.Fatalf("loadRegionEdges: %v", err)
	}
	return edges
}

func TestLoadRegionEdgesParsesAndNormalizesStoredGeometry(t *testing.T) {
	const (
		geojsonFwd = `{"type":"LineString","coordinates":[[-84.08,9.93],[-84.075,9.935],[-84.07,9.93]]}`
		geojsonRev = `{"type":"LineString","coordinates":[[-84.07,9.93],[-84.075,9.935],[-84.08,9.93]]}`
	)
	for name, coords := range map[string]string{"forward": geojsonFwd, "reverse": geojsonRev} {
		t.Run(name, func(t *testing.T) {
			edges := loadGeometryFixture(t, roadGeometryRow(
				10, 1, 2, 1000,
				int64(10), coords, "LINESTRING", int64(4326), int64(3),
				9.93, -84.08, 9.93, -84.07,
			))
			if len(edges) != 1 {
				t.Fatalf("edges = %+v, want 1", edges)
			}
			e := edges[0]
			if e.ID != 10 || e.Source != 1 || e.Target != 2 || e.Cost != 1000 {
				t.Fatalf("edge identity/cost = %+v, want id 10 1->2 cost 1000", e)
			}
			if len(e.Geometry) != 3 {
				t.Fatalf("geometry = %+v, want 3 stored points", e.Geometry)
			}
			// Both orientations normalize to source->target.
			want := []routing.Point{
				{Lat: 9.93, Lng: -84.08},
				{Lat: 9.935, Lng: -84.075},
				{Lat: 9.93, Lng: -84.07},
			}
			for i := range want {
				if e.Geometry[i] != want[i] {
					t.Errorf("geometry[%d] = %+v, want %+v", i, e.Geometry[i], want[i])
				}
			}
		})
	}
}

func TestLoadRegionEdgesDropsConsecutiveDuplicatePoints(t *testing.T) {
	edges := loadGeometryFixture(t, roadGeometryRow(
		10, 1, 2, 1000,
		int64(10),
		`{"type":"LineString","coordinates":[[-84.08,9.93],[-84.08,9.93],[-84.07,9.93]]}`,
		"LINESTRING", int64(4326), int64(3),
		9.93, -84.08, 9.93, -84.07,
	))
	if len(edges) != 1 || len(edges[0].Geometry) != 2 {
		t.Fatalf("geometry = %+v, want 2 distinct points after duplicate drop", edges)
	}
}

func TestLoadRegionEdgesFailsClosedOnInvalidGeometry(t *testing.T) {
	const validJSON = `{"type":"LineString","coordinates":[[-84.08,9.93],[-84.07,9.93]]}`
	cases := []struct {
		name string
		row  []driver.Value
		want string
	}{
		{
			name: "missing_road_edges_row",
			row: roadGeometryRow(10, 1, 2, 1000,
				nil, nil, nil, nil, nil,
				9.93, -84.08, 9.93, -84.07),
			want: "no matching road_edges row",
		},
		{
			name: "null_geometry",
			row: roadGeometryRow(10, 1, 2, 1000,
				int64(10), nil, nil, nil, nil,
				9.93, -84.08, 9.93, -84.07),
			want: "NULL or empty",
		},
		{
			name: "empty_geometry",
			row: roadGeometryRow(10, 1, 2, 1000,
				int64(10), "   ", "LINESTRING", int64(4326), int64(2),
				9.93, -84.08, 9.93, -84.07),
			want: "NULL or empty",
		},
		{
			name: "non_linestring",
			row: roadGeometryRow(10, 1, 2, 1000,
				int64(10), `{"type":"Polygon","coordinates":[[[0,0],[0,1],[1,1],[0,0]]]}`,
				"POLYGON", int64(4326), int64(4),
				9.93, -84.08, 9.93, -84.07),
			want: "want LineString",
		},
		{
			name: "wrong_srid",
			row: roadGeometryRow(10, 1, 2, 1000,
				int64(10), validJSON, "LINESTRING", int64(3857), int64(2),
				9.93, -84.08, 9.93, -84.07),
			want: "want 4326",
		},
		{
			name: "too_few_points",
			row: roadGeometryRow(10, 1, 2, 1000,
				int64(10), `{"type":"LineString","coordinates":[[-84.08,9.93]]}`,
				"LINESTRING", int64(4326), int64(1),
				9.93, -84.08, 9.93, -84.07),
			want: "fewer than 2 points",
		},
		{
			name: "zero_length_all_identical",
			row: roadGeometryRow(10, 1, 2, 1000,
				int64(10), `{"type":"LineString","coordinates":[[-84.08,9.93],[-84.08,9.93],[-84.08,9.93]]}`,
				"LINESTRING", int64(4326), int64(3),
				9.93, -84.08, 9.93, -84.07),
			want: "zero-length geometry",
		},
		{
			name: "out_of_range_coordinate",
			row: roadGeometryRow(10, 1, 2, 1000,
				int64(10), `{"type":"LineString","coordinates":[[-84.08,95],[-84.07,9.93]]}`,
				"LINESTRING", int64(4326), int64(2),
				9.93, -84.08, 9.93, -84.07),
			want: "out of range",
		},
		{
			name: "malformed_geojson",
			row: roadGeometryRow(10, 1, 2, 1000,
				int64(10), `{"type":"LineString","coordinates":`,
				"LINESTRING", int64(4326), int64(2),
				9.93, -84.08, 9.93, -84.07),
			want: "invalid GeoJSON",
		},
		{
			name: "endpoints_mismatch",
			row: roadGeometryRow(10, 1, 2, 1000,
				int64(10), `{"type":"LineString","coordinates":[[-84.08,9.93],[-84.06,9.93]]}`,
				"LINESTRING", int64(4326), int64(2),
				9.93, -84.08, 9.93, -84.07),
			want: "do not match source",
		},
		{
			name: "non_positive_cost",
			row: roadGeometryRow(10, 1, 2, 0,
				int64(10), validJSON, "LINESTRING", int64(4326), int64(2),
				9.93, -84.08, 9.93, -84.07),
			want: "positive finite meter length",
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			db := newScriptedDB(func(string, []driver.NamedValue) ([]string, [][]driver.Value, error) {
				return roadGeometryColumns, [][]driver.Value{tc.row}, nil
			})
			_, err := loadRegionEdges(db.open(t), "cr-sj", false)
			if err == nil {
				t.Fatalf("loadRegionEdges accepted invalid geometry (%s)", tc.name)
			}
			if !errors.Is(err, errRoadGeometryInvalid) {
				t.Errorf("err = %v, want wrapped errRoadGeometryInvalid", err)
			}
			msg := err.Error()
			if !strings.Contains(msg, tc.want) {
				t.Errorf("err = %q, want it to mention %q", msg, tc.want)
			}
			if !strings.Contains(msg, "road edge id 10") {
				t.Errorf("err = %q, want offending edge id 10", msg)
			}
			if !strings.Contains(msg, "scripts/import-road-network.sh --region cr-sj --force") {
				t.Errorf("err = %q, want actionable re-import hint", msg)
			}
		})
	}
}

func TestGraphLoadWithInvalidGeometryFailsClosedWithoutChordFallback(t *testing.T) {
	db := newScriptedDB(func(query string, _ []driver.NamedValue) ([]string, [][]driver.Value, error) {
		if strings.Contains(query, "road_network_edges_pgr") {
			return roadGeometryColumns, [][]driver.Value{
				roadGeometryRow(10, 1, 2, 1000,
					nil, nil, nil, nil, nil,
					9.93, -84.08, 9.93, -84.07),
			}, nil
		}
		return []string{"id", "lat", "lng", "elevation_m"}, [][]driver.Value{
			{int64(1), 9.93, -84.08, nil},
			{int64(2), 9.93, -84.07, nil},
		}, nil
	})
	repo := NewNavigationRepo(db.open(t), 50000)
	graph, _, err := repo.regionGraph("cr-sj", "")
	if err == nil {
		t.Fatalf("regionGraph built a graph from missing geometry (graph=%v)", graph)
	}
	if graph != nil {
		t.Errorf("regionGraph returned graph %v alongside error", graph)
	}
	if !errors.Is(err, errRoadGeometryInvalid) {
		t.Errorf("err = %v, want errRoadGeometryInvalid", err)
	}
	if errors.Is(err, ErrDatasourceUnavailable) || errors.Is(err, ErrPinUncovered) {
		t.Errorf("geometry integrity fault must not read as a data-gap estimate: %v", err)
	}
	if ids := repo.CachedRegionIDs(); len(ids) != 0 {
		t.Errorf("failed graph load was cached: %v", ids)
	}
	// Snap/route through the same repo surface the internal fault, not an
	// estimate/not-covered answer.
	if _, ok, serr := repo.SnapEdgeWithError(9.93, -84.075, "", "cr-sj"); serr == nil || ok {
		t.Errorf("SnapEdgeWithError = ok %v err %v, want internal error", ok, serr)
	}
}

func TestRoadGeometryInvalidSentinelIsInternalNotDataGap(t *testing.T) {
	if errors.Is(errRoadGeometryInvalid, ErrDatasourceUnavailable) || errors.Is(errRoadGeometryInvalid, ErrPinUncovered) {
		t.Fatal("errRoadGeometryInvalid must remain an internal error sentinel")
	}
	if got := datasourceErr("remote", errRoadGeometryInvalid); !errors.Is(got, ErrDatasourceUnavailable) {
		t.Fatal("fixture sanity: datasourceErr wraps a raw remote error as unavailable")
	}
	// The loader explicitly bypasses datasourceErr for geometry faults; a
	// wrapped fault still matches the sentinel through the loader error.
	wrapped := fmt.Errorf("%w: detail", errRoadGeometryInvalid)
	if !errors.Is(wrapped, errRoadGeometryInvalid) {
		t.Fatal("wrapped geometry fault must stay identifiable")
	}
}
