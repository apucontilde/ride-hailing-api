---
tag: cancel
status: open
depends_on: ["landed Expo rider thin loop (STATUS.md)"]
---

# Rider: Cancel an open ride

## Goal

Let a rider cancel an open ride from the matching and active-trip stages with an explicit
confirmation and server-authoritative state.

## Definition of ready (implementation notes)

- Add `RiderApi.cancelRide(rideId)` in `apps/rider/src/services/api.ts` using
  `OPERATIONS.postRidesByIdCancel` with `path: { id: rideId }` (operation exists at
  `packages/api-client/src/generated/operations.ts:802-811`).
- `apps/rider/App.tsx` owns the busy/error state and calls `riderApi.cancelRide(ride.id)`. On success,
  clear ride-local state (`ride`, `stops`, `rideStatus`, `rideEta`, `driver`, `tripRouteError`,
  `requestError`, `pendingDestination`) and reset `stage` to `home`; the existing
  `stageForStatus` cancellation path must also return home. Do not hide the screen before success.
- Pass `onCancel`/`cancelBusy`/`cancelError` (or equivalents) into `MatchingScreen` and `TripScreen`;
  keep the existing route retry and destination controls unchanged.
- Use a small explicit confirmation (a `Sheet` or inline confirm row) with Cancel/Confirm labels;
  dismissal does nothing. Keep the existing style conventions; no new dependency. The selectors are
  already in `design/specs/e2e-contract.md`.
- Add unit tests for any pure cancellation-state helper; the generated `ApiFailure` message is the
  only error text rendered.

## Scope

- Add a cancel action to `MatchingScreen` and `TripScreen` that is shown while the API allows a
  rider cancellation (`pending`, `accepted`, or `driver_arrived`), matching the server state machine
  in `RIDER_API_GUIDE.md`.
- Require explicit confirmation before sending; dismissal returns to the current screen unchanged.
- Call `POST /api/v1/rides/:id/cancel` through the generated client and keep the current stage and
  route until the server confirms. Do not optimistically hide the ride or close the screen on
  failure; render `error.message` verbatim and keep the cancel action retryable.
- On success, clear ride-local state (ride, stops, ride status, ETA, driver, errors, pending
  destination) and return to Home. The authoritative `ride.updated` cancellation event and the
  `cancel_accept_race` server contract remain the source of truth for both parties.
- Keep the request/reset state consistent with `stageForStatus` and `riderRouteRetryReset`.

## Selectors

Add `rider-cancel-ride`, `rider-cancel-confirm`, `rider-cancel-dismiss`, and
`rider-cancel-error` to `design/specs/e2e-contract.md` before implementation. Keep `rider-matching`,
`rider-trip`, and the existing route/ETA selectors unchanged.

## Invariants

- No client-invented cancellation status; only the API response/WebSocket event changes the ride.
- Cancellation never draws a client route or fabricates a cancellation fee; any fee comes from the
  API contract.
- In-flight cancel disables duplicate requests; a failed cancel leaves the ride state intact.
- The server's cancellation window is respected; a conflict is shown from `error.message`.

## Verification

```bash
npm run lint && npm run test:unit && npm run design:parity
npm run build:apps && npm test
npm run test:android   # native Windows emulator host only
```
