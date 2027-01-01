//go:build integration

package repository

import (
	"fmt"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/jmoiron/sqlx"
	_ "github.com/lib/pq"

	"ride-hailing-api/internal/config"
)

// The importer identity/integrity gate runs against a SCRATCH Postgres
// database (created and dropped by this test), never the shared dev database.
func TestImportRoadNetworkPreservesGidAndFailsClosedOnBrokenGeometry(t *testing.T) {
	// Prefer a real POSIX shell: on Windows "bash" on PATH is often the WSL
	// stub, which cannot run a Windows working-directory script directly.
	bashPath := ""
	for _, candidate := range []string{`C:\Program Files\Git\bin\bash.exe`, `C:\Program Files\Git\usr\bin\bash.exe`} {
		if runtime.GOOS == "windows" {
			if _, err := os.Stat(candidate); err == nil {
				bashPath = candidate
				break
			}
		}
	}
	if bashPath == "" {
		p, err := exec.LookPath("bash")
		if err != nil {
			t.Skipf("bash not available: %v", err)
		}
		bashPath = p
	}
	if _, err := exec.LookPath("psql"); err != nil {
		t.Skipf("psql not available: %v", err)
	}
	root, err := filepath.Abs(filepath.Join("..", ".."))
	if err != nil {
		t.Fatal(err)
	}
	script := filepath.Join(root, "scripts", "import-road-network.sh")
	if _, err := os.Stat(script); err != nil {
		t.Skipf("importer script missing: %v", err)
	}

	cfg := config.Load()
	host := cfg.DBHost
	if host == "" || host == "0.0.0.0" {
		host = "localhost"
	}
	adminURL := replaceDBName(cfg.DatabaseURL(), "postgres")
	admin, err := sqlx.Connect("postgres", adminURL)
	if err != nil {
		t.Skipf("no database available for scratch importer test: %v", err)
	}
	t.Cleanup(func() { _ = admin.Close() })

	dbName := fmt.Sprintf("ridehailing_geom_it_%d", time.Now().UnixNano())
	if _, err := admin.Exec("CREATE DATABASE " + dbName); err != nil {
		t.Skipf("cannot create scratch database (need CREATEDB): %v", err)
	}
	scratch, err := sqlx.Connect("postgres", replaceDBName(cfg.DatabaseURL(), dbName))
	if err != nil {
		t.Fatalf("connect scratch database: %v", err)
	}
	t.Cleanup(func() {
		_ = scratch.Close()
		if _, derr := admin.Exec("DROP DATABASE IF EXISTS " + dbName + " WITH (FORCE)"); derr != nil {
			t.Logf("drop scratch database %s: %v", dbName, derr)
		}
	})

	if _, err := scratch.Exec("CREATE EXTENSION IF NOT EXISTS postgis"); err != nil {
		t.Skipf("PostGIS is not installable in the scratch database: %v", err)
	}
	seedImporterScratchSchema(t, scratch)

	dummyInput := filepath.Join(t.TempDir(), "dummy.osm")
	if err := os.WriteFile(dummyInput, []byte("<osm/>"), 0o600); err != nil {
		t.Fatal(err)
	}
	runImport := func() (string, error) {
		cmd := exec.Command(bashPath, "scripts/import-road-network.sh",
			"--region", "cr-geomtest",
			"--skip-osm2pgrouting",
			"--bbox", "-84.50,9.00,-83.50,10.20",
			filepath.ToSlash(dummyInput),
		)
		cmd.Dir = root
		cmd.Env = append(os.Environ(),
			"DB_HOST="+host,
			"DB_PORT="+cfg.DBPort,
			"DB_NAME="+dbName,
			"DB_USER="+cfg.DBUser,
			"DB_PASSWORD="+cfg.DBPassword,
		)
		out, err := cmd.CombinedOutput()
		return string(out), err
	}

	out, err := runImport()
	if err != nil {
		t.Fatalf("importer failed on valid fixture: %v\n%s", err, out)
	}
	if !strings.Contains(out, "Geometry integrity gate passed for region 'cr-geomtest': 0 identity mismatches, 0 invalid geometries.") {
		t.Fatalf("importer output missing integrity-gate success line:\n%s", out)
	}
	var pgrCount, matchCount int
	if err := scratch.Get(&pgrCount, `SELECT count(*) FROM road_network_edges_pgr WHERE region_id = 'cr-geomtest'`); err != nil {
		t.Fatal(err)
	}
	if err := scratch.Get(&matchCount, `SELECT count(*) FROM road_network_edges_pgr e
		JOIN road_edges r ON r.region_id = e.region_id AND r.id = e.id
		 AND r.source = e.source AND r.target = e.target
		WHERE e.region_id = 'cr-geomtest'`); err != nil {
		t.Fatal(err)
	}
	if pgrCount != 1 || matchCount != pgrCount {
		t.Fatalf("pgr edges=%d matched geometry rows=%d, want 1/1", pgrCount, matchCount)
	}
	var storedID int64
	if err := scratch.Get(&storedID, `SELECT id FROM road_edges WHERE region_id = 'cr-geomtest'`); err != nil {
		t.Fatal(err)
	}
	if storedID != 42 {
		t.Fatalf("road_edges.id = %d, want ways.gid 42", storedID)
	}
	var nextID int64
	if err := scratch.Get(&nextID, `SELECT nextval(pg_get_serial_sequence('road_edges', 'id'))`); err != nil {
		t.Fatal(err)
	}
	if nextID <= 42 {
		t.Fatalf("road_edges id sequence nextval = %d, want > 42 (synced after explicit-id copy)", nextID)
	}

	// Deliberately break the geometry: the gate must exit non-zero with the
	// offending edge id and must leave the failure visible to the operator.
	if _, err := scratch.Exec(`UPDATE road_edges SET geom = NULL WHERE region_id = 'cr-geomtest' AND id = 42`); err != nil {
		t.Fatal(err)
	}
	seedImporterWaysTables(t, scratch) // the successful run dropped the raw ways tables
	out, err = runImport()
	if err == nil {
		t.Fatalf("importer succeeded on a broken geometry fixture; want non-zero exit:\n%s", out)
	}
	if !strings.Contains(out, "geometry integrity gate FAILED") || !strings.Contains(out, "sample ids: 42") {
		t.Fatalf("broken-geometry importer output = \n%s\nwant FAILED gate naming sample id 42", out)
	}

	// Restore valid geometry but break the canonical identity join: the stored
	// road_edges row for id 42 has different source/target than the pgr edge
	// (ON CONFLICT DO NOTHING keeps it), so (region_id,id,source,target) no
	// longer matches.
	if _, err := scratch.Exec(`UPDATE road_edges SET geom = ST_GeomFromText('LINESTRING(-84.08 9.93, -84.075 9.932, -84.07 9.93)', 4326), source = 2, target = 1 WHERE region_id = 'cr-geomtest' AND id = 42`); err != nil {
		t.Fatal(err)
	}
	seedImporterWaysTables(t, scratch)
	out, err = runImport()
	if err == nil {
		t.Fatalf("importer succeeded on an identity-mismatched fixture; want non-zero exit:\n%s", out)
	}
	if !strings.Contains(out, "geometry integrity gate FAILED") || !strings.Contains(out, "missing a matching road_edges") || !strings.Contains(out, "sample ids: 42") {
		t.Fatalf("identity-mismatch importer output = \n%s\nwant FAILED gate naming missing match for id 42", out)
	}
}

