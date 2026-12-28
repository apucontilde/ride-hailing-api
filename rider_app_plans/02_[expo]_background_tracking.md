---
tag: expo
depends_on: ["landed [expo] core loop (rider_app_plans/STATUS.md)"]
status: open
---

# [expo] Background tracking for the Expo driver (stage 02)

> **PARTIAL (2026-12-28) — implementation landed in `apps/driver`; native Android verification
> remains.** Code/config/tests cover the foreground service, permissions, first-run notice,
> offline stop and resume re-publish; complete the checklist below on the Windows Android host
> before condensing this plan into `STATUS.md`.
>
> **Owner-locked stage 02 of the `[expo]` chain.** Canonical owner: `driver-planner` (the file
> lives in `rider_app_plans/` because the chain head was there; `driver_app_plans/STATUS.md`
> references it). The chain head landed and its plan file was deleted on 2026-11-28; the `02_` label
> is retained by owner decision with `depends_on` now pointing at the landed capability, not an open
> file. Verify: **Android host / emulator only** — `expo run:android`, then the on-device checklist
> below. There is no web verification path for this capability.
>
> Supersedes the Flutter WIP `driver_app_plans/[location]_background_tracking.md` (driver bug #18).
> No Flutter code is ported verbatim; the mechanics are rewritten against Expo modules.

## Why separate from the canonical plan

The canonical POC is foreground-only and its done criterion is web + emulator core loop. Background
tracking is Android-only, needs a foreground service and runtime permissions, and is exactly the work
the Flutter tree could never verify on-device. Bundling it would make the core-loop gate dishonest.

## Scope

- Keep an online/on-trip Expo driver dispatchable while backgrounded or the screen is locked.
- Coupled permissions: `ACCESS_BACKGROUND_LOCATION`, `FOREGROUND_SERVICE`,
  `FOREGROUND_SERVICE_LOCATION`, and **runtime** `POST_NOTIFICATIONS` request (the Flutter WIP only
  declared it — that gap must not be repeated).
- Android foreground service + persistent notification via Expo modules; first-run explanation with a
  settings deep-link; resume re-publish of the last position.
- **Privacy invariant:** the service is armed only by the online/on-trip transition and is stopped
  when the driver goes offline. Must never run while offline.
- Location payload and throttling keep the existing API contract (≥5 s throttle, online-only push,
  batch flush on recovery, immediate publish when going online). No new endpoints; any contract change
  requires a separate `api_plans` plan.
- Play Store background-location declaration is documented here, but POC done criteria do not include
  store submission.

## Verification (on the Windows Android host)

1. `npx expo run:android` dev build; confirm the merged manifest contains the four permissions above.
2. Go online → background the app → confirm fixes continue to arrive at the API and the notification
   is visible; lock the screen and repeat.
3. Go offline → confirm the service stops and no further fixes are sent.
4. Resume → confirm the last position is re-published immediately.
5. Deny background location → confirm the first-run notice appears and the settings deep-link opens;
   the app still works in the foreground.
6. Attach screenshots + API log excerpts to the landing claim; `antagonistic-reviewer` verifies before
   any Landed entry is written.

## Landing

On landing: delete this plan, close driver bug #18 in `driver_app_plans/STATUS.md`, and add a one-line
Landed entry with `file:line` evidence. The retired Flutter WIP plan
`driver_app_plans/[location]_background_tracking.md` was already deleted with the Flutter tree, so
there is no second plan to close. If the owner later cancels the port, flip this plan to
`status: deferred` and record why — do not silently close bug #18.
