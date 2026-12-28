package database

import (
	"testing"

	"ride-hailing-api/internal/config"
)

// G4 of api_plans/[perf]_response_compression_and_pools.md: the aggregate
// connection arithmetic is documented and pinned. With the shipped defaults
// (main 25, ROUTING_DATASOURCE_MAX_CONNS 10) adding a city fits up to the
// documented 6-datasource ceiling and the 7th is rejected rather than silently
// exceeding Postgres's connection budget.
func TestPoolBudgetArithmeticPinnedToDefaults(t *testing.T) {
	t.Setenv("ROUTING_DATASOURCE_MAX_CONNS", "")
	cfg := config.Load()

	if MainPoolMaxOpenConns != 25 {
		t.Fatalf("MainPoolMaxOpenConns = %d, want 25 (D4 keeps the measured default unchanged)", MainPoolMaxOpenConns)
	}
	if MainPoolMaxIdleConns != 10 {
		t.Fatalf("MainPoolMaxIdleConns = %d, want 10", MainPoolMaxIdleConns)
	}
	if cfg.RoutingDatasourceMaxConns != 10 {
		t.Fatalf("default RoutingDatasourceMaxConns = %d, want 10", cfg.RoutingDatasourceMaxConns)
	}
	if PostgresDefaultMaxConnections != 100 || PoolBudgetReservedConns != 10 || PoolBudgetMaxOpenConns != 90 {
		t.Fatalf("budget constants changed: max=%d reserve=%d budget=%d",
			PostgresDefaultMaxConnections, PoolBudgetReservedConns, PoolBudgetMaxOpenConns)
	}

	const maxDatasources = 6 // 25 + 6*10 = 85 <= 90
	for n := 0; n <= maxDatasources; n++ {
		total := AggregatePoolConnections(n, cfg.RoutingDatasourceMaxConns)
		if want := MainPoolMaxOpenConns + n*cfg.RoutingDatasourceMaxConns; total != want {
			t.Fatalf("AggregatePoolConnections(%d) = %d, want %d", n, total, want)
		}
		if total > PoolBudgetMaxOpenConns {
			t.Fatalf("aggregate %d exceeds budget %d at n=%d", total, PoolBudgetMaxOpenConns, n)
		}
		if err := ValidatePoolBudget(n, cfg.RoutingDatasourceMaxConns); err != nil {
			t.Fatalf("ValidatePoolBudget(%d, %d) unexpected error: %v", n, cfg.RoutingDatasourceMaxConns, err)
		}
	}

	if got := AggregatePoolConnections(maxDatasources, cfg.RoutingDatasourceMaxConns); got != 85 {
		t.Fatalf("default 6-datasource aggregate = %d, want 85", got)
	}
	if got := AggregatePoolConnections(maxDatasources+1, cfg.RoutingDatasourceMaxConns); got != 95 {
		t.Fatalf("7-datasource aggregate = %d, want 95", got)
	}
	if err := ValidatePoolBudget(maxDatasources+1, cfg.RoutingDatasourceMaxConns); err == nil {
		t.Fatalf("ValidatePoolBudget(%d, %d) = nil, want over-budget error", maxDatasources+1, cfg.RoutingDatasourceMaxConns)
	}
}

func TestValidatePoolBudgetRejectsUnboundedDatasourcePool(t *testing.T) {
	if err := ValidatePoolBudget(0, 0); err != nil {
		t.Fatalf("zero datasources should not require a datasource cap: %v", err)
	}
	if err := ValidatePoolBudget(1, 0); err == nil {
		t.Fatalf("ValidatePoolBudget(1, 0) = nil, want unbounded-pool error")
	}
	if err := ValidatePoolBudget(1, -1); err == nil {
		t.Fatalf("ValidatePoolBudget(1, -1) = nil, want unbounded-pool error")
	}
	if err := ValidatePoolBudget(1, 1); err != nil {
		t.Fatalf("ValidatePoolBudget(1, 1) unexpected error: %v", err)
	}
}
