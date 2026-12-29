# Elevation duration-calibration dataset

This directory is the documented measurement artifact for
`api_plans/[elevation]_duration_calibration_data.md` — the unnumbered chain head
blocking the local four-constant remainder of `01_[elevation]_duration_model.md`.
It contains the derivation tool (`cmd/calibtool`), the reproducible local
artifact, its schema, and the exact fit procedure `01_` must follow. The local
artifact **does not choose or fit `v0 / kUp / kDown / vFloor`**; the separate
external-reference shape-only fallback fit (`kUp`/`kDown`, fixed local `v0`,
uncalibrated `vFloor`) is recorded in `external_reference_fit_result.md`.

## Current dataset status (local DB snapshot, 2026-12-28)

The artifact currently in this directory was generated read-only from the
local `ridehailing` database (`localhost:5432`, region `cr-sj`, 152,665
vertices / 183,372 edges, elevation coverage 100%, sources
`skadi:N08W084,N09W084,N09W085,N10W084,N10W085`; `cr` has no graph rows and was
skipped as `empty_graph`).

| quantity | value |
| --- | ---: |
| `ride_track_points` total | 2 |
| completed rides scoped | 3 |
| completed rides with both `actual_duration_s` and `actual_distance_m` | 0 |
| qualifying rides | 0 |
| accepted segments | 0 |
| accepted distance | 0 m |

**Acceptance status: `met=false`, `blocked=true`.** Reasons recorded in
`manifest.json`: `no qualifying rides`, `no accepted segments`. This matches a
fresh SQL query: the local DB has 2 fixes on one completed ride, but that ride
has `actual_distance_m IS NULL`, and no completed ride has both actuals.
Therefore this artifact is **not sufficient to fit** and `01_` **must not
choose constants** from it. A separate owner-approved **external speed-by-grade
reference has been reconciled** (see `external_reference_plos_one_2017.md` and
`external_reference_plos_one_2017.csv` / `external_reference_fit_input.csv`,
source Chen et al. 2017, PLoS ONE, DOI `10.1371/journal.pone.0184142`). It is a
freeway-context source for a **shape-only** fallback fit (`kUp`, `kDown`), not
local measurements; the local acceptance bar below still governs the local
dataset. Regenerate on a database with completed rides carrying both actuals
and usable traces; the acceptance bar below decides local sufficiency.

The manifest's `source.import_date` is `unknown` (`import_date_known=false`)
because the DB does not store a road-network/elevation import timestamp. Pass
`-import-date YYYY-MM-DD` when the operator knows it; do not invent a date.

## Reproducing the artifact

The tool is read-only: every query is a `SELECT` in a `READ ONLY` REPEATABLE
READ transaction (`BEGIN READ ONLY` via `database/sql` `TxOptions{ReadOnly:true}`),
there is no `INSERT`/`UPDATE`/`DELETE`/DDL anywhere in `cmd/calibtool`, and no
argument can make it write to a database.

```sh
# writes segments.csv, bins.csv, manifest.json deterministically
go run ./cmd/calibtool -allow-insufficient

# explicit scoping examples
go run ./cmd/calibtool \
  -region cr-sj \
  -from 2026-01-01T00:00:00Z -to 2027-01-01T00:00:00Z \
  -import-date 2026-10-04 \
  -output-dir data/elevation_duration_calibration

# strict mode (default without -allow-insufficient): writes the artifact, then
# exits 3 when the acceptance bar is not met, so a pipeline cannot silently
# treat an insufficient dataset as fit-ready
```

Flags (defaults are recorded in `manifest.json`):

| flag | default | meaning |
| --- | --- | --- |
| `-database-url` | env `DB_*` URL | main Postgres URL (read-only) |
| `-region` | all | scope to one `routing_regions.region_id` |
| `-from` / `-to` | none | completed-ride window; `completed_at >= from` and `< to` (RFC3339 UTC) |
| `-output-dir` | `data/elevation_duration_calibration` | artifact directory |
| `-import-date` | `unknown` | provenance import date |
| `-split-seed` | `elevation-duration-calibration-v1` | fixed deterministic split seed |
| `-fit-fraction` | `0.8` | fit-split share (holdout is the remainder) |
| `-bin-width` | `0.01` | signed-grade bin width |
| `-max-grade` | `0.15` | shipped `ROUTING_MAX_GRADE` clamp and bin half-range |
| `-deadband-m` | `3.8` | shipped `ROUTING_ELEV_DEADBAND_M` |
| `-elevation-min-coverage` | `0.99` (`config.DefaultElevationMinCoverage`) | shipped coverage gate; regions below it are skipped |
| `-snap-tolerance-m` | `50` | fixed fix-to-road snap tolerance |
| `-min-speed-mps` / `-max-speed-mps` | `1` / `45` | road-speed outlier policy (beyond the tracking gates) |
| `-min-segments-per-bin` | `500` | acceptance bar per populated bin |
| `-min-distance-per-bin-m` | `100000` | acceptance bar: 100 km per populated bin |
| `-min-rides-per-split-direction-bin` | `20` | acceptance bar per split per uphill/downhill populated bin |
| `-allow-insufficient` | `false` | exit 0 even when acceptance is blocked |

