.PHONY: all build run test test-integration benchmark bench-integration lint clean docker-up docker-down migrate-up migrate-down seed seed-fares import-osm import-elevation download-osm download-osm-san-jose export-places openapi expo-verify expo-test expo-android

# Recipes are POSIX sh (export/rm/./scripts/*.sh). On Windows, GNU make defaults
# to cmd.exe unless a POSIX shell is found; Git puts only ...\Git\cmd on the
# system PATH, so pin Git Bash's sh.exe and run make FROM Git Bash.
ifeq ($(OS),Windows_NT)
SHELL := sh.exe
endif

APP_NAME=ride-hailing-api
BUILD_DIR=./build

# Database connection (override via env or .env)
DB_HOST     ?= localhost
DB_PORT     ?= 5432
DB_USER     ?= ridehail
DB_PASSWORD ?= ridehail_pass
DB_NAME     ?= ridehailing
DB_SSLMODE  ?= disable
DATABASE_URL ?= postgres://$(DB_USER):$(DB_PASSWORD)@$(DB_HOST):$(DB_PORT)/$(DB_NAME)?sslmode=$(DB_SSLMODE)

all: build

build:
	go build -o $(BUILD_DIR)/$(APP_NAME) ./cmd/server

run:
	DEBUG_LOGGING=true go run ./cmd/server

test:
	go test -v -count=1 ./...

test-integration:
	go test -v -count=1 -tags=integration ./...

# Routing engine benchmarks (native A* + spatial snap index); the baseline for
# the pgRouting comparison gate in api_plans/STATUS.md [routing].
benchmark:
	go test -count=1 -bench=. -benchmem ./internal/routing/

# DB-backed routing benchmarks (opt-in pgRouting engine; api_plans/STATUS.md [routing]). Requires the DB.
bench-integration:
	go test -count=1 -tags=integration -bench=. -benchmem ./internal/...

lint:
	golangci-lint run ./...

clean:
	rm -rf $(BUILD_DIR)

# Test users/rides/promos from scripts/seed.sql (password: SecurePass1).
# Options MUST precede the connection URL: Windows psql stops option parsing
# at the first positional argument, so `psql "$(DATABASE_URL)" -f ...` silently
# ignored -f and exited 0 without seeding anything. ON_ERROR_STOP=1 makes a
# migration/schema mismatch fail the target instead of half-applying it.
seed:
	psql -v ON_ERROR_STOP=1 -f scripts/seed.sql "$(DATABASE_URL)"

# Region pricing bootstrap (api_plans/STATUS.md [fare]). Required
# per region before it can price rides: a region with no fare card answers 5xx
# by design (fail closed). The timezone is explicit and never guessed; override
# with make seed-fares SEED_FARES_REGION=cr-lc SEED_FARES_TIMEZONE=America/Costa_Rica.
SEED_FARES_REGION ?= cr-sj
SEED_FARES_TIMEZONE ?= America/Costa_Rica
FARE_CURRENCY ?= USD

seed-fares:
	go run ./cmd/faretool --region "$(SEED_FARES_REGION)" --timezone "$(SEED_FARES_TIMEZONE)" --currency "$(FARE_CURRENCY)"

# Region-scoped import (api_plans/STATUS.md [routing]): --region is the only importable unit and
# defaults to cr-sj, so these two targets keep their old behavior. Region/datasource
# flags are intentionally NOT forwarded — the script is the arg-bearing entrypoint.
import-osm:
	./scripts/import-road-network.sh

# Same import, forced re-run of osm2pgrouting for THAT region only.
import-osm-force:
	./scripts/import-road-network.sh --force

# Elevation backfill (api_plans/STATUS.md [routing] DEM ingest):
# samples the SRTM "skadi" DEM onto road_network_vertices_pgr and asserts
# post-backfill coverage. Run AFTER make import-osm; restart the API after
# (the native graph is cached in-process — the runbook order is
# import -> elevation -> restart).
import-elevation:
	./scripts/import-elevation.sh

# To import a different OSM extract (e.g. whole country):
#	make import-osm-force OSM_INPUT=data/costa-rica-latest.osm.pbf
# or call ./scripts/import-road-network.sh --force <path/to/input.osm.pbf> directly.
#
# To import a SECOND region, download a clip for it and call the script directly
# (the script registers the region, then imports it region-scoped — no global
# TRUNCATE, so co-resident regions survive):
#	./scripts/download-osm.sh --region cr-lc --bbox -84.10,9.95,-83.95,10.05
#	./scripts/import-road-network.sh --region cr-lc \
#	    --bbox -84.10,9.95,-83.95,10.05 \
#	    --name "Ciudad Colón" --parent cr --default data/cr-lc.osm.pbf
# Re-import just that region: same command with --force.
# Rows for a region can also live in another Postgres (api_plans/STATUS.md [routing]) — pass
# --datasource <id> of a row that already exists in routing_datasources.

download-osm:
	./scripts/download-osm.sh

# Same download, but also clips the extract to the San José bbox.
download-osm-san-jose:
	./scripts/download-osm.sh --san-jose

# Clip a region other than San José (writes data/<region>.osm.pbf):
#	./scripts/download-osm.sh --region cr-lc --bbox -84.10,9.95,-83.95,10.05

export-places:
	./scripts/export-places.sh
# To export from a different OSM extract:
#	make export-places OSM_INPUT=data/costa-rica-latest.osm.pbf
# or call ./scripts/export-places.sh <path/to/input.osm.pbf> directly.

openapi:
	./scripts/update-openapi.sh

# Expo/TypeScript UI gates (npm workspaces at the repo root). Android runs on
# the Windows emulator host only — see AGENTS.md fact 1.
expo-verify:
	npm run verify

expo-test:
	npm run test:unit

expo-android:
	npm run test:android
