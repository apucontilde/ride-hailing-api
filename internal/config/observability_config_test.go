package config

import (
	"math"
	"testing"
)

func TestObservabilityConfigFromEnv(t *testing.T) {
	clearObservabilityEnv := func(t *testing.T) {
		t.Helper()
		for _, key := range []string{
			"LOG_FORMAT", "METRICS_ENABLED", "METRICS_TOKEN", "TRACE_SAMPLE_RATIO",
		} {
			t.Setenv(key, "")
		}
	}

	t.Run("defaults", func(t *testing.T) {
		clearObservabilityEnv(t)
		cfg := Load()
		if cfg.LogFormat != "text" {
			t.Errorf("LogFormat = %q, want text", cfg.LogFormat)
		}
		if cfg.MetricsEnabled {
			t.Error("MetricsEnabled default must be false")
		}
		if cfg.MetricsToken != "" {
			t.Errorf("MetricsToken default = %q", cfg.MetricsToken)
		}
		if math.Abs(cfg.TraceSampleRatio-DefaultTraceSampleRatio) > 1e-9 {
			t.Errorf("TraceSampleRatio = %v, want %v", cfg.TraceSampleRatio, DefaultTraceSampleRatio)
		}
	})

	t.Run("explicit values", func(t *testing.T) {
		clearObservabilityEnv(t)
		t.Setenv("LOG_FORMAT", "JSON")
		t.Setenv("METRICS_ENABLED", "true")
		t.Setenv("METRICS_TOKEN", "  scrape-secret  ")
		t.Setenv("TRACE_SAMPLE_RATIO", "0.25")
		cfg := Load()
		if cfg.LogFormat != "json" {
			t.Errorf("LogFormat = %q, want json", cfg.LogFormat)
		}
		if !cfg.MetricsEnabled {
			t.Error("MetricsEnabled = false, want true")
		}
		if cfg.MetricsToken != "scrape-secret" {
			t.Errorf("MetricsToken = %q", cfg.MetricsToken)
		}
		if cfg.TraceSampleRatio != 0.25 {
			t.Errorf("TraceSampleRatio = %v, want 0.25", cfg.TraceSampleRatio)
		}
	})

	t.Run("fail-safe garbage", func(t *testing.T) {
		clearObservabilityEnv(t)
		t.Setenv("LOG_FORMAT", "xml")
		t.Setenv("METRICS_ENABLED", "definitely")
		t.Setenv("TRACE_SAMPLE_RATIO", "not-a-number")
		cfg := Load()
		if cfg.LogFormat != "text" {
			t.Errorf("garbage LOG_FORMAT = %q, want text", cfg.LogFormat)
		}
		if cfg.MetricsEnabled {
			t.Error("garbage METRICS_ENABLED must default false")
		}
		if cfg.TraceSampleRatio != DefaultTraceSampleRatio {
			t.Errorf("garbage TRACE_SAMPLE_RATIO = %v", cfg.TraceSampleRatio)
		}
	})

	t.Run("out of range ratio falls back", func(t *testing.T) {
		for _, raw := range []string{"-0.1", "1.5", "NaN", "Inf"} {
			clearObservabilityEnv(t)
			t.Setenv("TRACE_SAMPLE_RATIO", raw)
			if got := Load().TraceSampleRatio; got != DefaultTraceSampleRatio {
				t.Errorf("TRACE_SAMPLE_RATIO=%s -> %v, want default", raw, got)
			}
		}
	})
}
