---
tag: features
depends_on: ["[features]_arrival_geofence_flag.md"]
status: open
---

# Rider: consume global arrival-geofence feature flag (stage 01)

**Chain:** API [`api_plans/[features]_arrival_geofence_flag.md`](../api_plans/[features]_arrival_geofence_flag.md)
→ this rider plan. Wait for the API flag contract and regenerated client before implementation.

## Goal

Make rider arrival experience explicitly capability-aware: read global
`GET /api/v1/version` `features.arrival_geofence.enabled`, fail closed when capability is missing/
disabled/malformed, and avoid advertising/presenting automatic arrival behavior that the server is
not running.

## Scope / behavior

- Add a pure capability resolver (e.g. in `apps/rider/src/features/ride/` or existing version
  capability helper) reading only `features.arrival_geofence.enabled`; no region query/field and
  no per-region fallback. Cache/fetch through existing `RiderApi.version()`/`GET /api/v1/version`
  pattern used by tips/promotions; fail closed on error.
- Where rider UI/copy references automatic “driver arrived” proximity behavior, gate
  arrival-specific affordances/copy on the flag; still render authoritative server ride statuses
  (`driver_arrived` state handling remains status-driven and must not invent arrival locally).
  When flag is disabled, ride flow remains functional with explicit server/manual status updates
  and honest copy; never synthesize `driver_arrived` from location.
- Update `apps/rider/src/services/api.ts` if a convenience capability helper is needed, tests
  (`apps/rider/test/*`), and guide references. Preserve existing `eta_seconds === 300` unknown
  semantics and active-ride stage guards; no ride state regression.
- Add/adjust selectors only if new UI states are introduced; update
  `design/specs/e2e-contract.md` first and Storybook/visual baselines intentionally.

## Acceptance / verification

- Rider reads only global `features.arrival_geofence.enabled`; missing/off flag hides/gates
  arrival-specific UI and never causes client-side arrival synthesis; server statuses still drive
  stages, including `driver_arrived` when geofence is enabled.
- `npm run lint`, `npm run test:unit`, `npm run design:parity`, `npm run visual:baselines` (if UI
  changes), `npm run build:apps`, and `npm run api:check` pass.
