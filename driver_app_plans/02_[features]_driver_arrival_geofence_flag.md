---
tag: features
depends_on: ["[features]_arrival_geofence_flag.md"]
status: open
---

# Driver: consume global arrival-geofence feature flag (stage 02)

**Chain:** API [`api_plans/[features]_arrival_geofence_flag.md`](../api_plans/[features]_arrival_geofence_flag.md)
→ this driver plan (parallel sibling: rider `01_[features]_rider_arrival_geofence_flag.md`). Wait for
the API flag contract and regenerated client before implementation.

## Goal

Make the driver arrival flow capability-aware for both flag states: read global
`GET /api/v1/version` `features.arrival_geofence.enabled`, rely on server-owned automatic arrival
when enabled, and provide an explicit honest fallback when disabled so drivers are never stranded
at `accepted`.

## Scope / behavior

- Add a pure capability resolver reading only global `features.arrival_geofence.enabled` (no region
  query/override; fail closed on missing/error/malformed response).
- When flag is **enabled**: keep current server-gated flow — driver location publishes, server
  geofence emits `driver_arrived`, driver app shows `enroute` → `arrived` and existing advisory
  near-pickup copy; never synthesize arrival locally from GPS.
- When flag is **disabled**: hide automatic-arrival/near-pickup copy; provide a flag-gated explicit
  manual arrival action in `apps/driver/src/features/trip/TripScreen.tsx` (new selector proposed in
  `design/specs/e2e-contract.md`, e.g. `driver-trip-mark-arrived`) using the existing manual
  driver status endpoint (`PUT /api/v1/driver/rides/:id/status`, body `{status:"driver_arrived"}`)
  when API policy permits; then existing `Start trip` flow continues. On API error/409 converge to
  authoritative ride state, no optimistic stage jump, no stale offer/trip resurrection.
- Extend driver API client `setRideStatus` type/argument to support the fallback transition as
  required; update `apps/driver/src/core/stage.ts` guards/tests and any receipt/history copy that
  assumes automatic arrival. Do not violate the invariant that server owns status; the fallback is
  an explicit user action only when capability is off.
- Update `design/specs/e2e-contract.md` before selectors, plus tests (`apps/driver/test/*`),
  Storybook/visual baselines if new UI state, and docs/guide.

## Acceptance / verification

- Flag-enabled behavior is unchanged and server-owned; flag-disabled path shows manual fallback,
  reaches `driver_arrived`/`in_progress` honestly through the API, and converges on errors/races.
- No local GPS-to-arrival synthesis; no stale ride/offer resurrection; capability read is global
  only and fails closed.
- `npm run lint`, `npm run test:unit`, `npm run design:parity`, `npm run visual:baselines` (if UI
  changes), `npm run build:apps`, `npm run api:check`; native Android Maestro gates where applicable
  per `AGENTS.md` fact 1.
