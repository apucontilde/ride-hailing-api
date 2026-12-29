---
tag: push
depends_on: ["landed push pipeline + device-token seam (api_plans/STATUS.md [push])"]
status: open
---

# Driver: push notification device registration

## Goal

Give the driver app the same real device-token lifecycle the rider app has: acquire the native
push token, register/unregister through the canonical generated client, and handle permission,
unsupported-platform, and network failure honestly without blocking ride or location flows.
Actual provider credentials/delivery remain the deferred server plan
`api_plans/[push]_production_provider.md`.

## Backend contract (landed)

- `POST /api/v1/device-tokens` (Bearer auth, body `{ "token": string, "platform":
  "ios" | "android" | "web" }`) upserts/reassigns a globally-unique device token to the caller;
  one install token moves to the account that registered it last.
- `DELETE /api/v1/device-tokens/:token` deactivates the caller's own token; idempotent.
- Legacy `/api/v1/devices*` aliases are removed (404); only canonical `/device-tokens` routes
  exist. Push delivery is best-effort/void and only applies to backgrounded clients; no
  provider credentials are configured in this harness, so delivery is log-and-continue until the
  deferred provider plan lands.
- The API exposes `/device-tokens` in the generated OpenAPI client; the driver app must not
  hand-write HTTP calls.

## Implementation scope

- Add a pure driver push registration module/adapters following the existing rider pattern
  (`apps/rider/src/services/push*.ts`), with role-safe storage/state and no fake tokens:
  - native adapter: permission prompt/check + `expo-notifications` device push token acquisition
    (project/EAS-free local config as supported by the workspace; actual provider delivery stays
    inert without credentials);
  - web adapter: explicit unsupported/no-op outcome (never fabricate a web token);
  - pure `registerPushDevice`/`unregisterPushDevice` helpers returning explicit
    `idle/registering/registered/denied/unsupported/failed`-style states, rejecting empty tokens
    and rendering API public messages verbatim.
- Extend `apps/driver/src/api/client.ts` with `registerDevice`/`unregisterDevice` operations using
  generated types/canonical paths; keep generated files untouched.
- Wire into `apps/driver/App.tsx` lifecycle: after login/restore attempt registration
  best-effort when authenticated; retry/re-register idempotently on app foreground or token
  refresh only when appropriate; before sign-out clear state, best-effort unregister the known
  token even if the request fails; clear local token state on account switch; never block login,
  offer, trip, or background location actions on registration failure.
- Preserve existing driver background-location foreground-service notification permission
  handling; do not conflate the ongoing-service notification with push token registration, and
  do not request permissions on every render.
- Surface only non-blocking status/error where a driver settings/profile surface already exists,
  or keep failure audit-only consistent with rider; no new fake “notifications enabled” claim
  when permission/token/API failed.

## Tests / verification

- Unit tests for pure registration/unregistration state transitions, empty token rejection,
  permission denied/unsupported/failure, API failure message verbatim, sign-out unregister
  best-effort failure still clearing local session, no fake token; mock adapters/API generated
  contract.
- App wiring tests for login/restore registration, no duplicate in-flight registration,
  sign-out cleanup, and no blocking/regression of online/location/ride flows.
- `npm run lint`, `npm run test:unit`, `npm run design:parity`, `npm run visual:baselines`
  (only if UI changes), `npm run build:apps`, `npm run api:check`; Android Maestro gates remain
  Windows-host only per `AGENTS.md` fact 1.
