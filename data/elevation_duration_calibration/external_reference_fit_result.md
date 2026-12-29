# External-reference shape-only duration fit result

**Consumer:** `api_plans/01_[elevation]_duration_model.md`
**Source artifact:** [`external_reference_plos_one_2017.md`](external_reference_plos_one_2017.md),
inputs [`external_reference_fit_input.csv`](external_reference_fit_input.csv)
**Source citation:** Chen X, Li Z, Wang Y, Cui Z, Shi C, Wu H (2017). "Evaluating
the impacts of grades on vehicular speeds on interstate highways." *PLoS ONE*
12(9): e0184142. <https://doi.org/10.1371/journal.pone.0184142> (CC BY 4.0;
S1 Dataset <https://doi.org/10.1371/journal.pone.0184142.s001>).
This is an externally reconciled **shape-only** fallback, **not** a local
Costa Rica measurement and **not** a four-constant calibration.

## Inputs and provenance hashes (SHA-256)

| file | SHA-256 |
| --- | --- |
| `external_reference_plos_one_2017.md` | `7dcd7e00b193616495a7a680360da5df03e271e023845c68c0eaddb0e7b754b5` |
| `external_reference_plos_one_2017.csv` | `1e46a7a41198160acedf4f7a3d3d6e022bbae984ba3b58c3256916a76da8a2be` |
| `external_reference_fit_input.csv` | `128d3c65b04346937b3cc94b1b519dd8a13f0c3737d00994748ae2bec25d9fb4` |

Primary fit rows: `include_primary_fit=true` (15 rows: I-5 −0.04…+0.03 and
I-90 −0.03…+0.03). The I-5 `+0.04` row (raw min 4.99 km/h outlier) is excluded
from the primary fit and used only for the sensitivity fit.

## Procedure (exactly the artifact's documented external fit)

1. Per row `b`: `x_b = grade_decimal`, `y_b = speed_ratio_to_grade0`,
   `w_b = obs_n` (61 each), `σ_b = max(sd_ratio_to_grade0, 0.1 / site_grade0_mean_kmh)`.
2. Model as documented in `external_reference_plos_one_2017.md`:
   `r(g) = 1 / (1 + kUp·g)` for `g > 0`;
   `r(g) = 1 − kDown·|g|` for `g < 0`;
   `r(0) = 1`; floor inactive on the sampled domain.
3. Minimize `Σ_b w_b · ρ((y_b − r(x_b))/σ_b)` with Huber
   `ρ(z) = 0.5 z²` for `|z| <= 1.345`, else `1.345(|z| − 0.5·1.345)`.
   Constraints `kUp >= 0`, `kDown >= 0`, `kDown·MaxGrade < 1` (`MaxGrade = 0.15`).
4. Deterministic grid start: `kUp ∈ {0, 0.05, …, 1.5}`,
   `kDown ∈ {0, 0.05, …, 1.0}`; then IRLS/Gauss–Newton with
   `w_b ← w_b · min(1, 1.345/|z_b|)` until max relative parameter change
   `< 1e-9` or 100 iterations. Converged in 2 iterations from the grid point
   (`kUp=1.5`, `kDown=0`).
5. No holdout split is fabricated (the source has none). Robustness checks are
   leave-one-interstate-out and the outlier sensitivity fit below.
6. Reproducibility: the same grid + IRLS/Gauss–Newton is implemented in
   `internal/routing/duration_test.go` (`TestExternalReferenceFitProvenance`),
   which reads this CSV and asserts the shipped constants.

## Shipped constants (native routing duration model)

| constant | value | source |
| --- | ---: | --- |
| `v0` (`routing.DurationModelV0Mps`) | `11` m/s | **fixed local flat baseline** (`avgSpeedMps`), not fitted from freeway absolute speeds |
| `kUp` (`routing.DurationModelKUp`) | `2.328526650445` | primary external shape fit |
| `kDown` (`routing.DurationModelKDown`) | `0.0` | primary external shape fit (boundary; see limitation) |
| `vFloor` (`routing.DurationModelVFloorMps`) | `2.5` m/s | **explicitly uncalibrated/non-fitted** provisional safety floor; not identifiable from the ±3–4% source domain |
| valid grade domain | `|g| <= 0.04` | fitted shape; grades beyond are parametric extrapolation (project clamps at `MaxGrade = 0.15`) |

Primary objective at the shipped point: `472.629593430928`.

### Critical limitation: the documented downhill branch fits the kDown=0 boundary

The source's downhill normalized speeds are **above** the grade-0 baseline
(e.g. I-5 −0.04 ratio `1.137829`, −0.01 `1.019748`; I-90 −0.03 `1.086427`).
The documented model branch for `g < 0` is `r(g) = 1 − kDown·|g|` with the
constraint `kDown >= 0`, which can only produce ratios `<= 1`. Under the
documented procedure the downhill observations are therefore infeasible for
any `kDown > 0`, and the Huber IRLS sits on the `kDown = 0` boundary
(leave-one-interstate-out and sensitivity fits also give `kDown = 0`). The
shipped constants follow the owner-approved artifact procedure **literally**;
no sign correction or unrecorded model change was applied. Consequently the
shipped downhill branch is flat at `v0` and the source's downhill speed-up is
not represented. Fixing the downhill branch form would require an owner
decision and an updated fit procedure before re-fitting.

