---
tag: safety
status: open
depends_on: ["landed sidebar menu scaffold (STATUS.md)", "landed Expo rider thin loop (STATUS.md)"]
---

# Rider: Safety & SOS

## Goal

Replace the `Planned` `rider-menu-item-safety` drawer row with an explicit SOS action.

## Scope

- Add a `safety` stage to `apps/rider/src/features/ride/state.ts` and a `SafetyScreen` under
  `apps/rider/src/features/safety/`; mount it from `apps/rider/App.tsx` via the menu.
- Show the current ride context (pickup/dropoff, driver marker/ETA when a ride is active) and a
  single high-contrast SOS button requiring explicit confirmation before sending.
- On confirmation call `POST /api/v1/platform/sos` with the rider's current coordinates (from
  the active ride's pickup/last known location, or the current quote's pickup; never a
  fabricated coordinate). Render the API response message verbatim and surface API errors with
  a retryable action.

## Selectors

Add `rider-safety`, `rider-safety-sos`, `rider-safety-confirm`, `rider-safety-cancel`,
`rider-safety-result`, and `rider-safety-error` to `design/specs/e2e-contract.md` before
implementation. `rider-menu-open` remains visible on this stage.

## Invariants

- No accidental dispatch: no send on scrim tap, drag, or back; only the explicit confirm press.
- An SOS alert never changes ride status, cancels a ride, or draws a client route line.
- Unknown ETA (`eta_seconds === 300`) stays `ETA unavailable`; money still comes from the API.

## Verification

```bash
npm run lint && npm run test:unit && npm run design:parity
npm run build:apps && npm test
npm run test:android   # native Windows emulator host only
```
