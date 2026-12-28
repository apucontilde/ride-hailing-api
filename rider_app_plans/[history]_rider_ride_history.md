---
tag: history
status: open
depends_on: ["landed sidebar menu scaffold (STATUS.md)", "landed Expo rider thin loop (STATUS.md)", "[receipt]_rider_receipt_breakdown.md"]
---

# Rider: Ride history

## Goal

Replace the `Planned` `rider-menu-item-history` drawer row with a working history screen.

## Scope

- Add a `history` stage to `apps/rider/src/features/ride/state.ts` and a `HistoryScreen` under
  `apps/rider/src/features/history/`; mount it from `apps/rider/App.tsx` via the menu.
- Load `GET /api/v1/rides/history` through the generated client (no hand-written HTTP), with a
  loading state, an API-error state + Retry, and an empty state.
- Rows show the ride's status, date, pickup/dropoff labels, and final charge in the API currency
  (no hardcoded symbol, no whole-unit rounding); unknown ETA stays `ETA unavailable`.
- Selecting a row opens its `GET /api/v1/rides/:id/receipt` detail/receipt view (shared with
  `[receipt]_rider_receipt_breakdown.md`) without mutating the active ride or the current quote.

## Selectors

Add `rider-history`, `rider-history-row-<rideId>`, `rider-history-error`, `rider-history-retry`,
and `rider-history-empty` to `design/specs/e2e-contract.md` before implementation. Keep
`rider-menu-open` visible on this stage and close the drawer when entering it.

## Invariants

- History is read-only: never calls `POST /rides`, `PUT /rides/:id/destination`, or location ping.
- An active ride still owns the stage (`matching`/`trip`/`receipt`); history never hides it.
- API `error.message` is rendered verbatim; no client-invented route geometry.

## Verification

```bash
npm run lint && npm run test:unit && npm run design:parity
npm run build:apps && npm test
npm run test:android   # native Windows emulator host only
```
