---
tag: rating
status: open
depends_on: ["landed Expo rider + driver thin loops (STATUS.md)", "landed rider rating surface (STATUS.md)"]
---

# Shared rating UI parity for rider and driver receipts

## Goal

Make the post-trip rating experience look and behave the same in the rider and driver apps. The
only differences should be role-specific copy and the API endpoint the app calls; the layout,
controls, defaults, errors, loading state, and submitted state should come from one shared
role-agnostic primitive.

## Current differences (verified)

| Aspect | Rider | Driver |
| --- | --- | --- |
| Container | `RatingSheet` wraps a shared `Sheet` titled `Rate your driver`, eyebrow `TRIP RATING`, density compact — `apps/rider/src/features/ride/RatingSheet.tsx:37-87` | Inline footer inside `KeyboardAvoidingView`, no `Sheet` title/eyebrow, density comfortable — `apps/driver/src/features/payment/ReceiptScreen.tsx:170-251` |
| Entry action | Secondary `rider-receipt-rate` button outside the sheet: `Rate driver` → `Close rating` → `Rated X of 5` — `apps/rider/src/features/ride/ReceiptScreen.tsx:88-103` | Primary `driver-rate-rider` button toggles the inline form: `Rate rider` → `Close rating` → `Rating submitted` — `apps/driver/src/features/payment/ReceiptScreen.tsx:185-206` |
| Initial score | No score selected; Submit disabled until a star is chosen — `RatingSheet.tsx:21,28,81`; `rating.ts:28-34` | Defaults to `5`; Submit enabled immediately — `ReceiptScreen.tsx:18,33,239-247` |
| Comment field | Placeholder `What should we know about the ride?`, compact density — `RatingSheet.tsx:67-74` | Placeholder `What should the rider know?`, comfortable density, explicit text scale — `ReceiptScreen.tsx:230-238` |
| Error display | Dedicated `ErrorRow` inside the rating (`rider-rating-error`) — `RatingSheet.tsx:75` | Reuses the receipt's top-level `appError`/completion `ErrorRow`; no rating-specific error slot — `ReceiptScreen.tsx:165-167` |
| Double-submit guard | `inFlightRef` plus `busy`/`submitted` — `RatingSheet.tsx:23,26-35` | Only `busy`; no local in-flight ref — `ReceiptScreen.tsx:49-56` |
| Submitted state | `rider-rating-submitted` live-region text remains inside the sheet; form stays visible | `driver-rating-submitted` live-region text replaces the form; button disabled with `Rating submitted` — `ReceiptScreen.tsx:185-249` |
| Success button copy | `Rated X of 5` | `Rating submitted` |
| Selectors | `rider-rating`, `rider-rating-score-1…5`, `rider-rating-comment`, `rider-rating-submit`, `rider-rating-submitted`, `rider-rating-error`, `rider-receipt-rate` | `driver-rate-rider`, `driver-rate-score-1…5`, `driver-rate-comment`, `driver-rate-submit`, `driver-rating-submitted`; no rating error selector |

Both call the same wire shape (`{ score: integer 1..5, comment?: string }`) through their role
endpoints (`POST /rides/:id/rate` vs `POST /driver/rides/:id/rate`).

## Target shared design

1. Extract a role-agnostic rating component into `packages/ui` (working name `RatingSheet` or
   `RatingForm`; reuse existing `Sheet`, `Button`, `IconButton`, `TextField`, `ErrorRow`, tokens,
   and text-scale props). It takes copy/selector props, never checks `role`.
2. Both apps render the same visual hierarchy:
   - a `Sheet` titled `Rate your driver` / `Rate rider`, eyebrow `TRIP RATING`;
   - one 1–5 star row with the same selected/filled/disabled styling and touch targets;
   - one optional comment field with the same shared placeholder (or a role-supplied copy prop
     that keeps the same structure);
   - a dedicated error row inside the rating on failure, with a retryable submit;
   - the same Submit button, busy copy (`Submitting…`), disabled rules, and submitted live-region
     copy (`Rating submitted`).
3. Unify interaction semantics:
   - start with **no score selected** in both apps (remove the driver's default 5 so no accidental
     5-star submit is possible); Submit is disabled until 1–5 is chosen;
   - one single-flight guard in the shared primitive (not per app) so double taps/retries cannot
     double-write;
   - after success, both show the same submitted/rated state and keep the receipt usable; a failed
     rating never announces success and never blocks the receipt Done action.
4. Keep role-specific copy only where meaning differs (`Rate your driver`/`Rate rider`; a comment
   hint if product copy insists), and keep each app's existing API call (`riderApi.rate` /
   `driverApi.rateRider`) and error mapping outside the shared UI primitive.
5. Preserve all currently committed selectors. If a unified error/entry selector is needed for the
   driver, add it to `design/specs/e2e-contract.md` before implementation (candidate:
   `driver-rating-error`; keep `driver-receipt`'s completion error separate from rating errors).
6. Update the shared Storybook rating stories (`DriverLedgerStates` and rider receipt/rating
   composition) so both roles are represented with the same primitive, then regenerate the
   dual-mode baselines after review.

## Out of scope

- No backend route, payload, or validation changes.
- No new rating read-back/history UI unless a separate plan asks for it; this plan is visual and
  behavioral parity only.
- No new design language or raw color/design literals outside tokens.

## Verification

- Unit tests for the shared component: no default score, score bounds, comment trimming/empty
  omission, single-flight no-double-submit, failure error row, submitted state, and role copy props.
- Rider and driver tests still cover `rider-*` / `driver-*` selectors and rate API calls.
- `npm run lint && npm run test:unit && npm run design:parity && npm run visual:baselines`
- `npm run build:apps && npm test`
- `npm run test:android` only on the native Windows emulator host (`AGENTS.md` fact 1).

## Cross-domain note

This is the shared owner plan for both apps, following the landed shared-map-markers convention;
`driver_app_plans/STATUS.md` references it by path. The rider rating surface is landed in
`rider_app_plans/STATUS.md [rating]`; this plan is the parity follow-up.
