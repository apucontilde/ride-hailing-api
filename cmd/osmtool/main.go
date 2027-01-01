// Command osmtool extracts OSM via-node turn restrictions and resolves them
// against the osm2pgrouting raw `ways` / `ways_vertices_pgr` tables populated by
// scripts/import-road-network.sh (api_plans/STATUS.md [routing], turn restrictions).
//
// It is run by the importer while the raw ways tables still exist: it reads the
// filtered OSM XML extract (the only source of relations), normalizes
// type=restriction relations, resolves from-way/via-node/to-way to pgr edge and
// vertex ids, replaces this region's road_turn_restrictions rows, and prints an
// integrity report (read/resolved/skipped by reason). Way-via relations,
// restriction:conditional, car-exempt except values and unknown manoeuvres are
// skipped and reported, never mis-applied.
package main

import (
	"flag"
	"fmt"
	"log"
	"os"

	"github.com/jmoiron/sqlx"
	_ "github.com/lib/pq" // postgres driver
)

type osmFlags struct {
	input       *string
	region      *string
	databaseURL *string
}

func registerFlags(fs *flag.FlagSet) osmFlags {
	var f osmFlags
	f.input = fs.String("input", "", "OSM XML extract containing the type=restriction relations (required)")
	f.region = fs.String("region", "", "routing region id to store restrictions for (required)")
	f.databaseURL = fs.String("database-url", envDatabaseURL(), "Postgres connection URL")
	return f
}

func run(args []string, out *os.File) error {
	fs := flag.NewFlagSet("osmtool", flag.ContinueOnError)
	fs.SetOutput(os.Stderr)
	f := registerFlags(fs)
	if err := fs.Parse(args); err != nil {
		return err
	}
	if *f.input == "" {
		return fmt.Errorf("--input is required: pass the OSM XML extract (relations are not imported by osm2pgrouting)")
	}
	if *f.region == "" {
		return fmt.Errorf("--region is required")
	}

	file, err := os.Open(*f.input)
	if err != nil {
		return fmt.Errorf("open OSM input %q: %w", *f.input, err)
	}
	defer func() {
		if cerr := file.Close(); cerr != nil {
			log.Printf("close OSM input: %v", cerr)
		}
	}()

	parsed, err := parseRestrictions(file)
	if err != nil {
		return err
	}

	db, err := sqlx.Open("postgres", *f.databaseURL)
	if err != nil {
		return fmt.Errorf("open database: %w", err)
	}
	defer func() {
		if cerr := db.Close(); cerr != nil {
			log.Printf("close database: %v", cerr)
		}
	}()

	data, err := loadResolverData(db, parsed.Restrictions)
	if err != nil {
		return err
	}
	resolved := resolveRestrictions(parsed.Restrictions, data)
	inserted, err := replaceRegionRestrictions(db, *f.region, resolved.Resolved)
	if err != nil {
		return err
	}

	skipped := mergeCounts(parsed.Skipped, resolved.Skipped)
	printReport(out, *f.region, parsed.Read, inserted, skipped)
	return nil
}

func main() {
	log.SetFlags(log.LstdFlags)
	if err := run(os.Args[1:], os.Stdout); err != nil {
		log.Fatal(err)
	}
}

// envDatabaseURL builds a connection URL from the same env vars the Makefile,
// API and importer use, so the importer can pass the region's datasource
// connection through the standard DB_* environment.
func envDatabaseURL() string {
	return fmt.Sprintf("postgres://%s:%s@%s:%s/%s?sslmode=%s",
		getenv("DB_USER", "ridehail"), getenv("DB_PASSWORD", "ridehail_pass"),
		getenv("DB_HOST", "localhost"), getenv("DB_PORT", "5432"),
		getenv("DB_NAME", "ridehailing"), getenv("DB_SSLMODE", "disable"))
}

func getenv(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}