Exit codes: `0` success (and acceptance met, or `-allow-insufficient`);
`1` runtime/DB/validation/IO failure; `2` flag validation failure; `3` artifact
written but acceptance bar not met. Output is staged in a sibling temp
directory and only published after schema/aggregation validation passes, so a
failed run never leaves a partial artifact. Remote `routing_datasources` are
opened read-only using `DATASOURCE_<ID>_PASSWORD` (uppercased, `-`→`_`) or
`~/.pgpass`; missing/unreadable datasources skip that region and are recorded
in `manifest.json` (`datasource_missing`, `datasource_open_failed`,
`datasource_query_failed`, `empty_graph`, `elevation_coverage_below_gate`)
rather than crashing or producing a partial write.

Determinism: rides are ordered by `rides.id`, fixes within a ride by
`recorded_at, id`, regions by `region_id`, bins by fixed bin order, and splits
by fixed hash. Timestamps are UTC fixed microsecond RFC3339 (`...000000Z`),
meters are fixed to 3 decimals, grades/speeds/time deltas to 6 decimals, and
manifest floats are rounded to 6 decimals. Two runs against the same DB and
flags must produce byte-identical files.

## Artifact files and schema

### `segments.csv` — raw per-segment table

One row per consecutive fix pair of every completed ride that has both
`actual_duration_s` and `actual_distance_m` non-NULL. Gated-out fixes are
recorded and marked excluded, never silently discarded.

Proposed plan columns first, then additive details:

| column | meaning |
| --- | --- |
| `ride_id` | rides.id |
| `region_id` | resolved owning `routing_regions.region_id` (empty when pickup is uncovered) |
| `segment_index` | 1-based consecutive fix-pair index within the ride |
| `t_start`, `t_end` | UTC wall-clock `recorded_at` of previous/current fix |
| `dt_s` | `t_end - t_start` seconds (may be `<= 0`, then gated) |
| `seg_m` | straight-line haversine metres between the two fixes |
| `matched_edge_id` | `road_network_edges_pgr.id` for matched/ambiguous rows |
| `dz_m` | signed deadband-applied elevation delta used for the grade (`EleM` target − origin along travel) |
| `grade` | `clamp(deadband(dz, DeadbandM) / edge_cost, -MaxGrade, +MaxGrade)` |
| `speed_mps` | `seg_m / dt_s` when `dt_s > 0` |
| `accepted` | `true` iff gate-passed, ride eligible, matched/ambiguous, in outlier range, and first pass on that edge for the ride |
| `exclusion` | empty when accepted; otherwise `non_increasing_timestamp`, `jitter`, `teleport`, `uncovered`, `cross_region`, `too_few_usable_fixes`, `unmatched`, `speed_outlier_low`, `speed_outlier_high`, `duplicate_edge` |
| `match_status` | `matched`, `ambiguous`, `unmatched`, or `not_evaluated` |
| `outlier_class` | `in_range`, `low_speed`, `high_speed`, or `not_evaluated` |
| `split` | `fit` or `holdout` (deterministic per `ride_id`; stored on every row) |
| `grade_bin` | fixed bin label when a grade was computed |
| `ride_eligible` | ride met completed + both actuals + ≥2 usable fixes + all gate-passed segments snapped within tolerance to the same owning region |
| `raw_dz_m` | pre-deadband signed elevation delta |
| `edge_meters` | matched edge `cost` (metres) used in `grade` |
| `alternate_edge_id` | other candidate edge id for `ambiguous` rows (the mate recorded as ambiguous) |

Accepted includes `matched` and `ambiguous` rows (ambiguous is attributed to the
winner edge of the higher-coverage share); `segments_accepted` and the bin
table include both, while `accepted_distance_matched_m` /
`accepted_distance_ambiguous_m` / `grade_matched_fraction_of_accepted_distance`
report the split. `unmatched` rows have no grade and are excluded.

