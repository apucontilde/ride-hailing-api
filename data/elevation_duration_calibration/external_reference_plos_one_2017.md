# Reconciled external speed-by-grade reference

**Source id:** `plos_one_2017_chen_et_al`
**Artifact status:** reconciled external reference (owner-approved path, 2026-12-29);
**not** local measurements. Produced for
`api_plans/[elevation]_duration_calibration_data.md` so `01_[elevation]_duration_model.md`
can execute its fit procedure from this artifact alone on the external-reference path.

## Citation and provenance

- **Citation:** Chen X, Li Z, Wang Y, Cui Z, Shi C, Wu H (2017). “Evaluating the impacts of
  grades on vehicular speeds on interstate highways.” *PLoS ONE* 12(9): e0184142.
  **DOI:** <https://doi.org/10.1371/journal.pone.0184142>.
  **Published:** 2017-09-01. **License:** CC BY 4.0. **Data availability:** Supporting
  Information S1 Dataset, DOI <https://doi.org/10.1371/journal.pone.0184142.s001>.
- **Tables extracted:** Table 1 (Interstate 5) DOI
  <https://doi.org/10.1371/journal.pone.0184142.t001>; Table 2 (Interstate 90) DOI
  <https://doi.org/10.1371/journal.pone.0184142.t002>. Both downloaded and read on
  2026-12-29 from the publisher’s open-access article.
- **Raw data extracted:** S1 Dataset archive (`S1_Dataset/Interstate 5 data.xlsx`,
  `S1_Dataset/Interstate 90 data.xlsx`), sheets `I5 speed distribution` and
  `I90 speed distribution`, downloaded from the DOI above on 2026-12-29.

## What the study measured

- **Road class / geography:** Interstate 5 (mileposts 230.14–305.78 km, i.e. 143–190 mi) and
  Interstate 90 (mileposts 4.02–27.36 km, i.e. 2.5–17 mi), Seattle, Washington, USA —
  **urban/intercity freeways (Interstate), not urban arterials or local streets**.
- **Speed context:** free-flow conditions only. The authors discarded weekday peak hours,
  kept 03:00–07:00, 09:00–17:00 and 19:00–24:00, excluded national holidays, collected
  only March–October (Seattle rainy season November–February excluded), and cleaned
  construction/temporary-traffic-control anomalies. Speeds come from the University of
  Washington DriveNet speed database (detector speed series stored over several years;
  exact collection dates and observation unit are not reported in the paper).
- **Vehicle mix:** the paper reports aggregate vehicular speed series and does not
  classify by vehicle type or isolate passenger cars. No vehicle-class filter is
  documented.
- **Grade source:** Google Earth elevation API, smoothed with ensemble empirical mode
  decomposition (EEMD), cross-checked against the Highway Safety Information System
  (HSIS) gradient data; grades >6% were screened as potential outliers using the AASHTO
  maximum-grade criterion (a 7% grade is only exceptional). The paper’s Eq. (1) defines
  segment grade as `(E_end - E_beg) / (M_end - M_beg)`.

## Grade convention and units (reconciliation)

| property | published study | project (`internal/routing/elevation.go:55-63`) | reconciliation |
| --- | --- | --- | --- |
| sign | negative = downhill, positive = uphill, 0.00 = flat | `g = dz / meters`; positive = uphill | **identical sign convention** |
| scale | decimal ratio (e.g. `0.04` = 4%, `-0.04` = −4% downhill) | decimal ratio (`dz` m / edge metres) | **identical scale; no percent conversion** |
| bin spacing | 1-percentage-point bins labelled `-0.04 … +0.04` (I-5), `-0.03 … +0.03` (I-90); 0.01 decimal interval | fixed 0.01 signed-grade bins over `[-0.15, +0.15]` | source labels are used as `x_b = grade_decimal`; exact bin edges/averaging are not published (treat labels as rounded grade levels, not interval means) |
| speed unit | km/h (Mean, V85%, V15%, SD; variance in (km/h)²) | m/s | `mean_mps = mean_kmh / 3.6` (exact conversion, 6 decimals); `sd_kmh / 3.6` as needed |

