---
tag: routing
depends_on:
  - "landed API [routing] waypoint route (api_plans/STATUS.md)"
  - "landed API [rides] pending stop progress (api_plans/STATUS.md)"
  - "landed shared route/framing + stop-selector helpers (../rider_app_plans/STATUS.md)"
status: open
---

# Driver: post-accept stop route — remaining verification (partial)

> **Stage 01 of the driver `routing` chain — PARTIAL.** The implementation landed and is
> condensed in `driver_app_plans/STATUS.md` → Landed `[routing]`: typed stops/failed-load
> honesty, `in_progress` ordered stop rows (`driver-trip-stops` / `driver-trip-stop-<sequence>`)
> plus pending-stop map markers, `Pass next stop` (`driver-trip-pass-stop`) with required
> `Idempotency-Key`, single `POST /navigation/route` waypoint routing/ETA honesty, shared
> `@poc/mapkit` selectors/framing, selectors/flows contract and Playwright driver-core coverage
> (`e2e/specs/driver-core.spec.ts`). All API prerequisites and the shared package exports landed;
> owner-locked `01_` label retained (recorded in `STATUS.md`).

## Remaining work

- Run `npm run test:android` on the native Windows host (`Pixel_6_API_33` + Maestro) against
  the updated `e2e/maestro/driver-core.yaml` (multi-stop accept → `in_progress` rows/markers,
  pass-stops, completion).
- Visual baselines for the new `DriverTripStates` `InProgressWithStops` composition are captured
  in the worktree (`packages/ui/baselines/compositions-drivertripstates/in-progress-with-stops/{rider,driver}-{light,dark}.png`)
  and their `packages/ui/baselines/manifest.json` entries match the file SHA-256 hashes (verified
  across the manifest); commit them with the change and confirm `npm run visual:baselines` /
  `npm run design:parity` on the final tree. (`DriverVehicleStates` baselines/manifest entries
  belong to landed `[vehicles]`, not this stage.)
- Final adversarial landing review; then delete this plan file and remove its Open-plans row.

## Verification

- `npm run verify`, `npm run test:unit`, `npm run lint`, `npm run design:parity`,
  `npm run visual:baselines`, `npm run api:check`; Android Maestro on native Windows host.
