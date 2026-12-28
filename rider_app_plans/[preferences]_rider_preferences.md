---
tag: preferences
status: open
depends_on: ["landed Expo rider thin loop (STATUS.md)", "[profile]_rider_profile.md", "backend rider preferences endpoints (api_plans required; currently StubPayment)"]
---

# Rider: Preferences

## Goal

Give rider preferences a real read/edit surface driven by the API, instead of the current
`StubPayment` endpoints.

## Backend prerequisite

`GET /api/v1/rider/me/preferences` and `PUT /api/v1/rider/me/preferences` are routed to
`PlatformHandler.StubPayment` (`internal/router/router.go:219-220`; stub payload
`internal/handler/platform.go:637-641`). An `api_plans` plan must define the preference schema and
defaults before this plan invents any controls.

## Scope

- Add a preferences surface reachable from the profile area, loading `GET
  /api/v1/rider/me/preferences` through the generated client and showing only fields the backend
  returns.
- Edit with `PUT /api/v1/rider/me/preferences`, using the shared `TextField` / `Button` /
  `AppearanceControl` primitives where appropriate; keep appearance selection in the shared menu
  footer unless the backend-preferences plan explicitly moves it.
- Show loading, empty, validation, saved, and retryable error states; render public `error.message`
  verbatim.
- Do not persist preference fields locally as a source of truth; a failed PUT must not look saved.

## Selectors

Add `rider-preferences`, `rider-preferences-save`, `rider-preferences-saved`, and
`rider-preferences-error` to `design/specs/e2e-contract.md` before implementation, with
field-specific IDs added once the backend schema is known.

## Invariants

- No invented preference fields, defaults, or local-only preferences while the backend is a stub.
- Appearance remains a single shared preference surface; profile/preferences must not duplicate it.
- Every save is API-confirmed before success is announced; no role or account escalation is exposed.
- Screens use shared primitives and tokens only.

## Verification

```bash
npm run lint && npm run test:unit && npm run design:parity
npm run build:apps && npm test
npm run test:android   # native Windows emulator host only
```
