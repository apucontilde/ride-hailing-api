package config

import "testing"

func TestGeofenceAcceptFixMaxAgeFromEnv(t *testing.T) {
	cases := []struct {
		name string
		raw  string
		want float64
	}{
		{name: "unset", raw: "", want: 60},
		{name: "empty", raw: "   ", want: 60},
		{name: "valid", raw: "45", want: 45},
		{name: "fractional", raw: "60.5", want: 60.5},
		{name: "zero", raw: "0", want: 0},
		{name: "negative", raw: "-5", want: 0},
		{name: "garbage", raw: "later", want: 0},
		{name: "nan", raw: "NaN", want: 0},
		{name: "inf", raw: "Inf", want: 0},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Setenv("GEOFENCE_ACCEPT_FIX_MAX_AGE_S", tc.raw)
			if got := GeofenceAcceptFixMaxAgeFromEnv(); got != tc.want {
				t.Fatalf("GeofenceAcceptFixMaxAgeFromEnv() = %v, want %v", got, tc.want)
			}
		})
	}
	if DefaultGeofenceAcceptFixMaxAgeS != 60 {
		t.Fatalf("DefaultGeofenceAcceptFixMaxAgeS = %v, want 60", DefaultGeofenceAcceptFixMaxAgeS)
	}
}

func TestGeofenceAcceptFixMaxAgeIsIndependentOfArrivalGeofenceFeatureFlag(t *testing.T) {
	t.Setenv("FEATURE_ARRIVAL_GEOFENCE_ENABLED", "off")
	t.Setenv("GEOFENCE_ACCEPT_FIX_MAX_AGE_S", "")
	cfg := Load()
	if cfg.Features.ArrivalGeofenceEnabled {
		t.Fatal("FEATURE_ARRIVAL_GEOFENCE_ENABLED=off yielded ArrivalGeofenceEnabled=true")
	}
	if got := GeofenceAcceptFixMaxAgeFromEnv(); got != 60 {
		t.Fatalf("max age = %v, want default 60 while geofence is disabled", got)
	}
}
