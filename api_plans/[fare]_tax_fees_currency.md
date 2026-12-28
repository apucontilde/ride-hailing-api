---
tag: fare
status: open
depends_on: ["landed [fare] pricing engine (api_plans/STATUS.md)", "landed [errors] HTTP contract (api_plans/STATUS.md)"]
---

# API: Tax, fees, and currency precision policy

## Goal

Define how taxes, regulatory/platform fees, discounts, and multi-currency rounding work before
adding new money features or markets; keep accounting integer-cents exact and display conversion
explicit.

## Scope

- Money policy: all persistence/accounting/ledger amounts are integer minor units (`*_cents` or
  currency-specific minor units) with explicit currency; no new float money columns. Define
  conversion/precision and rounding (half-up per component vs total, tax rounding order) and prevent
  double rounding; API display major units may be derived once at the boundary only.
- Schedule/model: per-region/versioned tax and fee rules (rate basis points or fixed cents, taxable
  base, effective dates, inclusive/exclusive tax, rounding mode, jurisdiction/region FK, currency
  consistency). Keep `fare_rates` and `fare_regions` versioning semantics; never mutate historical
  charges.
- Receipt/ledger: additive breakdown fields for fare, tax, fees, discounts, tip, total (all
  reconciling to the same integer cents); update receipt/DTO/guide/docs via contract plan. Tax/fee
  changes create new versioned rows effective-dated like rate cards; existing rides keep booked
  rules.
- Currency expansion: validate `FARE_CURRENCY`/region currency and minor-unit exponents (e.g. JPY 0,
  KWD 3) instead of assuming 2 decimals; reject cross-currency mismatches in fee/tax/ledger/payment
  attempts. Define behavior for prices spanning regions (deferred cross-region trips stay on default
  card as today, with explicit currency checks).
- Tests: table boundaries for rounding/zero-rate/tax-inclusive/exclusive/percentage caps, integer
  conversion, versioned effective dates, receipt reconciliation, and region/currency mismatch
  rejection. Update `RIDER_API_GUIDE.md`/OpenAPI/client via contract plan.

## Acceptance criteria

- Tax/fee rules are region/versioned, integer-exact, and reconcilable from fare components to
  receipt/ledger total with no float drift.
- Currency minor-unit precision is explicit; unsupported currencies fail closed with a documented
  configuration error.
