---
tag: profile
status: open
depends_on: ["landed sidebar menu scaffold (STATUS.md)", "landed Expo rider thin loop (STATUS.md)"]
---

# Rider: Profile

## Goal

Replace the `Planned` `rider-menu-item-profile` drawer row with an account profile surface.

## Scope

- Add a `profile` stage to `apps/rider/src/features/ride/state.ts` and a `ProfileScreen` under
  `apps/rider/src/features/profile/`; mount it from `apps/rider/App.tsx` via the menu.
- Read profile fields from `GET /api/v1/rider/me` (name, email, phone, role); show the API
  values or an explicit `Not provided` caption for absent fields.
- Edit allowed fields with `PUT /api/v1/rider/me` using `TextField` + `Button` primitives, with
  validation errors rendered from `error.message` and a success announcement.
- Keep appearance selection in the shared menu footer / existing control; do not duplicate a
  second appearance preference surface inside the profile form.
- The old Home `Appearance` placeholder (`rider-profile-settings`) has been removed; profile is
  reached from the sidebar menu rather than as a fake shortcut on the request screen.
- Defer any preference fields to `[preferences]_rider_preferences.md`; do not invent them here.

## Selectors

Add `rider-profile`, `rider-profile-name`, `rider-profile-email`, `rider-profile-save`,
`rider-profile-error`, and `rider-profile-saved` to `design/specs/e2e-contract.md` before
implementation. `rider-menu-open` remains visible on this stage.

## Invariants

- No role escalation or client-side role toggle; the API owns the account role.
- Navigation to profile never clears an active ride or interrupts location ping on
  `matching`/`trip`; opening it during an active ride shows profile over the current state and
  returns to that state on Close/Back.
- Errors are public `error.message` values verbatim; no `err.Error()` leaks.

## Verification

```bash
npm run lint && npm run test:unit && npm run design:parity
npm run build:apps && npm test
npm run test:android   # native Windows emulator host only
```
