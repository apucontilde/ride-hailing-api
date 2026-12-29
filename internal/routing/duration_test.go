package routing

import (
	"encoding/csv"
	"math"
	"os"
	"path/filepath"
	"strconv"
	"testing"
)

// TestExternalReferenceFitProvenance re-executes the documented external
// shape-only fit from the owner-approved artifact
// data/elevation_duration_calibration/external_reference_plos_one_2017.md and
// asserts the constants shipped in duration.go are exactly that fit (not
// freeway absolute speeds, not fabricated four-constant calibration).
func TestExternalReferenceFitProvenance(t *testing.T) {
	path := filepath.Join("..", "..", "data", "elevation_duration_calibration", "external_reference_fit_input.csv")
	f, err := os.Open(path)
	if err != nil {
		t.Fatalf("open fit input: %v", err)
	}
	defer func() { _ = f.Close() }()
	records, err := csv.NewReader(f).ReadAll()
	if err != nil {
		t.Fatalf("read fit input: %v", err)
	}
	if len(records) < 2 {
		t.Fatal("fit input has no data rows")
	}
	header := make(map[string]int, len(records[0]))
	for i, h := range records[0] {
		header[h] = i
	}
	type obs struct {
		site        string
		x, y, sigma float64
		w           float64
		include     bool
	}
	parse := func(row []string, col string) float64 {
		t.Helper()
		v, err := strconv.ParseFloat(row[header[col]], 64)
		if err != nil {
			t.Fatalf("parse %s=%q: %v", col, row[header[col]], err)
		}
		return v
	}
	var primary []obs
	for _, row := range records[1:] {
		o := obs{
			site:    row[header["site"]],
			x:       parse(row, "grade_decimal"),
			y:       parse(row, "speed_ratio_to_grade0"),
			w:       parse(row, "obs_n"),
			include: row[header["include_primary_fit"]] == "true",
		}
		sd := parse(row, "sd_ratio_to_grade0")
		siteMeanKmh := parse(row, "site_grade0_mean_kmh")
		o.sigma = math.Max(sd, 0.1/siteMeanKmh)
		if o.include {
			primary = append(primary, o)
		}
	}
	if len(primary) != 15 {
		t.Fatalf("primary rows = %d, want 15 (I-5 +0.04 excluded)", len(primary))
	}

	model := func(x, kUp, kDown float64) float64 {
		switch {
		case x > 0:
			return 1 / (1 + kUp*x)
		case x < 0:
			return 1 - kDown*math.Abs(x)
		default:
			return 1
		}
	}
	const huberK = 1.345
	rho := func(z float64) float64 {
		if math.Abs(z) <= huberK {
			return 0.5 * z * z
		}
		return huberK * (math.Abs(z) - 0.5*huberK)
	}
	objective := func(rows []obs, kUp, kDown float64) float64 {
		o := 0.0
		for _, r := range rows {
			o += r.w * rho((r.y-model(r.x, kUp, kDown))/r.sigma)
		}
		return o
	}
	fit := func(rows []obs) (kUp, kDown float64) {
		const maxGrade = 0.15
		bestObj := math.Inf(1)
		for i := 0; i <= 30; i++ { // kUp 0..1.5 step 0.05
			ku := float64(i) * 0.05
			for j := 0; j <= 20; j++ { // kDown 0..1.0 step 0.05
				kd := float64(j) * 0.05
				if kd*maxGrade >= 1 {
					continue
				}
				if o := objective(rows, ku, kd); o < bestObj {
					bestObj, kUp, kDown = o, ku, kd
				}
			}
		}
		for iter := 0; iter < 100; iter++ {
			var a11, a12, a22, b1, b2 float64
			for _, r := range rows {
				rv := model(r.x, kUp, kDown)
				z := (r.y - rv) / r.sigma
				w := r.w
				if math.Abs(z) > huberK {
					w *= huberK / math.Abs(z)
				}
				var j1, j2 float64
				if r.x > 0 {
					den := 1 + kUp*r.x
					j1 = -r.x / (den * den)
				} else if r.x < 0 {
					j2 = -math.Abs(r.x)
				}
				e := r.y - rv
				a11 += w * j1 * j1
				a12 += w * j1 * j2
				a22 += w * j2 * j2
				b1 += w * j1 * e
				b2 += w * j2 * e
			}
			det := a11*a22 - a12*a12
			if math.Abs(det) < 1e-30 {
				break
			}
			dUp := (b1*a22 - b2*a12) / det
			dDown := (b2*a11 - b1*a12) / det
			step := 1.0
			oldObj := objective(rows, kUp, kDown)
			var nUp, nDown float64
			for step > 1e-12 {
				nUp = math.Max(0, kUp+step*dUp)
				nDown = math.Max(0, kDown+step*dDown)
				if nDown*maxGrade >= 1 {
					nDown = (1 - 1e-9) / maxGrade
				}
				if objective(rows, nUp, nDown) <= oldObj+1e-15 {
					break
				}
				step *= 0.5
			}
			if step <= 1e-12 {
				break
			}
			rel := math.Max(math.Abs(step*dUp)/math.Max(math.Abs(kUp), 1e-12),
				math.Abs(step*dDown)/math.Max(math.Abs(kDown), 1e-12))
			kUp, kDown = nUp, nDown
			if rel < 1e-9 {
				break
			}
		}
		return kUp, kDown
	}

	kUp, kDown := fit(primary)
	if math.Abs(kUp-DurationModelKUp) > 1e-9 {
		t.Errorf("fitted kUp = %.12f, shipped DurationModelKUp = %.12f", kUp, DurationModelKUp)
	}
	if math.Abs(kDown-DurationModelKDown) > 1e-9 {
		t.Errorf("fitted kDown = %.12f, shipped DurationModelKDown = %.12f", kDown, DurationModelKDown)
	}
	// The documented non-negative downhill branch cannot represent the source's
	// downhill ratios (>1), so the primary fit lands on the kDown=0 boundary.
	if DurationModelKDown != 0 {
		t.Errorf("DurationModelKDown = %v, want 0 (documented branch boundary fit)", DurationModelKDown)
	}
	if math.Abs(DurationModelKUp-2.328526650445) > 1e-12 {
		t.Errorf("DurationModelKUp = %.12f, want the recorded 2.328526650445", DurationModelKUp)
	}
	if DurationModelV0Mps != 11 {
		t.Errorf("DurationModelV0Mps = %v, want fixed local baseline 11 m/s (not freeway ~27 m/s)", DurationModelV0Mps)
	}
	if DurationModelVFloorMps != 2.5 {
		t.Errorf("DurationModelVFloorMps = %v, want the provisional uncalibrated floor 2.5", DurationModelVFloorMps)
	}
	if DurationModelValidGrade != 0.04 {
		t.Errorf("DurationModelValidGrade = %v, want the sampled source bound 0.04", DurationModelValidGrade)
	}
}

