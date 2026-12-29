---
tag: receipt
depends_on: ["landed fare tax/fee/currency + receipt breakdown (api_plans/STATUS.md [fare] [payments])"]
status: open
---

# Rider: render the complete receipt breakdown and ledger payment summary

## Goal

Bring the rider receipt screen up to the current API receipt contract: render every
reconciling integer-minor-unit breakdown component/line returned by the API and the additive
owner-rider `receipt.payment` ledger summary without client-side arithmetic, fabricated zeros,
or legacy float fields.

## Backend contract (landed)

- `GET /api/v1/rides/:id/receipt` returns `receipt.breakdown` as the only receipt money shape:
  `currency`, `minor_unit_exponent`, `base_fare_minor`, `distance_fare_minor`,
  `time_fare_minor`, `subtotal_minor`, `tax_minor`, `tax_added_minor`, `tax_included_minor`,
  `fees_minor`, `discount_minor`, `total_minor`, `tip_minor`, `grand_total_minor`, and
  `lines[]` (each tax/fee line carries `code`, `kind`, `currency`, `rate_type`, `rate_bps`/
  `fixed_minor`, `taxable_base`, `inclusive`, `rounding_mode`, `amount_minor`, plus optional
  `rule_id`/`name`/`jurisdiction`). The reconciliation equalities are server-guaranteed; a ride
  with no stored breakdown/currency fails closed as `500 INTERNAL`.
- `receipt.payment` is additive and owner-rider only (omitted when no payment obligation exists):
  `payment_id`, `status`, `amount_cents`, `captured_cents`, `refunded_cents`,
  `chargeback_cents`, `adjustment_cents`, `net_cents`, `currency` (ledger-derived integer cents;
  driver receipts omit it). `receipt.cancellation` is owned by the cancellation app plan.
- Existing rider UI currently renders base/distance/time/conditions/uplift/grand total only and
  ignores `subtotal_minor`/tax/fee/discount/tip/lines and `receipt.payment`.

## Implementation scope

- `apps/rider/src/features/ride/receiptBreakdown.ts`:
  - Parse the complete breakdown safely using generated types; preserve existing omission of
    absent optional fields and never synthesize missing money.
  - Render `subtotal` only when it is part of the server breakdown; render itemized tax/fee
    `lines` grouped or labeled from server `kind`/`name`/`code`/`amount_minor` (including tax
    inclusive/exclusive/exempt context if supplied; do not recompute rate math or tax).
  - Render `fees_minor`, `tax_minor`/tax-added/included summary where present, `discount_minor`
    (promotion discount), `tip_minor`, `total_minor`, and `grand_total_minor` with the receipt
    `currency` + `minor_unit_exponent` via shared `formatMinor`; preserve the server
    reconciliation and never show a client-calculated total.
  - Keep `conditions` multiplier and `grade_uplift_pct` rows; legacy float fields are ignored/
    rejected as today.
- `apps/rider/src/features/ride/ReceiptScreen.tsx`: render the expanded rows with tokenized
  layout matching the existing receipt hierarchy; keep receipt loading/error/Retry, tip section,
  rating, and cancellation-section ownership unchanged.
- Add an owner-rider **payment summary** section from `receipt.payment` when present: map known
  service statuses (`pending`, `processing`, `authorized`, `paid`, `failed`,
  `partially_refunded`, `refunded`, `disputed`, `chargeback`, `cancelled`) to honest copy,
  format ledger totals with the receipt currency/exponent, show captured/refunded/chargeback/
  adjustment/net only from API values, and never claim `paid` unless the API status says so.
  If the section is absent, omit it (do not fabricate). This is read-only accounting display;
  payment-method changes/retries remain in the existing payment section.
- Update `design/specs/e2e-contract.md` with the new receipt row/payment-summary selectors before
  implementation (e.g. `rider-receipt-subtotal`, `rider-receipt-tax`,
  `rider-receipt-fee-<code>`, `rider-receipt-discount`, `rider-receipt-tip`,
  `rider-receipt-payment-summary`), preserving all existing `rider-receipt*` selectors.
- Update Storybook rider receipt compositions (light/dark, 390/412, 200% text) for tax/fee/
  discount/tip and payment-summary states; regenerate baselines intentionally.

## Tests / verification

- Unit tests for complete breakdown mapping: always-present components, multiple tax/fee lines,
  inclusive/exclusive labels, discount/tip/grand-total rows, no legacy float money, invalid/
  missing fields omitted or fail safely, and `receipt.payment` status/totals mapping (including
  omitted section and driver-safe projection without payment).
- Screen tests for receipt rendering, payment summary, Retry/error, rating/tip coexistence, and
  selector preservation; adapt test-kit fixtures to current breakdown/payment shapes.
- `npm run lint`, `npm run test:unit`, `npm run design:parity`, `npm run visual:baselines`,
  `npm run build:apps`, `npm run api:check`.
