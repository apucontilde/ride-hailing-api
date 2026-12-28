---
tag: promotions
status: open
depends_on: ["landed [errors] HTTP contract (api_plans/STATUS.md)", "landed [fare] pricing engine (api_plans/STATUS.md)"]
---

# API: Rider promotions and promo codes — remaining integration (partial)

**Landed (api_plans/STATUS.md `[promotions]`):** persisted region-aware `promotions` schema with
migration 042 (integer cents, effective window, region/currency/vehicle/new-rider/min-fare rules,
max/per-rider limits, self-healing legacy table), idempotent race-safe redemption ledger with
outbox event, rider `GET /api/v1/promotions` (cursor-paginated) and `POST /api/v1/promotions/apply`
(quote evaluation or ride redemption), standard error envelopes, generated contract/docs, and
admin service/repository management hooks (no admin HTTP routes by design).

## Remaining scope

- Couple an applied promotion to the actual booking/final charge through an explicit discount
  ledger/breakdown so estimates, ride creation/completion and receipt/payment breakdowns never
  silently drift: consume the landed redemption/outbox seam in ride/fare/payment integration,
  preserve final-charge-only wire discipline and receipt contract, and add end-to-end tests
  (apply → quote/ride charge → completion/receipt ledger, retries/concurrency, region/currency
  rejection).
- Decide and document receipt discount-breakdown exposure where the receipt/fare contract allows it
  (coordinate with `[fare]_tax_fees_currency.md` if general breakdown lands there).
- Admin promotion HTTP transport/scopes/audit stay in `01_[admin]_admin_ops_apis.md`; app adoption
  stays in `rider_app_plans/[promotions]_rider_promotions.md` once the quote/ride breakdown contract
  is available.

## Acceptance criteria for remainder

- Promo-discounted totals are server-authoritative integer cents, idempotent and race-safe through
  quote/ride/completion/receipt; no client-side or silent fare mutation; contract/client/docs updated
  through the contract pipeline.
