---
tag: earnings
status: open
depends_on: ["landed sidebar menu scaffold (STATUS.md)", "landed Expo driver thin loop (STATUS.md)"]
---

# Driver: Earnings ledger surface

## Goal

Replace the `Planned` `driver-menu-item-earnings` drawer row with a dedicated earnings screen
beyond the receipt view.

## Scope

- Add an `earnings` section under `apps/driver/src/features/earnings/` reached from the sidebar;
  render it without mutating the active ride or offer state.
- Load `GET /api/v1/driver/me/earnings` through the generated client (`apps/driver/src/api/client.ts`),
  converting integer cents with `formatCents` and the API currency (never a hardcoded symbol).
- Show Today / Available / This month using the existing `earningsFrom` mapping (`Not reported`
  when the API omits today), plus a refresh control and a retryable API-error state.
- Expose withdraw only if the API reports a positive available balance; submission uses
  `POST /api/v1/driver/earnings/withdraw` with an idempotency key and a confirmation step.

## Selectors

Add `driver-earnings-screen`, `driver-earnings-refresh`, and `driver-earnings-error` to
`design/specs/e2e-contract.md` before implementation; keep the existing
`driver-earnings-today`, `driver-earnings`, `driver-earnings-month` IDs on their ledger values.
`driver-menu-open` remains visible on this stage.

## Invariants

- Earnings come only from `GET /driver/me/earnings`; never sum client-side ride amounts.
- A withdraw confirmation never dismisses an active offer or changes the server-owned trip stage.
- Errors use public `error.message` verbatim; 56 px touch targets and dark/light contrast hold.

## Verification

```bash
npm run lint && npm run test:unit && npm run design:parity
npm run build:apps && npm test
npm run test:android   # native Windows emulator host only
```
