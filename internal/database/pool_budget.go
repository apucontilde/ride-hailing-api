package database

import (
	"fmt"
	"time"
)

// Connection-pool sizing (api_plans/[perf]_response_compression_and_pools.md
// D4).
//
// The main pool stays at 25 open / 10 idle with a 5-minute lifetime: the plan's
// decision is to measure before changing it, and 25 is generous but defensible
// on a 2–4 core SSD box (PostgreSQL wiki / HikariCP recommend ~cores*2+spindles,
// ~4–9 active connections). If it ever moves, it moves DOWN.
//
// The aggregate is the non-negotiable constraint. Every per-city routing
// datasource opens its own pool capped by ROUTING_DATASOURCE_MAX_CONNS (default
// 10), so the worst-case connection count is:
//
//	main_max_open + datasources * ROUTING_DATASOURCE_MAX_CONNS <= budget
//
// Against PostgreSQL's stock max_connections=100 we reserve 10 connections for
// admin/migrations/monitoring and pin the API budget at 90. With the defaults
// (main 25, per-datasource 10) that admits up to 6 city datasources:
//
//	25 + 6*10 = 85 <= 90
//	25 + 7*10 = 95 >  90  -> rejected by ValidatePoolBudget
//
// Adding a city therefore cannot silently exhaust Postgres connections. If an
// install needs more cities, lower ROUTING_DATASOURCE_MAX_CONNS or raise
// Postgres max_connections and revisit PostgresDefaultMaxConnections/
// PoolBudgetReservedConns together. A non-positive
// ROUTING_DATASOURCE_MAX_CONNS leaves database/sql unbounded, which
// ValidatePoolBudget rejects whenever datasources > 0.
const (
	// MainPoolMaxOpenConns is the main database pool's max open connections.
	MainPoolMaxOpenConns = 25
	// MainPoolMaxIdleConns is the main database pool's max idle connections.
	MainPoolMaxIdleConns = 10
	// MainPoolConnMaxLifetime is the main database pool's connection lifetime.
	MainPoolConnMaxLifetime = 5 * time.Minute

	// PostgresDefaultMaxConnections is PostgreSQL's shipped max_connections.
	PostgresDefaultMaxConnections = 100
	// PoolBudgetReservedConns is headroom for superuser/admin sessions,
	// migrations, monitoring and other clients sharing the instance.
	PoolBudgetReservedConns = 10
	// PoolBudgetMaxOpenConns is the API's aggregate connection budget
	// (PostgresDefaultMaxConnections - PoolBudgetReservedConns = 90).
	PoolBudgetMaxOpenConns = PostgresDefaultMaxConnections - PoolBudgetReservedConns
)

// AggregatePoolConnections returns the worst-case connection count for the main
// pool plus datasources per-city pools capped at datasourceMaxConns each.
// Non-positive inputs are normalized to zero. Note that a non-positive
// datasourceMaxConns is database/sql's "unbounded" setting; prefer
// ValidatePoolBudget for a checked budget.
func AggregatePoolConnections(datasources, datasourceMaxConns int) int {
	if datasources < 0 {
		datasources = 0
	}
	if datasourceMaxConns < 0 {
		datasourceMaxConns = 0
	}
	return MainPoolMaxOpenConns + datasources*datasourceMaxConns
}

// ValidatePoolBudget enforces
//
//	main_max_open + datasources * ROUTING_DATASOURCE_MAX_CONNS <= PoolBudgetMaxOpenConns
//
// and rejects an unbounded per-datasource pool (<= 0) whenever datasources > 0.
func ValidatePoolBudget(datasources, datasourceMaxConns int) error {
	if datasources <= 0 {
		return nil
	}
	if datasourceMaxConns <= 0 {
		return fmt.Errorf(
			"pool budget: %d routing datasource(s) with ROUTING_DATASOURCE_MAX_CONNS=%d is unbounded; set a positive cap",
			datasources, datasourceMaxConns,
		)
	}
	total := AggregatePoolConnections(datasources, datasourceMaxConns)
	if total > PoolBudgetMaxOpenConns {
		maxDatasources := (PoolBudgetMaxOpenConns - MainPoolMaxOpenConns) / datasourceMaxConns
		if maxDatasources < 0 {
			maxDatasources = 0
		}
		return fmt.Errorf(
			"pool budget: main %d + %d datasource(s) * %d = %d exceeds budget %d (max %d datasource(s) at %d conns; lower ROUTING_DATASOURCE_MAX_CONNS or raise Postgres max_connections)",
			MainPoolMaxOpenConns, datasources, datasourceMaxConns, total,
			PoolBudgetMaxOpenConns, maxDatasources, datasourceMaxConns,
		)
	}
	return nil
}
