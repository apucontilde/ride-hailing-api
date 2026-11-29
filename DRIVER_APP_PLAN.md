# DRIVER_APP_PLAN.md — retired

This was the Flutter driver build plan (M1–M10). The Flutter tree was hard-deleted on 2026-11-28;
git history is the archive.

Current driver app state and scope:

- `driver_app_plans/STATUS.md` — landed Expo capabilities, known bugs, invariants, verification.
- `rider_app_plans/02_[expo]_background_tracking.md` — the one open stage of the now-landed
  `[expo]` chain (condensed into both domain `STATUS.md` files).
- `design/specs/design-language.md`, `design/specs/flows.md`, `design/specs/e2e-contract.md` —
  approved design gate and locked selectors.
- `apps/driver/`, `packages/` — implementation; `e2e/` — Playwright (web) and Maestro (Android).

Do not recreate Flutter-era plan files here. New driver work gets a plan in `driver_app_plans/`
following `skills/plan-management/SKILL.md`.
