---
tag: promotions
status: open
depends_on: ["landed Expo rider thin loop (STATUS.md)", "landed rider request screen (STATUS.md)", "api_plans [promotions]_rider_promotions.md"]
---

# Rider: Promotions and promo codes

## Goal

Let a rider see available promotions and apply a real promo code to a booking quote, with no fake
discounts.

## Backend prerequisite

Promotions are planned as persisted region-aware records in `api_plans/[promotions]_rider_promotions.md`.
That API plan defines eligibility, idempotent apply semantics, and how discounted fares appear in
`POST /api/v1/estimates/price` / `POST /api/v1/rides` before this app can show a real reduced
total. Do not treat the current stub response as real promotion data.

## Scope

- Add a promo-code entry and an available-promotions list to the request-ride screen, using the
  generated client only.
- Submit the code with `POST /api/v1/promotions/apply`; render the server's success/error message
  verbatim. Never compute a discount client-side or show a total the quote API did not return.
- Keep the promo state tied to the current quote; pickup/destination/stop changes invalidate it and
  the quote is re-requested according to the backend contract.
- Support loading and retryable error states; keep the request button disabled while a promotion
  application is in flight.

## Selectors

Add `rider-promo`, `rider-promo-input`, `rider-promo-apply`, `rider-promo-clear`,
`rider-promo-list`, `rider-promo-error`, and `rider-promo-applied` to
`design/specs/e2e-contract.md` before implementation.

## Invariants

- Gate all promo UI behind `GET /api/v1/version` `features.promotions.enabled` (global-only
  `FEATURE_PROMOTIONS_ENABLED`, on or off for every region together); when off hide entry points
  and do not call promo endpoints (they answer 404).
- Never hardcode a discount, currency, or promo result; only API-returned totals and messages are
  rendered.
- A failed apply never leaves a previous promo marked as applied.
- Promo changes never bypass the normal pickup/drop-off/stop validation or the route-honesty rules.
- No app calls to the stub endpoints are considered shipped until the backend plan lands.

## Verification

```bash
npm run lint && npm run test:unit && npm run design:parity
npm run build:apps && npm test
npm run test:android   # native Windows emulator host only
```
