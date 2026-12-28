---
tag: request
status: open
depends_on: ["landed Expo rider thin loop (STATUS.md)", "landed rider lifecycle reducer (STATUS.md)"]
---

# Investigation: rider app keeps showing "Confirm ride" after a ride is created

## Symptom

After the rider creates a ride, the request screen's primary button still says **Confirm ride**
through the active trip instead of the app advancing to matching/trip. The label is wrong after
creation and should not remain visible while a ride is active.

## Current evidence and suspect paths

- `Confirm ride` is produced only by `HomeScreen`'s request action (`confirmLabel`), with
  `testID="rider-request"`: `apps/rider/src/features/home/HomeScreen.tsx:119-123,445-452`.
  `HomeScreen` is rendered only when `stage === 'home'`: `apps/rider/App.tsx:857-889`. Therefore the
  symptom means `stage` is `home` while the server has a created/active ride, or the screen did not
  leave Home after the create response.
- `handleRequest()` posts `POST /api/v1/rides` and dispatches `rideCreated` with
  `created.ride ?? null`; `reduceRideCreated` returns to `stage: 'home'` when `ride` is null
  (`apps/rider/App.tsx:508-536`, `apps/rider/src/features/ride/state.ts:414-437`). Check whether a
  response-shape/parse/network-error path leaves the UI on Home even though the server committed the
  ride, and add an authoritative `GET /rides/current` reconciliation when the create outcome is
  ambiguous.
- `restoreCurrentRide()` runs on boot and on every WebSocket `open`/reconnect and can dispatch
  `rideRestored` with `ride: null` (`apps/rider/App.tsx:225-275,288-344`). `dispatch` bumps
  `lifecycleEpochRef`, which should reject a restore that started before a newer dispatch, but
  verify request ordering and whether a restore started at the wrong moment, or a failed request
  followed by a null restore, can still land the app on Home with a live server ride.
- Once the local `ride` is null, `reduceRideUpdated` ignores all `ride.updated` events
  (`apps/rider/src/features/ride/state.ts:446-452`), so a missed/late create result can leave the
  app on Home even after driver acceptance/arrival/completion events arrive. Check how the app
  recovers from that state and whether completion should still show the receipt.
- Check `stageForStatus` / `stageFromRide` / menu/section transitions for any path that returns
  `home` while `ride != null` (`state.ts:40-58,225-237,370-436,499-520`), and whether the Home
  screen remains mounted/visible during matching/trip or after a reload.
- Reproduce both the normal path and the failure orderings: create succeeds, create response is
  delayed/lost/times out, WS `ride.updated` arrives before/after the create response, socket
  reconnects or restores null around the create, and app reload while a ride is active.

## Investigation steps

1. Add deterministic reducer/flow tests (or use the existing lifecycle reducer harness) for:
   - `handleRequest` success with a pending ride → stage `matching`, never Home with `rider-request`;
   - create timeout/error after server commit → reconcile via `GET /rides/current` and converge to
     `matching`/`trip` (not a second request screen);
   - stale restore-null racing with create / WS events;
   - WebSocket acceptance/completion while local ride is null (must recover the ride or receipt,
     not stay on Home).
2. Trace actual network/WS timing in the web/Android app and confirm the exact path before changing
   the state machine.
3. Ensure the request action is disabled/locked while the create request is in flight and cannot
   create a duplicate ride from the request screen after a successful create.

## Required fix

- Once a ride exists, the rider app must leave the Home/request surface (matching/trip/receipt as
  appropriate) and must not show or enable `rider-request` ("Confirm ride") while the ride is
  active.
- Make create outcome handling authoritative and idempotent:
  - on a non-null create response, advance immediately using the returned ride status;
  - on an ambiguous failure/timeout, call `GET /rides/current` and adopt any active ride instead of
    leaving Home with a live server ride;
  - on null restore/absent ride, clear only when the server confirms no active ride and keep
    ignoring stale responses for old rides;
  - do not ignore terminal `ride.updated` events solely because local state lost its ride; apply
    the authoritative terminal transition when the server sends one, with stale-ride protection.
- Preserve the existing request/active-trip selectors and status copy contracts; add regression
  coverage (unit + web E2E, and Android where the host allows) proving Home's confirm button is not
  visible in matching/trip.

## Verification

```bash
npm run lint && npm run test:unit && npm run design:parity
npm run build:apps && npm test
npm run test:android   # native Windows emulator host only
```