- **Grade range limitation:** the study only samples `[-0.04, +0.04]` (I-5) and
  `[-0.03, +0.03]` (I-90). The project clamps at `MaxGrade = 0.15`. Fitting beyond ±0.04
  is extrapolation of the parametric form and must be recorded as such.

## Sample / extraction method (exact, reproducible)

1. Downloaded S1 Dataset (DOI `10.1371/journal.pone.0184142.s001`) and extracted the two
   xlsx workbooks listed above.
2. Counted numeric entries per grade column: **61 observations per grade for both
   interstates** (I-5: 9 grades = 549 values; I-90: 7 grades = 427 values). The paper
   does not state whether each value is an individual vehicle or an aggregated detector
   interval; treat them as speed-series records (unknown/possibly non-independent
   observation unit).
3. Recomputed sample mean and sample variance (`ddof = 1`) from the raw columns and
   verified they reproduce the published Table 1/Table 2 means and variances within
   two-decimal publication rounding (e.g. I-5 +0.04 sample variance = 164.82 km²/h²,
   SD = 12.84 km/h; all 16 rows pass the check in the extraction script).
4. Published Table values were transcribed verbatim at their printed precision (two
   decimals; V85/V15 retain the source’s one- or two-decimal display). `min_kmh` /
   `max_kmh` were taken from the raw S1 column min/max (the max matches the published
   `Max` column in every row).
5. **Outlier flagged, not deleted or altered:** the I-5 `+0.04` grade column contains a
   raw minimum of **4.99 km/h** (next values are ~80–93 km/h), which inflates its SD
   (12.84 km/h) and pulls the published mean down to 82.05 km/h. The published bin is
   reproduced as-is in `external_reference_plos_one_2017.csv` with
   `include_primary_fit=false` and exclusion reason
   `outlier_dominated_I5_plus0.04_min_4.99_kmh`; it is retained only for a sensitivity
   fit. No value is corrected or invented.

## Artifact files and schema

### `external_reference_plos_one_2017.csv` (verbatim published bin aggregates)

| column | meaning |
| --- | --- |
| `source_id` | `plos_one_2017_chen_et_al` |
| `site` | `I-5` or `I-90` |
| `grade_decimal` | published signed grade label (decimal `dz/dx`; − downhill, + uphill) |
| `obs_n` | raw observations in that grade column (61 for every row) |
| `mean_kmh` | published Table 1/2 Mean speed (km/h, printed precision) |
| `v85_kmh`, `v15_kmh` | published Table 1/2 V85%/V15% speeds (km/h, printed precision) |
| `sd_kmh`, `variance_kmh2` | published Table 1/2 SD and sample variance (km/h, (km/h)²) |
| `min_kmh`, `max_kmh` | raw S1 column min/max (km/h, printed precision) |
| `mean_mps` | `mean_kmh / 3.6` rounded to 6 decimals (derived conversion) |
| `include_primary_fit` | `true` except I-5 `+0.04` (`false`, outlier flag above) |
| `exclusion` | empty, or reason string |
| `source_table`, `source_data` | exact DOI links to the published table and S1 dataset |

### `external_reference_fit_input.csv` (derived fit observations for `01_`)

Same 16 rows, with per-site normalization to the site’s grade-0 mean so absolute freeway
speed level is removed:

- `site_grade0_mean_kmh` = published grade-0 mean for that site: I-5 `97.73` km/h,
  I-90 `96.96` km/h; `site_grade0_mean_mps = site_grade0_mean_kmh / 3.6` (6 decimals).
- `speed_ratio_to_grade0 = mean_kmh / site_grade0_mean_kmh` (6 decimals).
- `sd_ratio_to_grade0 = sd_kmh / site_grade0_mean_kmh` (6 decimals).
- All ratios inherit the two-decimal rounding of the published means/SDs; they are **not**
  independent high-precision measurements.

## Limitations vs this Costa Rica urban native-routing context