// TestSpeedForGradeSignsFloorAndExtrapolation pins the piecewise duration model:
// flat is v0, uphill slows via 1/(1+kUp*g), the documented downhill branch
// applies kDown to |g|, the uncalibrated floor clamps extreme speeds, and
// grades beyond the fitted validity bound remain finite parametric
// extrapolation.
func TestSpeedForGradeSignsFloorAndExtrapolation(t *testing.T) {
	m := defaultGradeDurationModel
	if got := speedForGrade(0, m); got != DurationModelV0Mps {
		t.Fatalf("flat speed = %v, want v0=%v", got, DurationModelV0Mps)
	}
	up := speedForGrade(0.04, m)
	wantUp := float64(DurationModelV0Mps) / (1 + DurationModelKUp*0.04)
	if math.Abs(up-wantUp) > 1e-12 || up >= DurationModelV0Mps {
		t.Fatalf("uphill speed = %.12f, want %.12f (< v0)", up, wantUp)
	}

	// Downhill branch mechanics on an explicit model override (the shipped
	// kDown=0 boundary fit makes downhill equal flat in production).
	downModel := gradeDurationModel{V0Mps: 11, KUp: 2, KDown: 0.5, VFloorMps: 1}
	if got, want := speedForGrade(-0.04, downModel), 11*(1-0.5*0.04); math.Abs(got-want) > 1e-12 {
		t.Errorf("downhill branch speed = %v, want %v", got, want)
	}
	if got, want := speedForGrade(-0.04, m), float64(DurationModelV0Mps); math.Abs(got-want) > 1e-12 {
		t.Errorf("shipped downhill speed at -0.04 = %v, want flat v0=%v (kDown=0 boundary)", got, want)
	}

	// Floor binds when the raw branch speed falls below vFloor.
	steep := gradeDurationModel{V0Mps: 11, KUp: 100, KDown: 0, VFloorMps: 2.5}
	if got := speedForGrade(0.2, steep); got != 2.5 {
		t.Errorf("floored speed = %v, want 2.5", got)
	}
	if got, want := edgeDurationSeconds(100, 0.2, steep), 100/2.5; math.Abs(got-want) > 1e-12 {
		t.Errorf("floored duration = %v, want %v", got, want)
	}
	if got := edgeDurationSeconds(0, 0.1, m); got != 0 {
		t.Errorf("zero-length edge duration = %v, want 0", got)
	}

	// Extrapolation beyond the sampled +/-0.04 bound stays finite and follows the
	// parametric form up to the graph's MaxGrade clamp.
	maxGrade := 0.15
	if DurationModelValidGrade >= maxGrade {
		t.Fatalf("validity bound %v must be inside the max-grade clamp %v", DurationModelValidGrade, maxGrade)
	}
	extrapolated := speedForGrade(maxGrade, m)
	wantExtrapolated := float64(DurationModelV0Mps) / (1 + DurationModelKUp*maxGrade)
	if math.Abs(extrapolated-wantExtrapolated) > 1e-12 || extrapolated <= DurationModelVFloorMps {
		t.Errorf("extrapolated g=0.15 speed = %v, want finite %v above floor", extrapolated, wantExtrapolated)
	}
	extraDuration := edgeDurationSeconds(1000, maxGrade, m)
	if math.IsNaN(extraDuration) || math.IsInf(extraDuration, 0) || extraDuration <= 1000/float64(DurationModelV0Mps) {
		t.Errorf("extrapolated duration = %v, want finite and slower than flat", extraDuration)
	}
}

