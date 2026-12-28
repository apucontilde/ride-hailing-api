---
tag: rating
status: open
depends_on: ["landed Expo rider thin loop (STATUS.md)", "[receipt]_rider_receipt_breakdown.md"]
---

# Rider: Rate the driver

## Goal

Replace the hardcoded "Rate driver 5 of 5" receipt action with a real, accessible 1–5 rating flow
that supports an optional comment and never double-submits.

## Definition of ready (implementation notes)

- `POST /api/v1/rides/:id/rate` expects body `{ score: integer 1..5, comment?: string }` (the
  generated `HandlerRateRideRequestSchema` at `packages/api-client/src/generated/schemas.ts:428-431`).
  Extend `RiderApi.rate(rideId, score, comment?)` in `apps/rider/src/services/api.ts` accordingly;
  do not change the wire field name from `score`.
- Replace `handleRate`'s hardcoded score `5` in `apps/rider/App.tsx` with a `RatingSheet`/screen
  owned by the rider features layer (reuse `Sheet`/`Button`/`TextField` or a role-agnostic primitive
  only if it is shared by both apps). A simple `1..5` accessible control, optional comment, submit,
  error row, and submitted state satisfies the POC.
- The receipt action remains `rider-receipt-rate`; only the label/behavior changes after a real
  submission. Keep `rider-receipt-done` independent.
- Use `GET /api/v1/rider/ratings` only where a real history surface needs read-back; do not add
  invented rating data. Add unit coverage for score bounds, empty comment handling, and the
  no-double-submit guard. Selectors are in `design/specs/e2e-contract.md`.

## Current state

`apps/rider/src/features/ride/ReceiptScreen.tsx:41-45` always labels the action `Rate driver 5 of 5`
and `apps/rider/App.tsx:392,395-402` calls `riderApi.rate(ride.id, 5)` directly with no score
selection, comment, or duplicate guards.

## Scope

- Add a rating sheet or screen reached from the completed-trip receipt (and reused by the ride
  history detail once `[history]` lands) with a 1–5 score control and an optional comment field.
- Submit `POST /api/v1/rides/:id/rate` with the documented body, including the field name `score`
  (not `rating`) and optional `comment`; use the generated client.
- Keep the sheet open with a retryable error on failure; lock the submit control while in flight and
  show an explicit "already rated" state from the API or per-ride guard.
- Load prior ratings from `GET /api/v1/rider/ratings` where a history surface needs them; never
  fabricate a read-back rating.
- Keep the receipt Done action independent: a failed rating must not prevent closing the receipt.

## Selectors

Add `rider-rating`, `rider-rating-score-1` through `rider-rating-score-5`, `rider-rating-comment`,
`rider-rating-submit`, `rider-rating-submitted`, and `rider-rating-error` to
`design/specs/e2e-contract.md` before implementation. Keep `rider-receipt-rate` as the entry point.

## Invariants

- Scores are integers 1–5 and the API owns validation; no default 5-star submission.
- No duplicate rating write from a double tap or retry; a failed write is never announced as
  submitted.
- Receipt totals and the booking flow remain read-only from the rating surface.
- Touch targets, contrast, and announcement semantics follow the visual/a11y plan.

## Verification

```bash
npm run lint && npm run test:unit && npm run design:parity
npm run build:apps && npm test
npm run test:android   # native Windows emulator host only
```
