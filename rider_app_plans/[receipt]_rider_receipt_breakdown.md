---
tag: receipt
status: open
depends_on: ["landed Expo rider thin loop (STATUS.md)"]
---

# Rider: Receipt breakdown

> **Partial (2026-12-28):** the receipt breakdown rows/context, history-detail sharing, selectors
> and tests are landed (`apps/rider/src/features/ride/ReceiptScreen.tsx`, `receiptBreakdown.ts`,
> `apps/rider/src/features/history/HistoryScreen.tsx`, `apps/rider/test/receipt.test.ts`).
> **Remaining:** add a Retry action for the completion receipt's error row (history receipt already
> has one) so the invariant matches the error path.

## Goal

Render the complete final-charge receipt returned by `GET /api/v1/rides/:id/receipt`, not only the
total.

## Current state

`ReceiptScreen` reads only `receipt.total` and `receipt.currency`
(`apps/rider/src/features/ride/ReceiptScreen.tsx:23-36`); it ignores the rest of the receipt
payload. `[history]` also needs this receipt detail view for a selected past ride.

## Definition of ready (implementation notes)

- `HandlerRideReceiptResponse` is `{ receipt?: { base_fare?, currency?, distance_fare?,
  grade_uplift_pct?, region_id?, surge_multiplier?, time_fare?, total? } }` in
  `packages/api-client/src/generated/schemas.ts:254-265`. All fare amounts are major units.
- Keep the existing `ReceiptScreen` props (`receipt`, `rateError`, `rated`, `onRate`, `onDone`) and
  testIDs compatible: `rider-receipt`, `rider-receipt-total`, `rider-receipt-rate`,
  `rider-receipt-done`. The rating sheet and `App.tsx` wiring are owned by other plans; this plan
  should not change rating behavior.
- Use `formatApiMoney` from `apps/rider/src/features/ride/format.ts` for every money field; it
  returns `Price unavailable` for an absent/non-finite value, so optional fields can be omitted
  when absent rather than rendered as `$0.00`.
- Add a pure receipt-row mapping helper under `apps/rider/src/features/ride/` and unit-test it (no
  client-side arithmetic on fare fields).

## Scope

- Render the receipt fields returned by the API: base fare, distance fare, time fare, conditions /
  surge multiplier, grade uplift when present, region/currency context, and the final total, using
  the shared money formatter and API major units.
- Keep the final charge as the single primary number; do not show a quoted-vs-charged comparison and
  do not compute fare fields client-side.
- Keep the receipt read-only and independent from the active ride's quote/route state; loading and
  error states must be explicit. The current `App.tsx` already fetches the receipt and passes a
  `receiptError`; a `Retry` action may be added as an optional callback and wired by the follow-up
  integration agent if it is not part of this change.
- Expose this receipt view from both the completion flow and `[history]`'s receipt detail; do not
  mutate `ride`, `stops`, quote, or stage while reading a past receipt.
- Keep the rating entry (`rider-receipt-rate`) and Done action intact; the rating plan owns the
  rating sheet.

## Selectors

Keep `rider-receipt`, `rider-receipt-total`, `rider-receipt-rate`, and `rider-receipt-done`. Add
the breakdown rows as stable IDs (for example `rider-receipt-base`, `rider-receipt-distance`,
`rider-receipt-time`, `rider-receipt-conditions`, `rider-receipt-uplift`) to
`design/specs/e2e-contract.md` before implementation.

## Invariants

- Total and line items come only from the receipt API; never sum or round client-side.
- `currency` from the API controls formatting; no hardcoded symbol or whole-unit rounding.
- A receipt error keeps the screen usable and offers Retry; no invented line items.
- Reading a receipt never calls `POST /rides`, location ping, or destination-change endpoints.

## Verification

```bash
npm run lint && npm run test:unit && npm run design:parity
npm run build:apps && npm test
npm run test:android   # native Windows emulator host only
```