### `bins.csv` — aggregated bin table

Rows are emitted for every fixed bin × split (`all`, `fit`, `holdout`):
underflow `<-MaxGrade`, 30 regular width-0.01 bins over
`[-MaxGrade, +MaxGrade]` (`[lo,hi)` labels; values at `+MaxGrade` land in the
last regular bin), and overflow `>+MaxGrade` (empty under clamping unless a
custom `-max-grade`/`-bin-width` changes the range).

| column | meaning |
| --- | --- |
| `grade_bin_lo`, `grade_bin_hi` | numeric bin bounds; empty for unbounded under/overflow |
| `segments` | accepted segment count in the bin/split |
| `distance_m` | accepted segment distance sum |
| `time_s` | accepted segment `dt_s` sum |
| `mean_speed_mps` | **distance-weighted** arithmetic mean of accepted segment speeds (`Σ seg_m·v / Σ seg_m`); empty when empty |
| `variance` | distance-weighted variance of accepted segment speeds around `mean_speed_mps` |
| `split` | `all`, `fit`, or `holdout` |
| `grade_bin` | deterministic bin label |
| `distinct_rides` | distinct accepted ride ids in the bin/split |
| `mean_grade` | distance-weighted mean accepted signed grade (fit input x_b) |
| `under_populated` | `true` if populated and below min segments or min distance for that split |

The single `aggregate_speed_mps = distance_m / time_s` is not a separate
column; `01_` may compute it from the sums, but the documented fit uses
`mean_speed_mps` (distance-weighted) as required by the distance-weighting
quality control. Sum of `split=all` populated bins equals accepted rows
(within fixed-decimal rounding).

### `manifest.json` — provenance, size, coverage, split, acceptance

Deterministic JSON containing:

- `source`: sanitized DB URL (password stripped), remote datasource list,
  region filter, time window, import date + `import_date_known`;
- `parameters`: every derivation parameter above;
- `provenance.accuracy_limits` and `provenance.bias_direction`: straight-line
  distance is a **lower bound**, sparse/throttled fixes undercount curves and
  switchbacks, wall-clock `recorded_at` includes dwell, no accuracy-radius /
  heading / per-fix elevation filter, so derived speed is **biased low**;
- `regions`: loaded/skipped regions, vertex/edge counts, elevation coverage and
  elevation source tags;
- `counts`: fresh-query-compatible totals (`ride_track_points_total`,
  `completed_rides_scoped`, `completed_rides_with_both_actuals`, ...),
  qualifying rides by split, segment/exclusion/trimmed counts and fractions,
  accepted distance/time, matched/ambiguous/unmatched distance fractions;
- `grade_coverage`: one entry per bin with distance/segment/time totals,
  `mean_speed_mps`, `variance`, `mean_grade`, `distinct_rides`, per-split and
  per-region cell coverage, `under_populated` and reasons;
- `acceptance`: bar thresholds, `met`/`blocked`, populated bins, under-populated
  bins, per-reason strings, and directional ride-count shortfalls;
- `fit_procedure`: pointer to this README and the fitting/holdout/weight rules.

## Join algorithm (exact)

1. Completed rides (`rides.status = 'completed'`) with both `actual_duration_s`
   and `actual_distance_m` non-NULL, ordered by `rides.id`; fixes ordered by
   `recorded_at, id`.
2. Ride owning region: snap the pickup pin to the nearest vertex across loaded
   regions (within the fixed `-snap-tolerance-m`), ties by `region_id`.
3. Consecutive fixes are gated with the **same** rules as
   `internal/service/ride_tracking.go` (`classifyGate`, parity-tested against
   `service.DrivenDistanceMeters`): `dt <= 0` dropped, `seg < 3.0 m` jitter
   dropped, `seg/dt > 60 m/s` teleport dropped; drops re-anchor to the current
   fix. Every dropped pair remains a row with its exclusion reason.
4. Ride qualifies only if it has ≥2 fixes, at least one gate-passing segment
   (≥2 usable fixes), and every gate-passing segment's both endpoint fixes
   snap within tolerance to the same loaded region as the pickup. Otherwise
   the gate-passed rows are recorded with `uncovered` / `cross_region` /
   `too_few_usable_fixes` and `ride_eligible=false`; cross-region/uncovered
   traces are never guessed.
