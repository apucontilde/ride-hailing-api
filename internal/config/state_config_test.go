package config

import (
	"testing"

	"ride-hailing-api/internal/state"
)

func TestStateConfigFromEnv(t *testing.T) {
	t.Setenv("STATE_BACKEND", "postgres")
	t.Setenv("INSTANCE_ID", "api-replica-2")
	t.Setenv("RATE_LIMIT_FAIL_OPEN", "true")

	cfg := Load().State
	if cfg.Backend != state.BackendPostgres {
		t.Errorf("Backend = %q, want postgres", cfg.Backend)
	}
	if cfg.InstanceID != "api-replica-2" {
		t.Errorf("InstanceID = %q, want api-replica-2", cfg.InstanceID)
	}
	if !cfg.RateLimitFailOpen {
		t.Error("RateLimitFailOpen = false, want true")
	}
}

func TestStateConfigDefaultsAreSingleInstanceSafe(t *testing.T) {
	t.Setenv("STATE_BACKEND", "")
	t.Setenv("INSTANCE_ID", "")
	t.Setenv("RATE_LIMIT_FAIL_OPEN", "")

	cfg := Load().State
	if cfg.Backend != state.BackendMemory {
		t.Errorf("default Backend = %q, want memory", cfg.Backend)
	}
	if cfg.InstanceID == "" {
		t.Error("default InstanceID is empty, want generated identity")
	}
	if cfg.RateLimitFailOpen {
		t.Error("default RateLimitFailOpen = true, want false (fail closed)")
	}
}

func TestStateConfigUnknownBackendFallsBackToMemory(t *testing.T) {
	t.Setenv("STATE_BACKEND", "redis")
	cfg := Load().State
	if cfg.Backend != state.BackendMemory {
		t.Errorf("Backend for unknown value = %q, want memory", cfg.Backend)
	}
}

func TestStateConfigSharedAliasNormalizesToPostgres(t *testing.T) {
	t.Setenv("STATE_BACKEND", "shared")
	cfg := Load().State
	if cfg.Backend != state.BackendPostgres {
		t.Errorf("Backend for shared alias = %q, want postgres", cfg.Backend)
	}
}