1. **Road class mismatch (largest limitation):** freeway/interstate speeds are
   88–111 km/h (24.5–30.9 m/s) while the project’s flat urban reference is
   `avgSpeedMps = 11` m/s (~39.6 km/h; `internal/service/navigation.go:18`) and the
   provisional `v0` in `01_` is 13.9 m/s (~50 km/h). Absolute speeds must **not** be used
   as the project’s `v0`; only the dimensionless shape `v(g)/v(0)` is reconciled here.
2. **Free-flow vs interrupted urban traffic:** freeway free-flow speeds omit signal
   stops, intersections, turning friction, congestion and short urban blocks. The
   direction of the grade effect should transfer qualitatively, but the magnitude
   `kUp`/`kDown` on Costa Rica urban roads may differ.
3. **Narrow grade domain:** only ±3–4% sampled; `vFloor` is not identifiable (the floor
   never binds in the sampled domain; no data at the project’s ±15% clamp). Steep-grade
   behavior is extrapolation.
4. **Grade measurement differs:** EEMD-smoothed Google Earth elevation cross-checked
   with HSIS, not the project’s SRTM DEM + `DeadbandM = 3.8 m` per-edge grade; bin labels
   are rounded grade levels, not the project’s `[lo, hi)` bins.
5. **Sample provenance gaps:** exact collection years, detector sites, and the
   observation unit (vehicle vs interval aggregate, independence) are not documented;
   only 61 records per grade and 2 freeways; no distance/time weights exist, so the
   local dataset’s distance weighting and ride-level split cannot be replicated.
6. **Outlier in I-5 +0.04:** the 4.99 km/h value is unexplained; the primary fit
   excludes that bin and reports a sensitivity fit including it.
7. **Geography/fleet/behavior:** Seattle, WA, USA; US speed limits, vehicle fleet and
   driver behavior; no Costa Rica data. Literature values are never presented as local
   measurements.
8. **Screened but not admitted as fit inputs** (kept for honesty, not for calibration):
   - **Subotić M, Softić E, Radičević V, Bonić A (2022).** “Modeling of operating speeds
     as a function of longitudinal gradient in local conditions on two-lane roads.”
     *Mechatronics and Intelligent Transportation Systems* 1(1):24–34.
     <https://doi.org/10.56578/mits010104>. Two-lane road M-I-108, Bosnia and Herzegovina,
     hand-held radar, 2,563 vehicles across six sections (±3.00%, ±4.06%, ±5.70%),
     50 km/h speed limit. Extracted PC average speeds: −5.70% 68.59, −4.06% 64.05,
     −3.00% 58.12, +3.00% 56.61, +4.06% 70.06, +5.70% 62.60 km/h — **non-monotonic**
     (authors note a curve on the −4.06% descent); reported 85th-percentile values are
     quantized/non-monotonic; reported Table 2 PC model (`y = 3040x2 –1E-11x + 79.479`)
     is malformed and low-fit (R² = 0.56). Not suitable as a quantitative fit input.
   - **Alomari AH, Khedaywi TS, Marian ARO, Jadah AA (2022).** “Traffic speed prediction
     techniques in urban environments.” *Heliyon* 8(12):e11847.
     <https://doi.org/10.1016/j.heliyon.2022.e11847> (PMC9732136). Eleven urban
     arterials (264 ten-minute intervals), Irbid, Jordan, dry off-peak mornings, posted
     speeds 40–60 km/h. The PC multiple-linear-regression model reports a **positive**
     slope coefficient (+0.249 km/h per 1% slope, p = 0.001; slope range −4.85% to
     +5.43%) — opposite to the physical uphill-slowdown direction and attributed by the
     authors to driver behavior/confounding; the model also does not separate uphill
     from downhill. Not usable as a signed `v(g)` fit input; cited as evidence that
     urban-arterial slope–speed associations are confounded.
   - HCM grade-adjustment tables were screened conceptually: they adjust heavy-vehicle
     passenger-car equivalents/flow, not free-flow light-vehicle `v(g)` by signed grade,
     so no numeric HCM table is used here.

## Fit procedure for the external-reference path (`01_` must follow)

This is the only fit path in this artifact that `01_` may use; it replaces the local
`bins.csv` inputs **only** for the dimensionless slope shape. It must not be reported as
a local calibration.

