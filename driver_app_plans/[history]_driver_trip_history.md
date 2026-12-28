---
tag: history
status: open
depends_on: ["landed sidebar menu scaffold (STATUS.md)", "landed Expo driver thin loop (STATUS.md)"]
---

# Driver: Trip history

## Goal

Replace the `Planned` `driver-menu-item-history` drawer row with a read-only trip history screen.

## Scope

- Add a `history` section under `apps/driver/src/features/history/` reached from the sidebar,
  leaving the active `stage`/`ride`/`offer` state untouched.
- Load `GET /api/v1/driver/rides/history` through the generated client with loading, empty, and
  retryable API-error states.
- Rows show status, pickup/dropoff addresses, date, and final fare in API currency (integer
  cents converted with `formatCents`; never a hardcoded symbol).
- Selecting a row opens that trip's `GET /api/v1/rides/:id/receipt` fare breakdown using the
  existing receipt mapping, without finishing or mutating an active ride.

## Selectors

Add `driver-history`, `driver-history-row-<rideId>`, `driver-history-error`,
`driver-history-retry`, and `driver-history-empty` to `design/specs/e2e-contract.md` before
implementation. `driver-menu-open` remains visible on this stage.

## Invariants

- History is read-only: no status transitions, no location publishing, no offer dismissal.
- Server-owned arrival (`driver_arrived`) remains advisory to history; no manual arrived button.
- Existing route honesty and ETA (`300` = `ETA unavailable`) rules hold on any embedded route.

## Verification

```bash
npm run lint && npm run test:unit && npm run design:parity
npm run build:apps && npm test
npm run test:android   # native Windows emulator host only
```
