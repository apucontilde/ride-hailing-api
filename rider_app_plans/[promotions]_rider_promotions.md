---
tag: promotions
status: deferred
depends_on: ["api_plans/[promotions]_rider_promotions.md"]
---

# Rider: pre-booking promo-code application (remaining, deferred)

> **Status: 🟠 DEFERRED (owner decision, 2026-12-29).** Pre-booking promotion work is
> paused until the deferred API promo contract is resumed. Landed list/open-ride
> apply/quote evaluation remain in place; no new promotion wiring is active.
> **Numbering exception:** unnumbered as the rider half of the deferred owner pair with
> `api_plans/[promotions]_rider_promotions.md` (both paused 2026-12-29), not an active
> dependency chain stage; recorded in `rider_app_plans/STATUS.md` Open plans.

The rider promotions list, open-ride apply/redeem, non-mutating quote evaluation, capability gate
(`features.promotions.enabled` fail closed), integer-minor display, idempotency-key handling and
receipt `discount_minor` rendering are landed in
`apps/rider/src/features/promotions/*` and summarized in `rider_app_plans/STATUS.md` `[promotions]`.

## Remaining scope

- Wait for the API pre-booking promo contract in `api_plans/[promotions]_rider_promotions.md`
  (pre-booking `promo_code` input + reservation/expiry/idempotency semantics on quote/ride
  creation; `/estimates/price` is currently undiscounted).
- Once that contract and generated client land, wire promo-code entry into the pre-booking quote
  and ride-creation path, showing only server-returned integer-minor totals/discounts, preserving
  quote-context invalidation, explicit retry/error states, and the same global feature gate. Do not
  fabricate or locally compute a discounted pre-booking quote.
- Update selectors/Storybook/tests and rerun lint, unit, design, visual, build and API checks.