5. For each gate-passed segment, endpoints are snapped by the native graph's
   grid index (`routing.Graph.NearestNode`); a stored edge connecting the two
   snapped nodes wins (`matched`, lowest edge id on parallel edges). If
   endpoints snap to different edges, each endpoint's nearest incident edge is
   found by point-to-chord distance; if they differ the segment is `ambiguous`
   and attributed to the edge with the higher chord-coverage share over a
   fixed 21-point sample along the segment chord (ties to lower edge id), with
   the other edge id in `alternate_edge_id`.
6. Grade is computed with the shipped native formula: deadband `|dz| <= 3.8 m`
   → 0, then `g = dz / edge_cost`, clamped to `[-0.15, +0.15]`. The region
   graph only loads when its elevation coverage meets the shipped 0.99 gate;
   unknown vertex elevations are filled from known neighbours exactly like the
   native repo before building `routing.Graph`.
7. Speed = `seg_m / dt_s`. Road-speed outliers outside `[1, 45] m/s` (already
   after the 60 m/s teleport gate) are **downgraded, not deleted**: recorded
   with `speed_outlier_low/high`, excluded from accepted/bins, and counted in
   `trimmed_segments` / fractions.
8. One ride contributes at most one accepted sample per matched edge: the first
   chronological in-range candidate wins; later passes on the same edge are
   recorded as `duplicate_edge`.

## Acceptance bar (reported, not extrapolated)

The dataset is sufficient to fit only if **all** hold:

- every populated grade bin (overall) has ≥ 500 accepted segments and
  ≥ 100,000 m accepted distance;
- every populated uphill bin (`bin_lo >= 0`) and downhill bin (`bin_hi <= 0`)
  has ≥ 20 distinct accepted rides in **each** split (`fit` and `holdout`).

If a bin is thin, it is reported as `under_populated` with reasons and
`acceptance.met=false`; it is never extrapolated. With the local snapshot the
bar is not met (`no qualifying rides`, `no accepted segments`) and `01_` stays
blocked.

## Fit procedure `01_` must use

This plan does not fit `v0/kUp/kDown/vFloor`; `01_` must execute the procedure
below from this artifact alone and record the fitted constants, residuals and
bootstrap intervals.

1. **Inputs.** `bins.csv` rows with `split=fit` and `segments > 0` are the fit
   observations. Per bin: `x_b = mean_grade`, `y_b = mean_speed_mps`,
   `w_b = distance_m` (metres). `segments.csv` accepted `fit` rows may be used
   to recompute bin cells for the cluster bootstrap, but no holdout row may
   influence fitting or tuning. `holdout` rows are used only for residual
   reporting.
2. **Model** (from `01_`; the local four-constant values — including local
   `v0`/`vFloor` — are fitted here from `bins.csv`):
   `v(g) = v0 / (1 + kUp·g)` for `g > 0`;
   `v(g) = v0 · (1 − kDown·|g|)` for `g < 0`;
   `v(g) = max(v(g), vFloor)`. Constraints: `v0 > 0`, `kUp >= 0`,
   `kDown >= 0`, `kDown·MaxGrade < 1`, `0 < vFloor <= v0`. Fit only on the
   observed populated `x_b` domain; do not extrapolate outside
   `[-MaxGrade, +MaxGrade]`.
3. **Objective/weights.** Distance-weighted robust least squares on speed:
   minimize `Σ_b w_b · ρ((y_b − v(x_b)) / σ_b)` where `σ_b = max(sqrt(variance_b), 0.1)`
   m/s (robust scale from the bin's own distance-weighted variance; 0.1 floor
   only prevents division by zero on single-segment bins), and Huber
   `ρ(z) = 0.5 z²` for `|z| <= 1.345`, else `1.345(|z| − 0.5·1.345)`.
   Start from a deterministic grid over `v0 ∈ {5, 7.5, …, 25}`,
   `kUp ∈ {0, 0.1, …, 1.0}`, `kDown ∈ {0, 0.05, …, min(0.95, 0.95/MaxGrade)}`,
   `vFloor ∈ {1, 2.5, 4}`, clamp `vFloor <= v0`, pick the lowest objective,
   then run IRLS/Gauss–Newton (`w_b ← w_b · min(1, 1.345/|z_b|)`) until max
   relative parameter change `< 1e-9` or 100 iterations. Every post-hoc change
   to bins, outlier policy or split requires regenerating this artifact first.
4. **Split rule.** Deterministic per `ride_id`: `bucket =
   uint64_be(sha256(split_seed + "\n" + ride_id)[0:8]) % 10000`; `fit` iff
   `bucket < round(fit_fraction · 10000)` else `holdout`. Default seed
   `elevation-duration-calibration-v1`, fraction `0.8`. Both assignments are
   stored on every segment row and in the manifest.
