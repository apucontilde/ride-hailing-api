---
tag: offer
depends_on: ["landed API [offer] WS ride.offer snapshot (api_plans/STATUS.md)"]
status: open
---

# Driver: ride offer card from the WS snapshot — remaining verification (partial)

> **Stage 01 of the `offer` chain — PARTIAL.** The driver UI landed and is condensed in
> `driver_app_plans/STATUS.md` → Landed `[offer]`: privacy-safe `ride.offer` snapshot parsing
> (server expiry/countdown, coarse area labels, distances, pickup/trip ETAs, stops chip, server
> minor-unit estimated earnings), pending-offer `getRideById` fallback removed, absent rows
> collapse with a loading skeleton and no unavailable placeholders, explicit Dismiss on expiry,
> role-agnostic `OfferCard` + stories/baselines, selectors/flow contract, unit/UI tests and
> fixture-driven Playwright coverage. The API WS snapshot landed (`api_plans/STATUS.md`
> `[offer]`) and `cmd/e2eserver` runs the real router/dispatch wiring; owner-locked `01_` label
> retained (recorded in `STATUS.md`). Offer-card visual baselines are captured in the worktree
> with matching manifest SHA-256 hashes (untracked, to commit).

## Remaining work

- Run `npm run test:android` on the native Windows host (`Pixel_6_API_33` + Maestro) for the
  driver offer flow after the selector/copy changes; confirm the final-tree visual gates
  (`npm run visual:baselines` / `npm run design:parity`) and commit the captured offer baselines.
- Confirm live-server snapshot scenarios without fixture overrides where useful (fixture
  scenarios `offer-snapshot` / `offer-missing` / `unknown-eta` currently rewrite only the live
  `ride.offer` payload over the real socket; dispatch/auth/rides remain live).
- Final adversarial landing review; then delete this plan file and remove its Open-plans row.

## Verification

- `npm run test:unit`, `npm run lint`, `npm run visual:baselines`, `npm run design:parity`,
  `npm run verify`; Android Maestro on native Windows host.
