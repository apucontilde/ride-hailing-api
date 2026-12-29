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

func TestStateConfigExplicitMemoryAccepted(t *testing.T) {
	for _, raw := range []string{"memory", " MEMORY "} {
		t.Setenv("STATE_BACKEND", raw)
		cfg := Load()
		if cfg.State.Backend != state.BackendMemory {
			t.Errorf("Backend for %q = %q, want memory", raw, cfg.State.Backend)
		}
		if cfg.State.BackendError != nil {
			t.Errorf("BackendError for %q = %v, want nil", raw, cfg.State.BackendError)
		}
		if err := cfg.Validate(); err != nil {
			t.Errorf("Validate for %q = %v, want nil", raw, err)
		}
	}
}

func TestStateConfigRejectsInvalidBackends(t *testing.T) {
	// Unknown values and the retired aliases must fail validation, never fall
	// back to memory or silently enable postgres.
	for _, raw := range []string{"redis", "shared", "single", "single-instance"} {
		t.Run(raw, func(t *testing.T) {
			t.Setenv("STATE_BACKEND", raw)
			cfg := Load()
			if cfg.State.BackendError == nil {
				t.Fatalf("BackendError for %q = nil, want rejection", raw)
			}
			if cfg.State.Backend == state.BackendMemory || cfg.State.Backend == state.BackendPostgres {
				t.Errorf("Backend for invalid %q = %q, want invalid value not a known backend", raw, cfg.State.Backend)
			}
			if err := cfg.Validate(); err == nil {
				t.Errorf("Validate for %q = nil, want startup config error", raw)
			}
		})
	}
}

func TestConfigValidateRejectsProgrammaticInvalidBackend(t *testing.T) {
	cfg := &Config{RoutingSnapRadiusM: 50000, State: StateConfig{Backend: "shared"}}
	if err := cfg.Validate(); err == nil {
		t.Fatal("Validate() = nil for programmatic invalid STATE_BACKEND, want error")
	}
	valid := &Config{RoutingSnapRadiusM: 50000, State: StateConfig{Backend: state.BackendPostgres}}
	if err := valid.Validate(); err != nil {
		t.Errorf("Validate() for postgres = %v, want nil", err)
	}
}