func durationTestGraph() *Graph {
	return NewGraph(
		[]Node{
			{ID: 1, Lat: 0.0, Lng: 0.0, EleM: 100},
			{ID: 2, Lat: 0.0005, Lng: 0.0, EleM: 110}, // +10 m over 100 m = g +0.10
		},
		[]Edge{{Source: 1, Target: 2, Cost: 100}},
	)
}

// TestRouteDurationUsesSignedGrade checks Path.DurationS accumulates the
// grade-aware edge time in the same search while Meters stays true meters.
func TestRouteDurationUsesSignedGrade(t *testing.T) {
	w := CostWeights{AscentW: 12, DescentW: 0.3, MaxGrade: 0.15, DeadbandM: 0}
	g := durationTestGraph()

	up, err := g.RouteWithWeightsIDs(1, 2, w)
	if err != nil {
		t.Fatalf("uphill route: %v", err)
	}
	wantUp := 100 / speedForGrade(0.10, defaultGradeDurationModel)
	if up.Meters != 100 {
		t.Errorf("Meters = %v, want true 100 m", up.Meters)
	}
	if math.Abs(up.DurationS-wantUp) > 1e-9 {
		t.Errorf("uphill DurationS = %.9f, want %.9f", up.DurationS, wantUp)
	}
	if up.DurationS <= 100.0/11.0 {
		t.Errorf("uphill DurationS = %v, want > flat 100/11", up.DurationS)
	}

	down, err := g.RouteWithWeightsIDs(2, 1, w)
	if err != nil {
		t.Fatalf("downhill route: %v", err)
	}
	wantDown := 100 / speedForGrade(-0.10, defaultGradeDurationModel)
	if math.Abs(down.DurationS-wantDown) > 1e-9 {
		t.Errorf("downhill DurationS = %.9f, want %.9f", down.DurationS, wantDown)
	}
	// Shipped kDown=0 boundary: downhill branch is flat at v0.
	if math.Abs(down.DurationS-100.0/11.0) > 1e-9 {
		t.Errorf("downhill DurationS with shipped constants = %v, want flat 100/11", down.DurationS)
	}
}

