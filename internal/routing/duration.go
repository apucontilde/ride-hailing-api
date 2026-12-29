package routing

import "math"

// Grade-aware travel-time model for the native routing engine
// (api_plans/01_[elevation]_duration_model.md).
//
// The dimensionless shape kUp/kDown was fitted from the owner-approved,
// reconciled external reference artifact
// data/elevation_duration_calibration/external_reference_plos_one_2017.md
// (Chen et al. 2017, PLoS ONE 12(9):e0184142; per-site grade-0 normalized
// ratios; Huber IRLS; primary rows only; I-5 +0.04 outlier excluded). It is a
// shape-only fallback, NOT local measurements. The exact fit, residuals,
// leave-one-interstate-out checks and sensitivity fit are recorded in
// data/elevation_duration_calibration/external_reference_fit_result.md and
// pinned by TestExternalReferenceFitProvenance.
const (
	// DurationModelV0Mps is the fixed local flat baseline (avgSpeedMps in
	// internal/service/navigation.go), NOT fitted from the freeway reference:
	// the freeway grade-0 means (~27 m/s) are not used as an absolute speed.
	DurationModelV0Mps = 11

	// DurationModelKUp is the externally fitted uphill sensitivity for
	// v(g) = v0/(1 + kUp*g), g > 0.
	DurationModelKUp = 2.328526650445

	// DurationModelKDown is the externally fitted downhill sensitivity for
	// v(g) = v0*(1 - kDown*|g|), g < 0. Under the documented non-negative
	// constraint the primary fit lands on the kDown=0 boundary: the source's
	// downhill ratios exceed 1, which the documented branch cannot represent
	// with kDown >= 0 (recorded in the fit result as a limitation).
	DurationModelKDown = 0.0

	// DurationModelVFloorMps is an explicitly UNCALIBRATED/non-fitted safety
	// floor carried from the provisional plan value (~9 km/h). The external
	// reference only samples |g| <= 0.04, where the floor never binds, so it
	// cannot identify vFloor; it is not a literature fit.
	DurationModelVFloorMps = 2.5

	// DurationModelValidGrade is the documented validity bound of the fitted
	// external shape. The graph clamps grades at MaxGrade (0.15), so values
	// beyond +/-0.04 are parametric extrapolation of the model form.
	DurationModelValidGrade = 0.04
)

// gradeDurationModel is the package-internal parameterization of v(g). It is
// concrete constants in production; tests inject alternative values to pin
// the sign/floor/extrapolation branches.
type gradeDurationModel struct {
	V0Mps     float64
	KUp       float64
	KDown     float64
	VFloorMps float64
}

var defaultGradeDurationModel = gradeDurationModel{
	V0Mps:     DurationModelV0Mps,
	KUp:       DurationModelKUp,
	KDown:     DurationModelKDown,
	VFloorMps: DurationModelVFloorMps,
}

// edgeDurationSeconds returns the travel time of an edge of length `meters`
// at signed grade `g` (dz/meters, clamped before this call):
//
//	v(g) = v0 / (1 + kUp*g)      for g > 0
//	v(g) = v0 * (1 - kDown*|g|)  for g < 0
//	v(g) = max(v(g), vFloor)     always
func edgeDurationSeconds(meters, g float64, m gradeDurationModel) float64 {
	if meters <= 0 {
		return 0
	}
	return meters / speedForGrade(g, m)
}

// speedForGrade applies the signed grade to the duration model. The floor is
// applied after the branch so a steep or extrapolated grade stays finite.
func speedForGrade(g float64, m gradeDurationModel) float64 {
	v := m.V0Mps
	switch {
	case g > 0:
		v = m.V0Mps / (1 + m.KUp*g)
	case g < 0:
		v = m.V0Mps * (1 - m.KDown*math.Abs(g))
	}
	if v < m.VFloorMps {
		v = m.VFloorMps
	}
	return v
}