func replaceDBName(databaseURL, dbName string) string {
	u, err := url.Parse(databaseURL)
	if err != nil {
		return strings.Replace(databaseURL, "/ridehailing?", "/"+dbName+"?", 1)
	}
	u.Path = "/" + dbName
	return u.String()
}

func seedImporterScratchSchema(t *testing.T, db *sqlx.DB) {
	t.Helper()
	stmts := []string{
		`CREATE TABLE routing_regions (
			region_id TEXT PRIMARY KEY,
			level TEXT NOT NULL,
			name TEXT NOT NULL,
			parent_region TEXT,
			bbox_lon_min DOUBLE PRECISION NOT NULL,
			bbox_lat_min DOUBLE PRECISION NOT NULL,
			bbox_lon_max DOUBLE PRECISION NOT NULL,
			bbox_lat_max DOUBLE PRECISION NOT NULL,
			default_region BOOLEAN NOT NULL DEFAULT FALSE,
			datasource TEXT
		)`,
		`CREATE TABLE road_vertices (
			region_id TEXT NOT NULL,
			id BIGSERIAL NOT NULL,
			geom GEOMETRY(Point,4326),
			cnt INTEGER,
			elevation_m REAL,
			PRIMARY KEY (region_id, id)
		)`,
		`CREATE TABLE road_edges (
			region_id TEXT NOT NULL,
			id BIGSERIAL NOT NULL,
			source BIGINT,
			target BIGINT,
			geom GEOMETRY(LINESTRING,4326),
			length_m FLOAT,
			cost FLOAT,
			reverse_cost FLOAT,
			name TEXT,
			highway_type TEXT,
			max_speed_kmh INTEGER,
			x1 FLOAT, y1 FLOAT, x2 FLOAT, y2 FLOAT,
			PRIMARY KEY (region_id, id)
		)`,
		`CREATE TABLE road_network_vertices_pgr (
			region_id TEXT NOT NULL,
			id BIGINT NOT NULL,
			the_geom GEOMETRY(Point,4326),
			lat DOUBLE PRECISION,
			lng DOUBLE PRECISION,
			elevation_m DOUBLE PRECISION,
			elevation_source TEXT,
			PRIMARY KEY (region_id, id)
		)`,
		`CREATE TABLE road_network_edges_pgr (
			region_id TEXT NOT NULL,
			id BIGINT NOT NULL,
			source BIGINT,
			target BIGINT,
			cost DOUBLE PRECISION,
			PRIMARY KEY (region_id, id)
		)`,
	}
	for _, stmt := range stmts {
		if _, err := db.Exec(stmt); err != nil {
			t.Fatalf("scratch schema exec failed: %v\n%s", err, stmt)
		}
	}
	seedImporterWaysTables(t, db)
}