// TestRouteDurationFlatFallbacks preserves flat behavior when elevation is off,
// when there is no grade (missing/elevation-less graph), and when the deadband
// suppresses DEM noise.
func TestRouteDurationFlatFallbacks(t *testing.T) {
	g := durationTestGraph()
	const flat = 100.0 / 11.0

	off, err := g.RouteWithWeightsIDs(1, 2, CostWeights{})
	if err != nil {
		t.Fatalf("elevation-off route: %v", err)
	}
	if math.Abs(off.DurationS-flat) > 1e-12 {
		t.Errorf("elevation-off DurationS = %.12f, want flat %.12f", off.DurationS, flat)
	}

	deadbanded, err := g.RouteWithWeightsIDs(1, 2, CostWeights{
		AscentW: 12, DescentW: 0.3, MaxGrade: 0.15, DeadbandM: 20, // 10 m delta is noise
	})
	if err != nil {
		t.Fatalf("deadband route: %v", err)
	}
	if math.Abs(deadbanded.DurationS-flat) > 1e-12 {
		t.Errorf("deadbanded DurationS = %.12f, want flat %.12f", deadbanded.DurationS, flat)
	}

	noElevation := NewGraph(
		[]Node{
			{ID: 1, Lat: 0.0, Lng: 0.0},
			{ID: 2, Lat: 0.0005, Lng: 0.0},
		},
		[]Edge{{Source: 1, Target: 2, Cost: 100}},
	)
	noElev, err := noElevation.RouteWithWeightsIDs(1, 2, CostWeights{
		AscentW: 12, DescentW: 0.3, MaxGrade: 0.15, DeadbandM: 0,
	})
	if err != nil {
		t.Fatalf("no-elevation route: %v", err)
	}
	if math.Abs(noElev.DurationS-flat) > 1e-12 {
		t.Errorf("no-elevation DurationS = %.12f, want flat %.12f", noElev.DurationS, flat)
	}
}

// TestRouteDurationAggregatesPerEdge checks multi-edge routes sum signed
// grade-aware edge times (up + down) and match raw ascent/descent totals.
func TestRouteDurationAggregatesPerEdge(t *testing.T) {
	g := NewGraph(
		[]Node{
			{ID: 1, Lat: 0.0, Lng: 0.0, EleM: 100},
			{ID: 2, Lat: 0.0005, Lng: 0.0, EleM: 105}, // +5 m / 100 m = +0.05
			{ID: 3, Lat: 0.0010, Lng: 0.0, EleM: 100}, // -5 m / 100 m = -0.05
		},
		[]Edge{
			{Source: 1, Target: 2, Cost: 100},
			{Source: 2, Target: 3, Cost: 100},
		},
	)
	w := CostWeights{AscentW: 12, DescentW: 0.3, MaxGrade: 0.15, DeadbandM: 0}
	p, err := g.RouteWithWeightsIDs(1, 3, w)
	if err != nil {
		t.Fatalf("route: %v", err)
	}
	want := 100/speedForGrade(0.05, defaultGradeDurationModel) +
		100/speedForGrade(-0.05, defaultGradeDurationModel)
	if math.Abs(p.DurationS-want) > 1e-9 {
		t.Errorf("aggregate DurationS = %.9f, want %.9f", p.DurationS, want)
	}
	if p.Meters != 200 || p.AscentM != 5 || p.DescentM != 5 {
		t.Errorf("Meters/ascent/descent = %v/%v/%v, want 200/5/5", p.Meters, p.AscentM, p.DescentM)
	}
}

// TestRouteDurationClampedGrade checks duration uses the same clamped grade as
// the weighted cost (a DEM cliff is clamped to MaxGrade, never infinite time).
func TestRouteDurationClampedGrade(t *testing.T) {
	g := NewGraph(
		[]Node{
			{ID: 1, Lat: 0.0, Lng: 0.0, EleM: 0},
			{ID: 2, Lat: 0.0005, Lng: 0.0, EleM: 100}, // raw grade 1.0
		},
		[]Edge{{Source: 1, Target: 2, Cost: 100}},
	)
	w := CostWeights{AscentW: 12, DescentW: 0.3, MaxGrade: 0.15, DeadbandM: 0}
	p, err := g.RouteWithWeightsIDs(1, 2, w)
	if err != nil {
		t.Fatalf("route: %v", err)
	}
	want := 100 / speedForGrade(0.15, defaultGradeDurationModel)
	if math.Abs(p.DurationS-want) > 1e-9 {
		t.Errorf("clamped-grade DurationS = %.9f, want %.9f", p.DurationS, want)
	}
	if p.Meters != 100 {
		t.Errorf("Meters = %v, want true 100 m (not weighted)", p.Meters)
	}
}

// TestRouteDurationSameNodeZero checks a start==goal route has zero duration.
func TestRouteDurationSameNodeZero(t *testing.T) {
	g := durationTestGraph()
	p, err := g.RouteWithWeightsIDs(1, 1, CostWeights{AscentW: 12, DescentW: 0.3, MaxGrade: 0.15, DeadbandM: 0})
	if err != nil {
		t.Fatalf("same-node route: %v", err)
	}
	if p.DurationS != 0 || p.Meters != 0 {
		t.Errorf("same-node DurationS/Meters = %v/%v, want 0/0", p.DurationS, p.Meters)
	}
}