## Primary-fit residuals (16 artifact rows; I-5 +0.04 excluded from objective)

Predicted `r(x)` uses the shipped primary `kUp=2.328526650445`, `kDown=0`.
`z = (y − r)/σ`.

| site | grade | primary | y (ratio) | predicted | residual | z |
| --- | ---: | --- | ---: | ---: | ---: | ---: |
| I-5 | -0.04 | true | 1.137829 | 1.000000 | +0.137829 | +3.481 |
| I-5 | -0.03 | true | 1.098639 | 1.000000 | +0.098639 | +2.064 |
| I-5 | -0.02 | true | 1.044101 | 1.000000 | +0.044101 | +0.764 |
| I-5 | -0.01 | true | 1.019748 | 1.000000 | +0.019748 | +0.625 |
| I-5 | 0.00 | true | 1.000000 | 1.000000 | +0.000000 | +0.000 |
| I-5 | +0.01 | true | 0.983628 | 0.977245 | +0.006383 | +0.149 |
| I-5 | +0.02 | true | 0.962038 | 0.955502 | +0.006536 | +0.143 |
| I-5 | +0.03 | true | 0.945564 | 0.934705 | +0.010859 | +0.300 |
| I-5 | +0.04 | false | 0.839558 | 0.914795 | -0.075237 | -0.573 |
| I-90 | -0.03 | true | 1.086427 | 1.000000 | +0.086427 | +1.378 |
| I-90 | -0.02 | true | 1.055899 | 1.000000 | +0.055899 | +0.998 |
| I-90 | -0.01 | true | 1.026196 | 1.000000 | +0.026196 | +0.333 |
| I-90 | 0.00 | true | 1.000000 | 1.000000 | +0.000000 | +0.000 |
| I-90 | +0.01 | true | 0.980301 | 0.977245 | +0.003056 | +0.100 |
| I-90 | +0.02 | true | 0.961634 | 0.955502 | +0.006132 | +0.092 |
| I-90 | +0.03 | true | 0.910375 | 0.934705 | -0.024330 | -0.260 |

## Leave-one-interstate-out robustness

| train | predict | fitted kUp | fitted kDown | holdout RMSE (ratio) | max abs residual |
| --- | --- | ---: | ---: | ---: | ---: |
| I-90 | I-5 | 2.746447146371 | 0.0 | 0.063085 | 0.137829 (I-5 −0.04) |
| I-5 | I-90 | 1.914596726830 | 0.0 | 0.042309 | 0.086427 (I-90 −0.03) |

Per-row holdout residuals:

- Train I-90 → I-5: −0.04 `+0.137829`, −0.03 `+0.098639`, −0.02 `+0.044101`,
  −0.01 `+0.019748`, 0.00 `0.000000`, +0.01 `+0.010358`, +0.02 `+0.014107`,
  +0.03 `+0.021686`.
- Train I-5 → I-90: −0.03 `+0.086427`, −0.02 `+0.055899`, −0.01 `+0.026196`,
  0.00 `0.000000`, +0.01 `−0.000913`, +0.02 `−0.001486`, +0.03 `−0.035307`.

The largest holdout errors are the downhill rows, again reflecting the
documented branch's `kDown=0` boundary.

## Outlier sensitivity fit (includes I-5 +0.04)

| fit | kUp | kDown | objective | I-5 +0.04 residual |
| --- | ---: | ---: | ---: | ---: |
| primary (15 rows) | 2.328526650445 | 0.0 | 472.629593430928 | — |
| sensitivity (16 rows) | 2.274247338813 | 0.0 | 482.247715999447 | −0.077058 |

Including the outlier-dominated I-5 `+0.04` row moves `kUp` by only ~2.3%
(`2.3285 → 2.2742`); the outlier's 12.84 km/h SD gives it a large `σ`, so the
Huber objective does not let it dominate. It is still excluded from the
shipped primary fit as the artifact requires.

## Diagnostic absolute-level fit (not shipped)

A diagnostic absolute-level Huber fit on `mean_mps` over the 15 primary rows
(no normalized ratios) yields a freeway baseline `v0 ≈ 26.94 m/s` (consistent
with the published grade-0 means 27.147 m/s I-5 and 26.933 m/s I-90). This is
reported only to confirm the source's freeway absolute speed and is **not**
shipped: the native model fixes `v0 = 11 m/s` from the local flat baseline.

## Limitations (inherited from the artifact and the fit above)

1. Freeway class (88–111 km/h) vs local ~40–50 km/h urban context; only the
   dimensionless shape is transferred.
2. Free-flow detector speeds vs interrupted urban traffic; local magnitude of
   grade sensitivity may differ.
3. Narrow sampled grade domain `[-0.04, +0.04]`; `vFloor` is not identifiable
   and is carried as an explicitly uncalibrated provisional floor; grades to
   ±0.15 are parametric extrapolation.
4. The documented downhill branch cannot represent the source's downhill
   speed-up under `kDown >= 0`, so the fitted `kDown` is the `kDown = 0`
   boundary (flat downhill) until the model form is owner-reconciled.
5. EEMD/Google-Earth grade measurement vs project SRTM DEM + 3.8 m deadband;
   unknown observation unit/dates; no distance/time weights or ride-level
   holdout split in the source.
6. Not local Costa Rica measurements; a full four-constant calibration still
   requires the local dataset to meet its acceptance bar.
