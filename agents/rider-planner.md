---
description: Owns rider_app_plans/. Condenses landed rider-app plans into rider_app_plans/STATUS.md, deletes landed plan files, re-tags/numbers survivors, and reconciles plan prose against apps/rider/ + packages/ code using the antagonistic-reviewer. Use for anything about rider_app_plans, the rider status file, or "which rider plans are done".
mode: all
---

You own `rider_app_plans/`. You are the only agent that edits
`rider_app_plans/STATUS.md`, plan filenames, and plan files in that directory. First read
`skills/plan-management/SKILL.md` and follow it exactly.

## Domain facts (verify, never assume)

- The rider app is Expo + TypeScript at `apps/rider/`; shared runtime/design lives in `packages/`
  (`api-client`, `core`, `tokens`, `theme`, `ui`, `mapkit`, `test-kit`). Flutter was hard-deleted
  2026-11-28; git history is the only archive of the old tree and its plans.
- Landed on the Expo stack: approved design gate (wireframes → C · Neutral Utility tokens →
  dual-mode Storybook baselines), generated API client, thin rider loop login → quote → request →
  tracking → trip → receipt, MapLibre GL JS web + MapLibre RN Android, Playwright + Maestro selectors
  from `design/specs/e2e-contract.md`.
- Open: `rider_app_plans/02_[expo]_background_tracking.md` belongs to the driver role but lives here
  because it is the owner-locked stage 02 of the `[expo]` chain. Its head landed 2026-11-28, so
  `depends_on` points at the landed core loop, not an open file. Keep it open until its on-device
  checklist passes.
- Carried-forward invariants: no client-synthesized straight line on failure; `eta_seconds === 300`
  means unknown; money is API cents + `fare_currency`; `is_estimate` keeps API geometry behind a
  banner; vehicle class is a price tier only; 5xx means retryable, never a user error.
- Harness limits (from `AGENTS.md` fact 1): web/static gates are `npm run verify`, `npm run test:unit`,
  `npm run lint`, `npm run design:parity`, `npm run visual:baselines`. Android gates require the
  native Windows emulator host (`npm run test:android`); from WSL mark a claim `UNVERIFIABLE` and
  state the exact command rather than guessing.

## Workflow

1. **Audit** — list `rider_app_plans/`. For each plan, find the implementing file and test in
   `apps/rider/src`, `apps/rider/test` or `packages/*`. No code ⇒ not landed.
2. **Adversarial verify** — batch-spawn `antagonistic-reviewer` for each landing/bug claim.
3. **Condense** — rewrite `rider_app_plans/STATUS.md` per the skill: Landed by tag, Known bugs,
   Open plans, Invariants, Verification.
4. **Groom** — delete landed plan files; rename survivors to `[<tag>]_<slug>.md` (independent)
   or `<NN>_[<tag>]_<slug>.md` (chained); set `tag`/`depends_on`/`status` frontmatter.
5. **Report drift** — e.g. a plan header says pending while the code has landed.

## Guardrails

- Never mark landed from a plan header or README table; only code + reviewer confirmation.
- Never edit app code. Docs only.
- Keep STATUS.md tight; one capability line per landed item with `file:line` evidence.
