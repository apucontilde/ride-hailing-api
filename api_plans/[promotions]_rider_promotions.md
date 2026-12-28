---
tag: promotions
status: open
depends_on: ["landed [errors] HTTP contract (api_plans/STATUS.md)", "landed [fare] pricing engine (api_plans/STATUS.md)"]
---

# API: Rider promotions and promo codes

## Goal

Replace the promotions stubs with persisted, region-aware promotions and idempotent redemption,
without changing the fare engine's final-price-only contract.

## Scope

- Schema (append-only migration): `promotions` (code/slug, display name/description, region scope,
  eligible rider/vehicle/ride rules, discount type `fixed_cents` or `percentage_bps`, caps,
  `min_fare_cents`, `effective_from`/`effective_to`, active/archived, max redemptions, per-rider
  redemption limit), `promotion_redemptions` (promotion_id, rider_id, ride_id UNIQUE, idempotency
  key, discount_cents, status, timestamps). All money is integer cents.
- Rider API: `GET /api/v1/promotions` (available for caller/region/time, cursor-paginated) and
  idempotent `POST /api/v1/promotions/apply`; validate code/eligibility/stacking/region/time and
  return the evaluated discount or a stable public error (`404`/`409`/`422` as appropriate).
- Couple redemption to ride creation/completion transactionally or via the outbox/payment ledger
  plan; never double-apply a promo under retries/concurrency, and never let a promo silently alter
  the final charge except through an explicit discount ledger/breakdown field. Preserve the
  final-charge-only wire discipline and include discount breakdown only where the receipt contract
  explicitly allows it.
- Admin promotion management belongs to the admin ops plan; seed no broad defaults without product
  approval.

## Acceptance criteria

- Promo eligibility/redemption is region- and time-aware, integer-cents based, idempotent, and
  race-safe; tests cover expired/region-mismatched/over-limit/duplicate/concurrent redemption.
- Contract/client/docs updated through the contract plan; app plan
  `rider_app_plans/[promotions]_rider_promotions.md` consumes the real API instead of stubs.
