---
tag: elevation
depends_on: ["[elevation]_duration_calibration_data.md"]
status: open
---

# Grade-aware `total_duration_s` (Item B of the retired duration/API-surface plan)

> **`01_` — dependent stage of the elevation-duration chain.** It `depends_on` the **open** chain
> head `[elevation]_duration_calibration_data.md`, which is exactly what earns the `NN_` prefix
> (`skills/plan-management/SKILL.md`). The head produces the per-segment grade-vs-speed
> dataset; **this** plan fits and ships `v(g)`. It replaces Item B of
> `01_[elevation]_duration_and_api_surface.md`, whose Item A (additive response fields) **landed**
> and which has been deleted as a landed plan. Item C is split out as the unnumbered
> `[elevation]_pgrouting_parity.md`.

**Status: PARTIAL — external shape-only fallback implemented and verified (2026-12-29).**
The owner-approved reconciled external reference (`external_reference_plos_one_2017.md` /
`external_reference_fit_input.csv`) has been fitted per its documented procedure and the
native routing `Path.DurationS` / `RouteResult.DurationS` / service duration / fare time
component are implemented; exact constants, residuals, leave-one-interstate-out, outlier
sensitivity and limitations are recorded in
`data/elevation_duration_calibration/external_reference_fit_result.md`; the shipped constants
are pinned by `internal/routing/duration_test.go` (`TestExternalReferenceFitProvenance`).
Shipped shape: uphill `kUp=2.328526650445`;
`kDown=0` boundary (the documented `1−kDown·|g|` downhill branch with `kDown>=0` cannot
represent the source's downhill ratios >1 — owner reconciliation needed); `v0=11 m/s` fixed
local flat baseline; `vFloor=2.5 m/s` explicitly uncalibrated; valid `|g|<=0.04` (beyond is
parametric extrapolation, clamped at `MaxGrade=0.15`). Remaining open work: local completed-ride
dataset meeting the acceptance bar for a full four-constant calibration (local `vFloor`/`v0`)
and an owner decision on the downhill branch form.

**Landed portion (condensed in `api_plans/STATUS.md` → Landed `[elevation]`):** the external
shape-only fallback model (`internal/routing/duration.go`, `internal/routing/routing.go`,
`internal/routing/elevation.go`), last-row `RouteResult.DurationS`
(`internal/repository/navigation_repo.go`), service supplied-duration/fallback split
(`internal/service/navigation.go` `routeInfo`, `avgSpeedMps = routing.DurationModelV0Mps`),
fare time component consuming the duration (`internal/service/fare.go`), explicit mock
`DurationS=454` (`tests/testutil/mock_navigation_repo.go`), fit/unit tests
(`internal/routing/duration_test.go`, `internal/repository/navigation_duration_test.go`,
`internal/service/navigation_duration_test.go`), guide/face docs, and the external-reference
artifact + executed fit result. This file covers only the **remaining** open work above.

**User decision (recorded):** the duration model is its own plan and **calibration comes first**:
fit a speed-vs-grade curve against real drive times *before* choosing constants. **The time fare
follows the new duration** — quotes change, and that is accepted, not a regression to avoid.

## Goal

Replace the flat `total_duration_s = total_distance / 11` with a grade-aware duration derived
from a speed-vs-grade model, on the native engine. Distance stays true meters (series invariant);
only the time component changes. The external shape-only fallback in `STATUS.md` is shipped;
this plan stays open until the local four-constant calibration replaces its provisional
inputs and the downhill branch form is owner-reconciled.

## The model

In the same per-edge walk that already produces `Meters` / `Cost` / `AscentM` / `DescentM`,
accumulate a per-edge time from the signed grade `g = dz / meters` (deadbanded and clamped to
`MaxGrade` identically to the search cost):

```
v(g) = v0 / (1 + kUp·g)          for g > 0   (uphill slows)
v(g) = v0 · (1 − kDown·|g|)      for g < 0   (downhill speeds up, bounded)
v(g) = max(v(g), vFloor)
DurationS += meters / v(g)
```

Currently shipped (external shape-only fallback, see `STATUS.md`):

| constant | shipped | status |
|---|---|---|
| `v0` | 11 m/s (fixed local flat baseline) | local `v0` not yet fitted |
| `kUp` | 2.328526650445 | external shape-only fit (primary rows, outlier excluded) |
| `kDown` | 0.0 (boundary; downhill flat at `v0`) | documented branch cannot represent source >1 ratios; owner reconciliation needed |
| `vFloor` | 2.5 m/s (~9 km/h) | explicitly uncalibrated/non-fitted; not identifiable from ±4% source |
| valid domain | `|g| <= 0.04` | beyond is parametric extrapolation up to `MaxGrade=0.15` |

The local calibration path will fit all four constants (`v0`, `kUp`, `kDown`, `vFloor`) from
local `bins.csv` per the chain head's documented procedure; the downhill branch form is an
open owner decision (the current `1−kDown·|g|` with `kDown >= 0` forces `kDown=0` given the
source's downhill speed-up). Any replacement constants must remain grounded in a recorded
fit artifact, not tuned by eye.

## Remaining calibration prerequisite

The local trace exists but no completed ride in the local DB has both actuals and usable
trace fixes; the local artifact's `acceptance.met=false`
(`data/elevation_duration_calibration/README.md`, `manifest.json`). The chain head
`[elevation]_duration_calibration_data.md` remains open until a local dataset meets its
acceptance bar (or another owner-approved reconciled source with better local identifiability
lands). Until then:
- the local `v0`/`vFloor` are not empirically identified and the external freeway shape is a
  documented fallback only;
- the four-constant fit and the downhill branch decision stay open here.

## Remaining sequence (when the local dataset meets the bar)

1. Read the regenerated local calibration artifact (`bins.csv`, `manifest.json`, schema/fit
   procedure) from `[elevation]_duration_calibration_data.md`; do not re-derive data here.
2. Execute the documented local four-constant fit; record fitted constants, residuals,
   held-out metrics and bootstrap intervals; reconcile with or replace the shipped external
   shape-only constants.
3. Resolve the owner decision on the downhill branch form; if changed, update the external and
   local fit procedures and re-fit rather than patching constants by hand.
4. Update the shipped model in `internal/routing/duration.go` and re-run the suite (including
   any `454` assertions whose meaning moves); update the pinning provenance test and evidence.
5. Update fare expectations as needed (quote change is intended) and record verification in
   `STATUS.md` via the standard landing lifecycle.

## Remaining verification

- Local fit artifact provenance/pinning (constants, residuals, bootstrap/holdout) and
  `make test` / `go vet ./...` / `make lint` green.
- A live curl showing `total_duration_s` differs from `distance/11` on a hilly pair and equals
  the fitted curve; the flat fallback still holds when the repo supplies no duration
  (elevation off/missing, estimate, pgRouting, legacy doubles); distance stays true meters.
- `FareService` estimate tests updated for the new time component; booked-fare snapshot still
  carried unchanged through completion (`internal/service/ride.go`).
- `gofmt -w` + `go vet ./...`; `make lint` clean.
