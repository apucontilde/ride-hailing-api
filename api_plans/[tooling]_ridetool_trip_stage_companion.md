---
tag: tooling
depends_on: ["ride state machine + arrival geofence + dispatch offer path (STATUS.md, landed)", "e2e companion helpers (e2e/helpers.ts, landed)"]
status: deferred
---

# Plan: `cmd/ridetool` — dev companion to advance a ride through its stages (deferred)

> **Status: 🟠 DEFERRED (owner decision, 2026-12-28).** No implementation yet. This file is the
> place to answer the open questions below before picking it up.
>
> **Unnumbered** — it depends only on landed capability (the ride state machine, the proximity
> arrival geofence, the driver offer path, and the existing Playwright companion helpers), not on
> any open plan. Tag `tooling` is new; no dependency chain.

## Motivation

Hand-testing every rider/driver screen requires a ride to move through
`pending → accepted → driver_arrived → in_progress → completed`, and sometimes to terminal edge
states (`cancelled`, `no_driver_available`, `payment_failed`). Today:

- The **Playwright suite** can drive the whole loop only as a companion (`e2e/helpers.ts`:
  `goOnlineAsDriver` `:327`, `connectDriverSocket` `:355`, `acceptRideAsDriver` `:265`,
  `completeRideAsDriver` `:282-324`), and only against `cmd/e2eserver` with in-memory repos.
- On a **real server + emulator/device** there is no companion: dispatch needs a driver who is
  online, socket-connected, and has a fresh position (`internal/service/dispatch.go`); arrival is
  geofence-owned (`internal/service/arrival.go:82`), not a button; `in_progress`/`completed` are
  `PUT /api/v1/driver/rides/:id/status` (`internal/router/router.go:307`,
  `internal/handler/ride.go:718`); cancellation is `POST /rides/:id/cancel`
  (`internal/router/router.go:328`).
- Storybook covers visual stages in isolation, not the integrated WS/API flow.

The deliverable is a **dev-only companion CLI** that plays the other role over the **real public
API**, so the app under test stays honest (no injected local state, no fake screen jumps).

## Current state (verified)

- State machine: `validTransitions` at `internal/service/ride.go:157-162`;
  `AdvanceStatus` `:498`; `CancelRide` `:448`.
- `driver_arrived` is set by the geofence in `internal/service/arrival.go:82` (actor `system`),
  triggered by `PUT /api/v1/geo/driver/location` near the pickup.
- Accept: `POST /api/v1/driver/rides/:id/accept` (`router.go:305`, `handler/ride.go:818`).
- Status: `PUT /api/v1/driver/rides/:id/status` (`router.go:307`, `handler/ride.go:718`).
- Existing dev-gating precedent: `AUTH_DEV_ISSUE_CODES` → `Config.DevIssueCodes`
  (`internal/config/config.go:130-133,413`), default false.
- Existing Go tool precedent: `cmd/faretool`, `cmd/elevtool`, `cmd/openapi`, `cmd/e2eserver`.
- Edge transitions not reachable by a client: `pending → no_driver_available` (dispatch timeout),
  `completed` payment failure (processor-dependent), and arbitrary ETA/timestamp states.

## Proposed scope (draft — subject to open questions)

### A. `cmd/ridetool` (public API only)

Flags: `--api` (default `http://localhost:8080`), credentials flags/env. Subcommands:

| Command | Behaviour |
| --- | --- |
| `ridetool driver online --driver <email> --at lat,lng` | Login, online, push location, hold a driver WebSocket open |
| `ridetool ride request --rider <email> --from lat,lng --to lat,lng` | Login, push rider location, create ride |
| `ridetool status [--ride <id>]` | Print current ride status for either role |
| `ridetool step [--to <status>]` | Advance the current ride one real edge (accept → pickup fix for geofence arrival → in_progress → completed) |
| `ridetool drive --delay <d>` | Autonomous driver companion for the whole loop (port of `completeRideAsDriver`) |
| `ridetool cancel --as rider\|driver` | Cancel through the real cancel endpoint |

