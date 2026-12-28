---
tag: profile
status: open
depends_on: ["landed sidebar menu scaffold (STATUS.md)", "landed Expo driver thin loop (STATUS.md)"]
---

# Driver: Profile

## Goal

Replace the `Planned` `driver-menu-item-profile` drawer row with an account profile surface.

## Scope

- Add a `profile` section under `apps/driver/src/features/profile/` reached from the sidebar
  without changing online/offline status or the active ride/offer stage.
- Read `GET /api/v1/driver/me` (name, email, phone, driver status) and allow edits through
  `PUT /api/v1/driver/me` with validation feedback from `error.message`.
- Leave vehicle/document writes out of scope (existing skip list); show a clear
  `Not provided` caption for absent fields rather than inventing values.

## Selectors

Add `driver-profile`, `driver-profile-name`, `driver-profile-email`, `driver-profile-save`,
`driver-profile-error`, and `driver-profile-saved` to `design/specs/e2e-contract.md` before
implementation. `driver-menu-open` remains visible on this stage.

## Invariants

- Online/offline toggling stays exclusively on the online screen's `driver-online-toggle`.
- Appearance control stays in the menu footer (login keeps the pre-auth control); no duplicate
  preference state in the profile form or on the online screen.
- An incoming `ride.offer` still surfaces over the current section; opening profile must not
  swallow WS events or duplicate listeners.

## Verification

```bash
npm run lint && npm run test:unit && npm run design:parity
npm run build:apps && npm test
npm run test:android   # native Windows emulator host only
```