5. **Outlier policy.** Segment gating is step 3 above; road-speed trim is
   `[1, 45] m/s` (default, recorded in manifest); ambiguous segments are
   attributed and flagged, unmatched and duplicate-edge rows are excluded;
   trimmed fraction is reported. Bin-level Huber downweights but never deletes
   a bin; any bin excluded from fitting must be listed with its reason.
6. **Residuals/robustness.**
   - On `split=holdout` populated bins report distance-weighted RMSE and MAE
     of `mean_speed_mps − v(mean_grade)`, plus per-bin predicted duration
     `distance_m / v(mean_grade)` vs `time_s` error and signed residuals.
   - Robustness: deterministic ride-cluster bootstrap — sort accepted `fit`
     ride ids, draw `N_ride` resamples with replacement using a PRNG seeded by
     `uint64_be(sha256(split_seed + "\nbootstrap")[0:8])`, recompute fit bins
     from the resampled rides' accepted segments, refit, repeat 200 times, and
     report 2.5/97.5 percentiles for each constant and the holdout metric
     spread.
   - Sensitivity: refit excluding `ambiguous` segments and report constant
     movement; if the fit is sensitive to ambiguous share, say so.
   - Direction of bias: because segment distance is a straight-line lower
     bound, observed speed is **biased low** (most on curves/switchbacks/sparse
     fixes). The fit must record this direction and must not present fitted
     absolute speed as unbiased ground truth; no upward correction is invented
     here.
7. **Fallback when the bar is not met.** The local dataset is still blocked
   (`acceptance.met=false`), so `01_` may use the reconciled external reference
   **only** through `external_reference_plos_one_2017.md` and its fit inputs
   `external_reference_fit_input.csv` / `external_reference_plos_one_2017.csv`.
   That reference (Chen et al. 2017, PLoS ONE, DOI `10.1371/journal.pone.0184142`)
   has the same signed decimal grade convention (`dz/distance`; − downhill,
   + uphill), publishes km/h speeds converted to m/s, and records explicit
   road-class/geography/grade-domain/observation-unit limitations. Its fit
   procedure is **shape-only**: fit `kUp`/`kDown` on per-site normalized speed
   ratios `v(g)/v(0)` (grade-0 means I-5 97.73 km/h, I-90 96.96 km/h), exclude
   the outlier-dominated I-5 `+0.04` bin in the primary fit (sensitivity only),
   fix `v0` from the project’s local flat baseline (`avgSpeedMps = 11 m/s`), and
   declare `vFloor` **not identifiable** from the ±3–4% freeway domain (carry it
   as an explicit uncalibrated constraint, not a literature fit). The fit is
   valid only for `|g| <= 0.04`; beyond that the parametric form is extrapolated.
   If `01_` requires all four constants (including `vFloor` and a locally valid
   `v0`) to be empirically identified, the local acceptance bar remains
   required and `01_` stays blocked for those constants. Never present the
   literature values as local measurements. The executed fit output (constants,
   residuals, leave-one-interstate-out, outlier sensitivity and limitations) is
   recorded in `external_reference_fit_result.md` and pinned by
   `internal/routing/duration_test.go` (`TestExternalReferenceFitProvenance`).

## Implementation notes / shared seam

`cmd/calibtool` loads the same tables and constructs the same
`routing.NewGraph` used by the native repo, and mirrors two unexported helpers
from `internal/` so the tool could live under the tool-ownership boundary
without editing shared files:

- `edgeGrade` / `applyDeadband` mirror `internal/routing.weightedEdgeCost`
  (`internal/routing/elevation.go`), parity-tested against
  `routing.RouteWithWeights` in `graph_test.go`;
- node loading/fill-unknown logic mirrors
  `internal/repository/navigation_repo.go` (`loadRegionNodes`,
  `toRoutingNodes`, `fillUnknownElevation`), unit-tested in `graph_test.go`;
- `classifyGate` mirrors `internal/service/ride_tracking.go`
  (`minFixSegmentM`, `maxPlausibleSpeedMps`), parity-tested against
  `service.DrivenDistanceMeters` in `derive_test.go`.

If a later change exports a shared `routing.EdgeGrade` / graph-loader seam,
swap these mirrors for it; until then the parity tests guard against drift.
`cmd/calibtool` intentionally does not edit migrations, shared services, or
served responses.