Notes:

- Driver commands must keep the driver's WebSocket open and the position row fresh, or dispatch
  never offers the ride (the same constraint documented in `e2e/helpers.ts:66-69,350-353`).
- `step` pushes a location fix at the ride's pickup to trigger `driver_arrived`; it does **not**
  call a fake arrival endpoint.
- Output prints each transition as `from → to (actor)` and exits non-zero on failure.
- Reads `JWT_SECRET`/credentials from flags or env, never prints tokens.

### B. Dev-only force endpoint (only if open question Q3 says yes)

`POST /api/v1/dev/rides/:id/status` registered only when `ENABLE_DEV_TOOLS=true` (new config
field, default false, mirroring `AUTH_DEV_ISSUE_CODES`; **must** refuse to register if the
default `JWT_SECRET` is in use or when a production env flag is set). It calls the service/repo
directly with actor `dev` and logs every write. It is a **separate route group**, not a
relaxation of `validTransitions`, so tests of the real state machine stay meaningful. Intended
for states the public API cannot reach quickly: `no_driver_available`, `cancelled` from arbitrary
stages, `payment_failed`, and forced timestamps/ETA for receipt/tip/rating screens.

### C. Optional in-app dev button (defer until A+B prove useful)

A `__DEV__`/`EXPO_PUBLIC_DEV_TOOLS`-gated control that calls the dev endpoint, for tapping
stages from the emulator without a terminal. Out of scope for the first landing.

## Open questions (revisit before implementing)

1. **CLI language** — Go binary (`cmd/ridetool`, matches repo tools, single binary on Windows/WSL)
   vs a Node script reusing `e2e/helpers.ts` directly. (Suggestion: Go.)
2. **Is the force endpoint wanted at all?** If edge states can be exercised with e2eserver/tests
   only, ship A alone and skip B.
3. **Gating rule for B** — `ENABLE_DEV_TOOLS` only, or also hard-refuse when `JWT_SECRET` is the
   default / when `SERVER_ENV=production`? What is the exact production marker in this repo?
4. **Credentials** — flags, env, or a local `.ridetool` config? Should it auto-register fresh
   accounts (like `createAccount` in `e2e/helpers.ts:120`) or require existing accounts?
5. **Android emulator** — is reaching `10.0.2.2:8080` from the CLI host enough, or does the tool
   need to talk to the emulator's network from inside WSL? (See AGENTS.md fact 1.)
6. **Server type** — should `ridetool` also work against `cmd/e2eserver`, or only the real
   Postgres-backed server? e2eserver has in-memory repos and no `ENABLE_DEV_TOOLS` flag yet.
7. **Arrival geofence config** — does the tool assume default geofence radii, or expose
   `--at-pickup` offset to test outside-geofence ETAs?
8. **Naming/location** — `cmd/ridetool` vs `scripts/ridetool`; if B lands, does the dev route
   belong in the API contract (`docs/swagger.json`) or stay undocumented/internal?

## Acceptance criteria (when picked up)

- `go run ./cmd/ridetool` (or chosen name) advances a real ride on a Postgres-backed server:
  driver online → ride requested → accept → geofence arrival → in_progress → completed, printing
  each transition, with the rider app seeing every screen change over WS.
- No change to `validTransitions` or any production route; `make test` and `make lint` stay green.
- If B lands: `ENABLE_DEV_TOOLS` defaults off, API returns 404 for `/api/v1/dev/*` when off,
  and a test asserts the route is not registered by default.
- Docs: short usage section in the plan's landing entry / README pointer; `api_plans/STATUS.md`
  updated via the plan-management skill.

## Why deferred

Owner wants to revisit and ask questions (2026-12-28) before committing to the CLI UX and
whether the dev force endpoint is acceptable. No code exists for this plan yet.
