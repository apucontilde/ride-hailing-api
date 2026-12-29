---
tag: consistency
depends_on: ["landed optimistic concurrency/version contract (api_plans/STATUS.md [consistency])"]
status: open
---

# Rider: adopt API optimistic concurrency (versions)

## Goal

Stop silent last-write-wins overwrites on mutable rider state. Every versioned write carries the
last server `version` the rider actually loaded, stale `409 CONFLICT` responses refresh the
authoritative entity and require an explicit retry with the new version, and the UI never loops
blindly or claims success before the API confirms it.

## Backend contract (landed)

- Rider profile (`GET /api/v1/rider/me`, `PUT /api/v1/rider/me`,
  `PUT /api/v1/rider/me/status`) returns `rider.version` and accepts `expected_version` in the
  body, `X-Expected-Version`, `If-Match` (`"3"`, `W/"3"`, `version="3"`, `*`) or the
  `expected_version` query parameter. A successful write returns the new `version` in the body
  and in `X-Entity-Version` (omitted when `0`).
- Preferences (`GET/PUT /api/v1/rider/me/preferences`) return `version` (omitted until the first
  save). The PUT body is the opaque preferences object itself, so the expectation must travel as
  `X-Expected-Version` or `If-Match` (or query), never inside the preferences JSON.
- Destination (`PUT /api/v1/rides/:id/destination`) accepts optional `expected_version` and returns
  the updated `ride.version` (also in `X-Entity-Version`). A stale value or a ride that can no
  longer change answers `409 CONFLICT`.
- Ride payment-method change (`PUT /api/v1/rides/:id/payment`) accepts optional
  `expected_version`; the response is `200 { "ride": { ... } }` with the new `ride.version` (and
  `X-Entity-Version`). Stale version or locked/paid/closed ride answers `409 CONFLICT`.
- `version` is additive on ride JSON (including history/current/detail responses) and starts at
  `1`; successful guarded mutations bump it. `X-Entity-Version` is a convenience mirror; use the
  response body as the source of truth.
- `409 CONFLICT` is contextual, not a version-only code: state conflicts (closed ride, active
  payment attempt, etc.) and stale-version conflicts share the status. Preserve the server's
  public message verbatim and distinguish conflicts by the operation/entity being edited.

## Implementation scope

### API facade and pure helpers

- `apps/rider/src/services/api.ts`: add optional `expectedVersion` arguments to
  `updateProfile`, `updatePreferences`, `changeDestination` and
  `updateRidePaymentMethod`; send `expected_version` in the body for profile/destination/payment
  (or `X-Expected-Version` when the body shape does not have the field) and
  `X-Expected-Version` for preferences. Keep generated types as the only request/response
  contract; do not hand-edit generated files.
- Add pure version helpers in the relevant feature modules (profile/preferences/ride payments/
  destination): parse a non-negative integer `version`, build expectations only from a loaded
  version, update local version only from a confirmed response, and classify a stale conflict for
  a given operation without swallowing unrelated `409`s.
- Keep an operation-scoped in-flight guard and request generation so a late 409/200 cannot
  overwrite a newer edit or resurrect an exited ride.

### Screens

- **Profile** (`apps/rider/src/features/profile/ProfileScreen.tsx`): store `profile.version` from
  `GET /rider/me`; send it on save; on success apply the returned fields + new version; on stale
  `409` show the API message verbatim, preserve the unsaved draft, offer an explicit refresh
  (re-read profile + replacement version), and never auto-resubmit. Keep existing double-submit
  and stale-response guards.
- **Preferences** (`apps/rider/src/features/profile/PreferencesSection.tsx`): track the response
  `version` (including `0/undefined` before first save); send it as `X-Expected-Version` after a
  load; on stale `409` keep the draft visible, offer reload of the server object + version, and
  require explicit save again. First save with no version omits the header.
- **Destination change** (`apps/rider/src/features/ride` / `App.tsx` destination flow): pass the
  current ride version with `PUT /rides/:id/destination`; on success update ride + version from
  the response; on stale `409` re-read the current ride, update authoritative destination/stops/
  route state, and require an explicit retry against the new version (never silently re-issue the
  same change).
- **Ride payment method** (`apps/rider/src/features/payments/*`): pass the current ride version
  on `PUT /rides/:id/payment`; on success merge payment fields + version from the response; on
  stale `409` refresh the ride/current ride state and keep the chooser open with the API message
  and explicit retry. `POST /rides/:id/payment/attempts` retains its own idempotency/CAS behavior;
  update the ride version from its response but do not invent an expected_version field for it.
- Preserve existing selectors and add only explicit conflict/refresh states if new UI is
  introduced (update `design/specs/e2e-contract.md` first; review Storybook/visual baselines if
  composed states change).

## Tests / verification

- Pure unit tests for version parsing, request-building (body vs header vs no-version first
  save), confirmed-version updates, stale 409 classification, refresh-without-auto-retry, and
  ignoring stale responses.
- Screen/unit tests covering profile save conflict, preferences first save/stale conflict,
  destination conflict convergence, payment-method conflict, double-tap guards, and preserving
  drafts/selection.
- Update `apps/rider/test/*` and any shared test-kit fixtures/mocks that return rider profile,
  preferences, or ride responses so `version` is present and assertions cover versions.
- `npm run lint`, `npm run test:unit`, `npm run design:parity`, `npm run visual:baselines`
  (only if compositions change), `npm run build:apps`, `npm run api:check`.
