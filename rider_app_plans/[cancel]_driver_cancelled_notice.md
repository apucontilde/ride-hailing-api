---
tag: cancel
depends_on:
  - "landed rider cancel flow + stale-state convergence and server cancellation contract (api_plans/STATUS.md [cancel], rider_app_plans/STATUS.md [cancel])"
  - "landed driver cancellation sheet/reason contract (driver_app_plans/STATUS.md [cancel])"
status: open
---

# Rider: notice when the driver cancels the ride

## 1. Problem / current state

- **API broadcast already exists:** `broadcastCancelled` sends WS `ride.updated
  {status:"cancelled", cancelled_by:<actor>, ...}` to rider/driver/offered driver
  (`internal/service/ride.go` `broadcastCancelled`/`cancelledMessage`). `cancelled_by` is the
  only additive field on the WS frame today; the catalog reason label and cancellation fee
  snapshot live on the ride REST resource (`GET /api/v1/rides/:id`).
- **Rider app currently treats any cancelled frame as a silent reset:** the WS handler dispatches
  `rideUpdated`; the reducer maps `cancelled`/`no_driver_available` to Home and clears the ride
  (`apps/rider/src/features/ride/state.ts` around lines 538, 667, 856, 941; WS handler in
  `apps/rider/App.tsx` around line 742). `CancelRideSuccess` (`rider-cancel-success`) appears
  only after the **rider's own** confirmed cancellation, not when the driver cancels.
- Result: when the driver cancels (accepted/arrived/etc.), the rider lands on Home with no
  explanation. A backgrounded rider only gets the generic push body from
  `pushMessageForStatus("cancelled")` (no actor/reason) and no in-app recovery on reopen.
- `no_driver_available` is a separate dispatch outcome; the driver-cancelled notice stays
  distinct from it and from the rider's own cancel result.

## 2. Locked decisions (owner answers)

- **D1 — Presentation:** a **Home inline notice card** modelled on `CancelRideSuccess`, with a
  `Continue` action that dismisses it. No modal, no transient auto-dismiss.
- **D2 — Content/privacy:** show **actor + server catalog reason label only**
  (`Cancelled by driver` + e.g. `Driver had an emergency`). Never show the driver's free-text
  note or fee/charge details in this notice. Unknown/missing reason shows a generic
  `Driver cancelled the ride` line.
- **D3 — Persistence/recovery:** the notice **persists until dismissed** and is **recovered on
  reconnect/reopen** from the server-authoritative cancelled ride; it is cleared by Continue,
  by starting a new quote/ride request, or by a newer active ride/tombstone. Backgrounded
  riders keep the existing generic cancelled push (no API push-contract change in this plan);
  the in-app notice recovers on return.
- **D4 — Data source:** on the cancelled WS frame, the rider fetches
  **`GET /api/v1/rides/:id`** for the authoritative `cancelled_by` + `cancellation_reason_label`
  snapshot; if that fetch fails/returns an old shape, fall back to the generic actor line.
  **No API/WS contract change** and no generated-client change. The WS frame alone still
  triggers the notice immediately with the actor.

## 3. Locked behavior

1. When a WS/REST terminal `cancelled` frame arrives for the active ride and `cancelled_by` is
   `driver`, the rider reaches Home and sees the notice card instead of a silent reset. Rider's
   own cancellations keep `CancelRideSuccess` unchanged; `no_driver_available` keeps its current
   treatment.
2. The notice is populated from the fetched ride snapshot: actor line + reason label only; no
   raw error/cause, no driver note, no fee. A fetch failure still shows the WS actor line
   (`Cancelled by driver` / generic fallback).
3. The notice card has a stable `rider-*` testID, `accessibilityLiveRegion="polite"`, and a
   `Continue` button (`rider-driver-cancelled-continue` proposed); Continue clears the notice
   and returns to normal Home quote flow. Accessibility/readable text uses shared theme tokens.
4. Recovery: on app boot/login/reconnect/current-ride restore, a recent terminal cancelled ride
   attributed to `driver` that has not been dismissed restores the same notice (from the
   authoritative ride read; no notice for an expired/tombstoned/unrelated ride). The dismissed
   marker is scoped to the account + ride id and survives reload for that account; sign-out
   clears it. No stale/out-of-order WS frame or late fetch can replace a newer ride/notice.
5. A new quote, new active ride, or rider-initiated cancellation clears any prior driver-cancel
   notice.
6. WS/state changes remain pure reducer/guard logic in `apps/rider/src/features`, with UI copy
   driven by server data; no new API endpoint or permission is needed.

## 4. Implementation map

| Area | Files / symbols |
| --- | --- |
| Rider state | `apps/rider/src/features/ride/state.ts`: terminal cancelled reducer stores actor/notice (ride id, reason label), keeps `no_driver_available` separate, clears on dismiss/new request/new ride; pure guard helpers |
| Rider notice UI | New role-agnostic notice card (pattern of `apps/rider/src/features/ride/CancelRideSuccess.tsx`; shared primitive in `packages/ui` only if it is reusable by driver), rendered on `features/home/HomeScreen.tsx` / App Home shell with `Continue`; tokens/typography only |
| WS/app lifecycle | `apps/rider/App.tsx`: cancelled WS handler detects `cancelled_by: driver`, fires `GET /rides/:id` snapshot fetch, applies notice under ride-id/version/generation guards; boot/login/reconnect/current-ride restore checks recent cancelled ride and restores notice; dismiss persists marker per account; new quote/ride clears |
| API/contract | None required (reuse `GET /api/v1/rides/:id` actor/reason fields); no DTO/OpenAPI/generated-client change, no push change |
| Design/docs | `design/specs/e2e-contract.md` + `flows.md` for new testID/copy; `rider_app_plans/STATUS.md` on landing |

## 5. Tests / verification

- Pure state tests (`apps/rider/test/`): WS cancelled-by-driver produces notice with actor and
  fetched reason; cancelled-by-rider does not; `no_driver_available` unchanged; fetch failure
  falls back to generic actor line; unknown reason hides/falls back; old/stale frames and
  mismatched ride ids ignored; dismiss clears; new quote/ride clears; per-account dismissed
  persistence across reload and clear on sign-out.
- Component tests: Home notice card renders actor/reason and Continue, announces politely,
  has stable testID; no driver note/fee rendered even if present in snapshot; no duplicate
  notice with `CancelRideSuccess`; Home remains usable after Continue.
- Playwright rider-core + Maestro: driver cancels an accepted/enroute ride → rider sees notice
  after live WS with reason and Continue returns to Home quote; offline/reconnect recovery on
  reopen; rider-initiated cancel and `no_driver_available` regression checks.
- Gates: `npm run test:unit`, `npm run lint`, `npm run design:parity`, `npm run visual:baselines`,
  `npm run build:apps && npm test`, `npm run verify`; Android Maestro on native Windows host;
  adversarial landing review before condensing into `rider_app_plans/STATUS.md` and deleting this
  plan file.