func seedImporterWaysTables(t *testing.T, db *sqlx.DB) {
	t.Helper()
	stmts := []string{
		`DROP TABLE IF EXISTS ways CASCADE;
		 DROP TABLE IF EXISTS ways_vertices_pgr CASCADE;
		 DROP TABLE IF EXISTS configuration CASCADE;`,
		`CREATE TABLE ways_vertices_pgr (id BIGINT PRIMARY KEY, the_geom GEOMETRY(Point,4326), cnt INTEGER)`,
		`CREATE TABLE ways (
			gid BIGINT PRIMARY KEY,
			source BIGINT,
			target BIGINT,
			the_geom GEOMETRY(LINESTRING,4326),
			length_m FLOAT,
			length FLOAT,
			cost FLOAT,
			reverse_cost FLOAT,
			name TEXT,
			tag_id INTEGER,
			maxspeed_forward FLOAT,
			x1 FLOAT, y1 FLOAT, x2 FLOAT, y2 FLOAT
		)`,
		`CREATE TABLE configuration (tag_id INTEGER, tag_value TEXT, maxspeed FLOAT)`,
		`INSERT INTO ways_vertices_pgr (id, the_geom, cnt) VALUES
			(1, ST_SetSRID(ST_MakePoint(-84.08, 9.93), 4326), 1),
			(2, ST_SetSRID(ST_MakePoint(-84.07, 9.93), 4326), 1)`,
		`INSERT INTO ways (gid, source, target, the_geom, length_m, length, cost, reverse_cost,
			name, tag_id, maxspeed_forward, x1, y1, x2, y2) VALUES
			(42, 1, 2,
			 ST_GeomFromText('LINESTRING(-84.08 9.93, -84.075 9.932, -84.07 9.93)', 4326),
			 1000, 1000, 1000, 1000, 'Test Way', 1, 40,
			 -84.08, 9.93, -84.07, 9.93)`,
		`INSERT INTO configuration (tag_id, tag_value, maxspeed) VALUES (1, 'residential', 40)`,
	}
	for _, stmt := range stmts {
		mustExec(t, db, stmt)
	}
}
