package config

import (
	"math"
	"os"
	"strconv"
	"strings"
)

// DefaultGeofenceAcceptFixMaxAgeS is GEOFENCE_ACCEPT_FIX_MAX_AGE_S's shipped
// default (60s). It bounds accept-time arrival evaluation to a fix no older
// than this, intentionally at least as strict as the offer contract's
// worst-case fix age; it is an independent knob from the dispatch liveness
// window (repository.DriverLivenessWindow, 60s), which can be widened without
// loosening accept-time arrival (api_plans/STATUS.md [arrival] D1=A).
const DefaultGeofenceAcceptFixMaxAgeS = 60

// GeofenceAcceptFixMaxAgeFromEnv parses GEOFENCE_ACCEPT_FIX_MAX_AGE_S
// fail-closed:
//
//   - unset or empty -> 60 (the shipped default);
//   - a finite value > 0 -> that many seconds;
//   - garbage, non-finite (NaN/±Inf), or <= 0 -> 0, which skips accept-time
//     evaluation entirely (an ops rollback without a redeploy; never
//     "trust every fix").
//
// It is independent of the global FEATURE_ARRIVAL_GEOFENCE_ENABLED flag:
// disabling that flag still disables the whole geofence, and this knob can only
// narrow the accept-time gate.
func GeofenceAcceptFixMaxAgeFromEnv() float64 {
	v := strings.TrimSpace(os.Getenv("GEOFENCE_ACCEPT_FIX_MAX_AGE_S"))
	if v == "" {
		return DefaultGeofenceAcceptFixMaxAgeS
	}
	f, err := strconv.ParseFloat(v, 64)
	if err != nil || math.IsNaN(f) || math.IsInf(f, 0) || f <= 0 {
		return 0
	}
	return f
}
