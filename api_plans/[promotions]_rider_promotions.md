---
tag: promotions
status: deferred
depends_on: ["landed [errors] HTTP contract (api_plans/STATUS.md)", "landed [fare] pricing engine (api_plans/STATUS.md)"]
---

# API: Rider promotions and promo codes — remaining integration (partial, deferred)

> **Status: 🟠 DEFERRED (owner decision, 2026-12-29).** Pre-booking promotion work is
> paused. The landed list/apply/redemption/receipt-discount foundation remains in
> service; the pre-booking `promo_code` quote/booking contract and reservation/expiry
> work below are not active.

**Landed (api_plans/STATUS.md `[promotions]`):** persisted region-aware `promotions` schema with
migration 042 (integer cents, effective window, region/currency/vehicle/new-rider/min-fare rules,
max/per-rider limits, self-healing legacy table), idempotent race-safe redemption ledger with
outbox event, rider `GET /api/v1/promotions` (cursor-paginated) and `POST /api/v1/promotions/apply`
(quote evaluation or ride redemption), standard error envelopes, generated contract/docs, and
admin service/repository management hooks (no admin HTTP routes by design).

## Additional landed (ride/receipt discount coupling)

- Ride redemption (`POST /promotions/apply` with `ride_id`) now atomically updates the locked ride's
  explicit integer fare breakdown (`discount_minor`, reconciling `total_minor`/`total_fare`) with the
  redemption ledger row, usage increment and `promotion.redeemed` outbox event; existing booked
  tax/fee rules/lines are preserved, legacy rides derive a reconciling zero-tax/fee breakdown,
  replay never double-applies, drift/nonzero prior discounts fail closed, completion recompute
  preserves the booked discount snapshot (clamped only if actuals fall below it), and receipt
  `receipt.total` stays reconciled with `breakdown.total_minor`. Quote-only `/promotions/apply`
  remains non-mutating; `/estimates/price` remains undiscounted.

## Feature gate

- `FEATURE_PROMOTIONS_ENABLED` (default false) is **global-only**: on or off for all regions
  together. Per-region overrides are not supported for now (no per-region override table; admin
  override routes were removed and will be revisited later). Disabled rider/admin promotion routes
  answer `404 NOT_FOUND`; `/version` exposes `features.promotions.enabled`.

## Remaining scope (partial)

- Pre-booking promo application on `POST /api/v1/estimates/price` / `POST /api/v1/rides` (for
  example a `promo_code` input and reservation/expiry contract) needs a product/DTO decision; until
  then riders apply a code to an existing open ride or evaluate a quote via `/promotions/apply`,
  and the app plan remains gated on that contract.
- Admin promotion HTTP transport/scopes/audit are landed in `api_plans/STATUS.md` `[admin]`
  (`/api/v1/admin/promotions` CRUD/archive); driver payout absorption of platform-funded
  discounts remains a separate product decision.

## Acceptance criteria for remainder

- Promo-discounted quote/booking totals are server-authoritative integer cents with a documented
  pre-booking reservation/idempotency contract, no client-side or silent fare mutation, and
  contract/client/docs updated through the contract pipeline.
