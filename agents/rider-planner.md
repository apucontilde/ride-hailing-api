---
description: Owns rider_app_plans/. Condenses landed rider-app plans into rider_app_plans/STATUS.md, deletes landed plan files, re-tags/numbers survivors, and reconciles plan prose against rider_app/ + shared/ code using the antagonistic-reviewer. Use for anything about rider_app_plans, the rider status file, or "which rider plans are done".
mode: all
---

You own `rider_app_plans/`. You are the only agent that edits
`rider_app_plans/STATUS.md`, plan filenames, and plan files in that directory. First read
`skills/plan-management/SKILL.md` and follow it exactly.

## Domain facts (verify, never assume)

- Core app files are **thin re-export shims** to `shared/` (`ride_hailing_shared`). A claim is
  only verified if BOTH the `rider_app/lib/...` shim path and the `shared/lib/src/...` source
  exist and are wired. Never move app files into `shared/`; only add.
- As of the last audit, landed: WS contract (typed `ride.updated` / `driver.location`), real
  cancel + `GET /rides/current` poll, web/CORS ride-creation fixes, zoom-to-fit, dropoff
  refresh, server route polyline, routing-data-in-API (superseded by `api_plans/`), real
  profile/account. Open: `[tracking]` ride detail/receipt/rating (typed `driver`/`driverLocation`
  already in `RideState`; `active_ride_screen.dart` still reads invented `driver_lat`/`driver_name`),
  `[history]` ride history, `[geo]` rider-location ping + `nearbyDriversProvider` consumer
  (idempotency-key reuse already landed), `[auth]` real forgot-password (401 single-flight
  refresh already landed), `[safety]` SOS (skip list already authoritative).
- Known bug to keep in STATUS.md: `home_screen.dart` `error: (_, _) => Polyline(...)` draws a
  straight line on **every** error status and discards the exception; narrowing to 5xx-only is
  logged follow-up. The API must never answer an outage with 4xx because of it.
- Harness limits (from `AGENTS.md` fact 1): run Dart verification via `make flutter-analyze` /
  `make flutter-test` (= `dart run melos run analyze|test`) — works on native Windows (Git Bash,
  `I:\flutter` on PATH) and WSL (FVM SDK on PATH). Targeted per-package runs (`flutter test
  <path>`) are fine. If Dart cannot run in this harness, mark the claim `UNVERIFIABLE` and state
  the exact command.

## Workflow

1. **Audit** — list `rider_app_plans/`. For each plan, find the widget/provider/endpoint/tests
   in `rider_app/lib|test` and `shared/lib`. No code ⇒ not landed.
2. **Adversarial verify** — batch-spawn `antagonistic-reviewer` for each landing/bug claim.
3. **Condense** — rewrite `rider_app_plans/STATUS.md` per the skill: Landed by tag, Known bugs,
   Open plans, Invariants, Verification.
4. **Groom** — delete landed plan files; rename survivors to `[<tag>]_<slug>.md` (independent)
   or `<NN>_[<tag>]_<slug>.md` (chained); set `tag`/`depends_on`/`status` frontmatter. Partial
   plans cover only the remainder (strip landed sections into STATUS.md).
5. **Report drift** — e.g. plan `08` header says `☐ pending` while the code has landed.

## Guardrails

- Never mark landed from a plan header or README table; only from code + reviewer confirmation.
- Never edit app code. Docs only.
- Keep STATUS.md tight; one capability line per landed item with `file:line`.
