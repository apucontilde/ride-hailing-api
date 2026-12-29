---
tag: consistency
depends_on: ["landed optimistic concurrency/version contract (api_plans/STATUS.md [consistency])"]
status: open
---

# Driver: adopt API optimistic concurrency (versions)

## Goal

Stop silent last-write-wins overwrites on mutable driver state. Profile and availability writes
carry the last server `version`, stale `409 CONFLICT` responses refresh authoritative state before
an explicit retry, and ride status requests preserve the existing server-authoritative stage
machine without sending unsupported fields.

## Backend contract (landed)

- Driver profile (`GET /api/v1/driver/me`, `PUT /api/v1/driver/me`) returns `driver.version` and
  accepts optional `expected_version` in the body, `X-Expected-Version`, `If-Match` (`"3"`,
  `W/"3"`, `version="3"`, `*`) or the `expected_version` query parameter. A successful write
  returns the new `version` in the body and `X-Entity-Version` (omitted when `0`).
- Driver availability/status (`PUT /api/v1/driver/me/status`) accepts the same optional
  expectation forms and returns the updated `driver.version`; stale writes return
  `409 CONFLICT` with the public refresh-and-retry message.
- Ride status transitions (`PUT /api/v1/driver/rides/:id/status`) do **not** accept an
  `expected_version` field today. Ride JSON carries additive `version` (bumped by guarded
  transitions); status CAS races still surface as `409`/`400` according to the existing state
  machine. Do not send an invented field; update local ride version from confirmed responses.
- `409 CONFLICT` is contextual: state conflicts (ride already changed/closed, accept race) and
  stale profile/status versions share the status. Preserve the API public message verbatim.

## Implementation scope

### API facade and pure helpers

- `apps/driver/src/api/client.ts`: add optional `expectedVersion` arguments to
  `updateDriverProfile` and `setOnline`; send `expected_version` in the body (profile/status
  request schemas support it) and/or `X-Expected-Version` consistently. Keep generated types as
  the only wire contract; no hand-edited generated output.
- Add pure helpers in `apps/driver/src/core/profile.ts` / feature modules for parsing a
  non-negative integer `version`, carrying it through profile load/save, and classifying stale
  conflicts per operation. Do not treat every 409 as a stale version.
- Preserve request-generation/unmount guards and existing online-socket/location behavior.

### Screens and app state

- **Profile** (`apps/driver/src/features/profile/ProfileScreen.tsx`): store `driver.version` from
  `GET /driver/me`; send it on save; apply returned fields + new version on success; on stale
  `409` show the server message verbatim, keep the draft, offer explicit refresh (re-read profile
  + version), and never auto-retry. Preserve the existing double-submit guard.
- **Online/offline toggle** (`apps/driver/App.tsx` / `apps/driver/src/features/online/*`): track
  the current driver version from login/profile/status responses; include it on
  `PUT /driver/me/status`. On stale `409`, re-read `GET /driver/me`, converge `online` to the
  authoritative status, show the API error, and require an explicit user retry; never show
  optimistic online state that the server rejected. Preserve background location arm/disarm and
  socket behavior.
- **Ride stages** (`apps/driver/src/features/trip/*`, `App.tsx`): update local ride `version`
  from authoritative `GET`/`PUT`/WS responses where present; keep stage transitions guarded by
  ride-id/generation and server status. On status `409`/`400`, converge from `GET
  /driver/rides/current` without optimistic stage jumps or resurrecting exited rides. Do not send
  `expected_version` to the status endpoint.
- Preserve existing selectors and add conflict/refresh selectors only if new UI is introduced
  (update `design/specs/e2e-contract.md` first; review Storybook/visual baselines if composed
  states change).

## Tests / verification

- Pure unit tests for version parsing, profile/status request shaping, stale-409 classification,
  refresh-without-auto-retry, and ignoring late responses.
- Screen/unit tests covering profile save conflict, online/offline stale conflict convergence
  (including background tracking not left armed on rejection), ride status conflict convergence,
  and double-submit guards.
- Update `apps/driver/test/*` and shared test-kit fixtures/mocks returning driver profile/status
  responses so `version` is present and assertions cover it.
- `npm run lint`, `npm run test:unit`, `npm run design:parity`, `npm run visual:baselines`
  (only if compositions change), `npm run build:apps`, `npm run api:check`; Android Maestro gates
  remain Windows-host only per `AGENTS.md` fact 1.
