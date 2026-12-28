---
tag: trip
status: open
depends_on: ["landed Expo driver thin loop (STATUS.md)"]
---

# Driver: exit a completed trip back to online/offers

## Goal

After the driver completes a trip, give them an explicit way to leave the completed receipt and
return to the online/offers screen without signing out or restarting the app.

## Current evidence

- `completeTrip()` writes `completed`, sets `stage = 'completed'`, and loads the receipt; it never
  clears the completed trip afterward —
  `apps/driver/App.tsx:400-413`, `apps/driver/App.tsx:529-539`.
- The completed surface is only `ReceiptScreen`; it has the rate-rider controls and receipt data but
  no Done/Exit/Back-to-online action —
  `apps/driver/src/features/payment/ReceiptScreen.tsx:18-55,175-250`.
- The driver menu's Home item routes back to the same completed receipt (`Current trip`); the only
  current reset path is sign-out —
  `apps/driver/src/features/menu/AppMenu.tsx:43-52`,
  `apps/driver/App.tsx:434-459`.
- `ride.updated` is guarded only by the current `rideIdRef`; after a future reset that clears the ref,
  a late event for the old completed ride could reopen the completed stage and receipt unless a
  terminal/generation guard is added —
  `apps/driver/App.tsx:182-189`, `apps/driver/src/core/stage.ts:25-38`.

## Required behavior

1. Add an explicit **Done** (or equally clear) action on the completed receipt footer, inside or
   alongside `driver-trip-completed-action`, disabled only while a rating request is in flight. It
   must be available whether or not the driver rated the rider; a failed/unsent rating must never
   block exiting.
2. Exiting is a local reset, not a ride write:
   - return to the online/offers surface (`stage = 'none'`, `section = 'home'`, `ride = null`);
   - clear completed-trip state (`receipt`, `paymentStatus`, `completionError`, `messageEta`,
     `nearPickup`, completion errors) and clear `rideIdRef`/`restoredIdRef`;
   - preserve the driver's existing online/offline server state, socket connection, location loop,
     and appearance/menu state; if the driver is online, they must remain online and offer-ready.
   - do not cancel, re-complete, or otherwise mutate the already-completed ride on the server.
3. Add a terminal/generation guard so delayed `ride.updated` or an in-flight restore for the exited
   ride cannot reopen `completed` or reload its receipt after the reset. A new offer or a new ride
   must still work immediately after exit.
4. If the completed receipt came from a cold-start restore rather than the live `completeTrip` call,
   the same exit action must work.
5. Preserve the read-only rider-payment status sheet and rating behavior; exiting while the receipt
   is still loading or errored must not lose the ability to return online. A completion refresh error
   is already retryable and must not trap the driver on the completed screen.

## Selectors and design contract

- Add a stable `driver-receipt-done` (or `driver-trip-exit`) selector for the completed-trip exit
  action to `design/specs/e2e-contract.md` **before** implementation; keep existing
  `driver-trip-completed-action`, `driver-receipt`, and `driver-rate-rider` selectors intact.
- Match the existing Look C button language and tokens (no raw design values); include an
  accessible label/hint and a clear result announcement if needed.
- Update the driver Trip/Receipt Storybook composition (`DriverLedgerStates` /
  `DriverTripStates` or a completed-receipt story) with the action and regenerate the dual-mode
  visual baselines.

## Verification

- Unit coverage for the exit/reset transition and stale completed-ride event guard, including the
  case where a rating submission failed before exit.
- Playwright driver flow: complete a ride → receipt visible → tap the exit action → online/offers
  screen is visible again, online state is preserved, and the OLD completed event does not reopen the
  receipt; a subsequent offer can still be received.
- `npm run lint && npm run test:unit && npm run design:parity && npm run visual:baselines`
- `npm run build:apps && npm test`
- `npm run test:android` only on the native Windows emulator host (`AGENTS.md` fact 1).
