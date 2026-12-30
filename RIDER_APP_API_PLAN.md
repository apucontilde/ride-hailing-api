# RIDER_APP_API_PLAN.md — retired

This was the Flutter rider build plan. The Flutter tree was hard-deleted on 2026-11-28; git
history is the archive.

Current rider app state and scope:

- `rider_app_plans/STATUS.md` — landed Expo capabilities, known bugs, invariants, verification.
- `driver_app_plans/STATUS.md` `[expo]` — driver background tracking on Android is landed; the
  historical `rider_app_plans/02_[expo]_background_tracking.md` stage was condensed and deleted
  (git history is the archive).
- `design/specs/design-language.md`, `design/specs/flows.md`, `design/specs/e2e-contract.md` —
  approved design gate and locked selectors.
- `apps/rider/`, `packages/` — implementation; `e2e/` — Playwright (web) and Maestro (Android).

Do not recreate Flutter-era plan files here. New rider work gets a plan in `rider_app_plans/`
following `skills/plan-management/SKILL.md`.
