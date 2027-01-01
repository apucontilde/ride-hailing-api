---
tag: cancel
depends_on:
  - "landed server cancellation broadcast + driver cancellation/receipt contract (api_plans/STATUS.md [cancel], driver_app_plans/STATUS.md [cancel])"
status: open
---

# Driver: notice when the rider cancels the ride

## 1. Problem / current state

- **Server broadcast exists:** `broadcastCancelled` sends WS `ride.updated
  {status:"cancelled", cancelled_by:<actor>, ...}` to the rider, assigned driver and any offered
  driver (`internal/service/ride.go` `broadcastCancelled`/`cancelledMessage`); offline push uses
  `pushMessageForStatus("cancelled", rideID)`.
- **Driver app currently resets silently:** the driver WS `ride.updated` handler treats
  `cancelled`/`no_driver_available` as a terminal reset (`clearCancelledTrip` in
  `apps/driver/App.tsx` around lines 1199-1208), returning to the Online & offers screen with only
  the transient announcement/reset state; there is no visible notice explaining who cancelled or
  why. The driver-side cancellation parser/receipt contract already understands
  `cancelled_by`/reason/fee snapshot fields, and the driver's own cancellation flow uses
  `DriverCancellationSuccessNotice`.
- **Gap:** when the **rider** cancels (`cancelled_by: "rider"`), the driver lands on Online &
  offers with no card explaining the cancellation or reason; a backgrounded driver only gets the
  generic cancelled push and no in-app recovery on reopen.
- `no_driver_available` and the driver's own cancellation result stay distinct from a
  rider-cancelled notice.

## 2. Locked decisions (mirror the rider driver-cancelled notice; owner can adjust)

- **D1 — Presentation:** an inline notice card on the **Online & offers** screen (same pattern as
  the driver's existing cancellation success notice), with a `Continue` action that dismisses it.
  No modal, no transient auto-dismiss.
- **D2 — Content/privacy:** show **actor + server catalog reason label only**
  (`Rider cancelled the ride` + reason label when available). Never show rider payment details,
  free-text rider note or fee/charge details in this notice. Unknown/missing reason shows a
  generic `Rider cancelled the ride` line.
- **D3 — Persistence/recovery:** persists until dismissed and is **recovered on
  reconnect/reopen** from the server-authoritative cancelled ride; cleared by Continue, accepting
  a new offer/ride, or going offline/sign-out as appropriate. Backgrounded drivers keep the
  existing cancelled push; the in-app notice recovers on return.
- **D4 — Data source:** on the cancelled WS frame, the driver fetches the authoritative ride
  snapshot (`GET /api/v1/driver/rides/:id` or the generated equivalent) for `cancelled_by` +
  `cancellation_reason_label`; on fetch failure the WS actor alone still shows the generic
  `Rider cancelled the ride` notice. **No API/WS contract change** and no generated-client
  change.
- Keep the driver's own cancellation success notice (`driver-cancel-success`) unchanged; rider
  cancellation and `no_driver_available` remain separate states.

## 3. Locked behavior

1. When a WS/REST terminal `cancelled` frame arrives for the active ride and `cancelled_by` is
   `rider`, the driver returns to Online & offers and sees the notice card instead of a silent
   reset. Driver-initiated cancellations keep `driver-cancel-success`; no duplicate notice for
   the driver's own action.
2. The notice shows actor + reason label from the fetched ride snapshot only; no rider personal
   data/payment/fee/note; a fetch failure still shows the WS actor generic line.
3. The card has a stable `driver-*` testID, `accessibilityLiveRegion="polite"`, and a `Continue`
   button (proposed `driver-rider-cancelled-continue`); Continue clears the notice and leaves the
   driver online/available per existing state. It must not block incoming offers or the online
   toggle.
4. Recovery: on boot/restore/current-ride read, a recent cancelled ride attributed to the rider
   that has not been dismissed restores the same notice (authoritative snapshot; no notice for
   an unrelated/expired ride). Dismissed marker is scoped to account + ride id and survives
   reload for that account; sign-out clears it. No stale/out-of-order WS frame or late fetch may
   overwrite a newer ride/notice.
5. A new offer/active ride clears the notice; the driver remains online and dispatch-eligible
   throughout (the notice is non-blocking).
6. No new API endpoint, permission, push contract or generated-client change is needed.

## 4. Implementation map

| Area | Files / symbols |
| --- | --- |
| Driver state | `apps/driver/src/core/cancellation.ts` / `stage.ts` / `apps/driver/App.tsx` (`clearCancelledTrip`, WS `ride.updated` handler, ride restore, notice state + dismissal guard) |
| Driver notice UI | New card near `apps/driver/src/features/cancel/CancellationSummary.tsx` (`DriverCancellationSuccessNotice`) using shared `@poc/ui` primitives/theme tokens; rendered on `apps/driver/src/features/online/OnlineScreen.tsx` (Online & offers) with Continue |
| Data fetch | Reuse generated driver ride-detail read on cancelled frame; actor/reason parsing via existing driver-safe cancellation parser (`parseDriverCancellationRide`) |
| Design/docs | `design/specs/e2e-contract.md` + `flows.md` for new testID/copy; `driver_app_plans/STATUS.md` on landing |

## 5. Tests / verification

- Pure state/parser tests (`apps/driver/test/`): cancelled-by-rider WS produces notice with
  actor + reason; cancelled-by-driver unchanged; `no_driver_available` unchanged; fetch
  failure/generic fallback; stale frame/ride-id/version guards; dismiss persistence per account;
  sign-out clears; new offer/ride clears; driver remains online/available.
- Component tests: Online screen notice renders actor/reason and Continue, announces politely,
  stable testID, does not block offers/toggle; never renders rider note/payment/fee details;
  driver's own cancellation success unchanged.
- Playwright driver-core + Maestro: rider cancels accepted/enroute ride → driver Online screen
  shows notice after WS with reason; Continue clears and offers still arrive; reconnect/reopen
  recovery; driver-initiated cancel regression; online/offline state preserved.
- Gates: `npm run test:unit`, `npm run lint`, `npm run design:parity`, `npm run visual:baselines`,
  `npm run build:apps && npm test`, `npm run verify`; Android Maestro on native Windows host;
  adversarial landing review before condensing into `driver_app_plans/STATUS.md` and deleting
  this plan file.
