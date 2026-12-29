---
tag: request
depends_on: ["landed rider completion receipt + Done flow (STATUS.md [receipt]/[rating])", "landed request-ride composer + Home auto-location (STATUS.md [request])"]
status: open
---

# Rider: clear the Home request draft after a completed ride

> **Independent rider plan (unnumbered).** Its prerequisites are landed
> capabilities, so it depends on no open plan. No API contract, generated client,
> or server behavior changes are required.

## Goal

When a rider finishes a completed ride and exits the receipt via
`rider-receipt-done`, Home must open with a **clear request draft** for the next
ride — never the completed ride's pickup, dropoff, ordered stops, route, ETA,
quote, tier selection, or payment selection.

Locked behavior (owner request, 2026-12-29):

- After Done on a completed receipt, the Home composer has no leftover state from
  the completed ride:
  - pickup is not the completed ride's pickup; Home runs its normal fresh
    auto-location flow (current location when permission is granted, otherwise the
    normal empty `Choose pickup` state),
  - dropoff is empty (`Where to?`), intermediate stops are empty,
  - route polyline, distance/duration/ETA summary, quote estimates/tiers/prices,
    selected tier, selected payment method, promo quote context, request/cancel
    error, and cancellation result are cleared,
  - the request CTA is unavailable under the normal missing-dropoff rules; no old
    quote or stale ride can be submitted.
- **Timing:** clear when the rider exits the completed receipt (Done /
  `handleDone` → `rideDone`), so the receipt itself still renders the completed
  ride and its receipt data intact while open. Also ensure late WS/restore frames
  for the completed ride cannot repopulate the old ride or its endpoints after
  Done (the existing `rideDone` terminal tombstone stays authoritative).
- **Do not change adjacent behavior:**
  - cancellation Continue still returns Home with the previous endpoints/stops
    kept and tier cleared (landed cancellation-fees invariant);
  - active-ride restore still fills pickup/dropoff from the active ride;
  - sign-out / session-expiry clearing and active ride lifecycle convergence stay
    unchanged;
  - no Home copy, layout, or new selector is required; preserve the existing
    `rider-home`, `rider-pickup`, `rider-dropoff`, `rider-stops`, `rider-quote`,
    and `rider-request` contract.

## Current state (evidence)

- `handleDone` clears rating/payment busy flags, `cancelResult`, `receiptVersion`,
  `selectedTier`, and `selectedPaymentMethodId`, then dispatches `rideDone` —
  `apps/rider/App.tsx:1401-1410`. It does **not** clear `pickup`/`pickupRef`,
  `dropoff`/`dropoffRef`, or `intermediateStops` (`apps/rider/App.tsx:172-176`).
- `rideDone` clears ride-local fields and returns to `stage: 'home'` while keeping
  the completed-ride tombstone — `apps/rider/src/features/ride/state.ts:1059-1068`.
  Quote/pickup/dropoff state intentionally lives outside the reducer
  (`state.ts:439-466`), so those fields survive Done today.
- Home's live quote is driven by the surviving `pickup`/`dropoff`/`stops` props
  (`apps/rider/App.tsx:220-240`, `apps/rider/src/features/home/useLiveQuote.ts:58-120`),
  so after Done it immediately repopulates the previous ride's route/prices and
  Home still shows the old endpoints (`apps/rider/src/features/home/HomeScreen.tsx:144-145,334-365`).
- Home only auto-locates when `pickup === null` on the home stage
  (`apps/rider/App.tsx:320-323`); because the completed ride's pickup survives,
  the normal fresh-location flow never runs.
- Sign-out already clears pickup/dropoff/stops (`apps/rider/App.tsx:1448-1452`),
  demonstrating the state reset fields, but `handleDone` does not share that
  reset.

## Plan / implementation surfaces

1. **Single request-draft reset path** in `apps/rider/App.tsx` (callback/helper
   shared by completion and, where appropriate, sign-out):
   - clear `pickupRef.current` + `setPickup(null)`, `dropoffRef.current` +
     `setDropoff(null)`, `setIntermediateStops([])`;
   - clear `selectedTier`, `selectedPaymentMethodId`, `cancelResult`, request
     errors/busy flags, destination/promo/place-search transient state as needed
     so the next Home starts fresh;
   - bump/cancel in-flight location/geocode/search request generations as needed
     so a late old-ride or old-location response cannot restore the completed
     ride's endpoints/labels;
   - invoke this reset from `handleDone` alongside `dispatch({ type: 'rideDone' })`
     so Home lands empty and the existing `pickup === null` effect triggers a
     fresh current-location lookup. Do not clear on WS `completed` receipt entry.
   - Keep the `rideDone` terminal tombstone and the late-frame guards intact;
     ensure `applyRideEndpoints` is never called for the finished ride after Done.
2. **Quote/route clearing:** with null endpoints, `useLiveQuote` must clear
   route/estimates/totals/ETA/currency/error/loading and ignore any in-flight
   response from the completed ride's endpoints (existing `alive` guard plus
   fresh effect keys). Confirm no stale quote/tier rows render on Home.
3. **Docs/contracts:** update `design/specs/flows.md` rider completion note to
   state Home returns with a cleared request draft after Done. No new
   `e2e-contract.md` selector is needed; use existing Home/receipt selectors.

## Tests and acceptance criteria

- Unit/flow tests (`apps/rider/test/`, pure helper/reducer where practical):
  - Done on a completed receipt clears pickup/dropoff/stops/quote inputs/tier/
    payment/errors/cancel result and triggers the normal fresh-pickup path;
  - late WS `ride.updated` / null or old restore frames for the completed ride
    cannot reopen the receipt or repopulate old ride endpoints;
  - cancellation Continue still preserves previous endpoints/stops with tier
    cleared; active-ride restore still populates active endpoints.
- Playwright rider-core completed-ride flow: after `rider-receipt-done`,
  assert `rider-home` is visible, `rider-dropoff` shows `Where to?` (not the
  completed ride's destination), stops list is empty, no quote/tier/price or
  `rider-request` stale action from the completed ride is visible, and pickup is
  the fresh current-location/`Choose pickup` state rather than the old pickup
  label; then choose a new dropoff and verify a fresh quote/request works.
- Existing login → quote → matching → trip → receipt → Done, cancellation
  Continue, and active-ride restore specs stay green.
- `npm run test:unit`, `npm run lint`, `npm run design:parity`, `npm run verify`
  (including rider web Playwright); Android Maestro rider flow if selectors/copy
  change on a changed surface (native Windows host, `AGENTS.md` fact 1).
- Adversarial review before recording landed in `rider_app_plans/STATUS.md`.

## Out of scope

- Changing cancellation Continue behavior, receipt/trip rendering, payment/tip/
  rating flows, Home copy/layout/selectors, driver app behavior, API/server
  changes, or persisting request drafts across app refreshes.