1. **Inputs.** Read `external_reference_fit_input.csv` rows with
   `include_primary_fit=true` (15 rows: I-5 −0.04…+0.03 and I-90 −0.03…+0.03).
   Per row `b`: `x_b = grade_decimal`, `y_b = speed_ratio_to_grade0`,
   `w_b = obs_n` (61 for every row; equal weight because distance/time weights do not
   exist in the source), and
   `σ_b = max(sd_ratio_to_grade0, 0.1 / site_grade0_mean_kmh)` (published SD ratio; the
   0.1 km/h floor never binds here). There is **no holdout split** in the external
   source; do not fabricate one. Residual checks are leave-one-interstate-out
   (fit on I-5 rows, predict I-90 rows, and vice versa) and the sensitivity fit below.
2. **Model (normalized shape).**
   `r(g) = 1 / (1 + kUp·g)` for `g > 0`;
   `r(g) = 1 − kDown·|g|` for `g < 0`;
   floor inactive in the sampled domain (`r(g)` in the model is `max(r(g), vFloor/v0)`,
   but with `|g| <= 0.04` and the constraint `kDown·0.15 < 1` it does not bind).
   Fit **`kUp` and `kDown` only** with constraints `kUp >= 0`, `kDown >= 0`,
   `kDown·MaxGrade < 1` (`MaxGrade = 0.15`).
3. **Reconciliation for `v0` and `vFloor` (mandatory, recorded by `01_`).**
   - `v0`: **not fitted from the external absolute speeds** (freeway `v(0)` is
     ~27.1/26.9 m/s). Use the project’s existing flat reference `avgSpeedMps = 11 m/s`
     (`internal/service/navigation.go:18`) as the local flat baseline, or a local
     calibration if one exists; record it as a fixed local input, not a literature fit.
   - `vFloor`: **not identifiable** from this reference (sampled `|g| <= 4%`, floor never
     binds). `01_` must declare `vFloor` explicitly uncalibrated/non-fitted (e.g. carry
     a stated provisional safety floor from `01_`), record that the external reference
     cannot identify it, and mark any use beyond `|g| <= 0.04` as parametric
     extrapolation. Do not claim `vFloor` was fitted from the literature.
   - The fitted shape is valid only on the sampled domain `[-0.04, +0.04]`; any `v(g)`
     outside it (the project allows up to ±0.15) is extrapolation of the form and must
     be flagged in residuals/limitations.
4. **Objective/weights.** Same robust criterion as the local procedure:
   minimize `Σ_b w_b · ρ((y_b − r(x_b)) / σ_b)` with Huber
   `ρ(z) = 0.5 z²` for `|z| <= 1.345`, else `1.345(|z| − 0.5·1.345)`. Start from a
   deterministic grid (`kUp ∈ {0, 0.05, …, 1.5}`, `kDown ∈ {0, 0.05, …, 1.0}` keeping
   `kDown·0.15 < 1`), pick the lowest objective, then IRLS/Gauss–Newton
   (`w_b ← w_b · min(1, 1.345/|z_b|)`) until max relative parameter change `< 1e-9` or
   100 iterations.
5. **Outputs `01_` must record.** Fitted `kUp`, `kDown`; per-row residuals on both sites;
   leave-one-interstate-out predictions; sensitivity fit including the excluded I-5
   `+0.04` row (with its outlier flag reported); a diagnostic absolute-level fit on
   `mean_mps` (expected to yield a freeway `v0 ≈ 27 m/s`; report as diagnostic only and
   **do not ship it**); citation/DOI, artifact file paths/checksum, the normalized-fit
   reconciliation above, and all limitations in this document. Never describe the
   result as Costa Rica local measurements.
6. **Sufficiency statement.** This reference reconciles signed grade, road class,
   speed units, geography/context, extraction and sample provenance. It supports a
   **shape-only** fallback fit (`kUp`, `kDown`) with fixed local `v0` and uncalibrated
   `vFloor`; if `01_` requires all four constants to be empirically identified (including
   `vFloor` and a locally valid `v0`), the local dataset acceptance bar remains
   required and `01_` remains data-blocked for those constants.
