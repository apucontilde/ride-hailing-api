---
tag: receipt
depends_on: ["landed fare tax/fee/currency + receipt breakdown (api_plans/STATUS.md [fare] [payments])"]
status: open
---

# Driver: render the complete driver-safe receipt breakdown

## Goal

Bring the driver receipt up to the current API receipt breakdown contract: render itemized
tax/fee lines, discount, subtotal, total and the driver-safe grand total from integer minor
units, with no client arithmetic and no rider payment/tip leakage.

## Backend contract (landed)

- `GET /api/v1/rides/:id/receipt` returns `receipt.breakdown` with `currency`,
  `minor_unit_exponent`, `base_fare_minor`, `distance_fare_minor`, `time_fare_minor`,
  `subtotal_minor`, `tax_minor`, `tax_added_minor`, `tax_included_minor`, `fees_minor`,
  `discount_minor`, `total_minor`, `tip_minor`, `grand_total_minor`, and `lines[]` (tax/fee
  entries with server `kind`/`code`/`name`/`amount_minor`/rate metadata). The driver-safe
  projection omits the rider tip (`tip_minor: 0`) and never exposes `receipt.payment`.
- Current driver receipt parses only base/distance/time/grand total (and surge/uplift); it does
  not render the breakdown lines/subtotal/tax/fees/discount/total or server-safe tip context.

## Implementation scope

- `apps/driver/src/core/receipt.ts`: extend `ReceiptSnapshot`/`receiptFrom` with the complete
  integer-minor breakdown fields and `lines[]` using generated types; reject/ignore removed
  legacy float fields; never manufacture missing components or compute totals client-side.
  Preserve `totalMinor`/driver-safe semantics (`tip_minor` as provided by API, normally 0;
  payment summary intentionally absent).
- `apps/driver/src/features/payment/ReceiptScreen.tsx` and
  `apps/driver/src/core/honesty.ts`: render the expanded breakdown rows in the existing
  receipt hierarchy: subtotal, itemized tax/fee lines, discount, tax/fee summaries, total, and
  driver-safe grand total with API currency + `minor_unit_exponent` via shared `formatMinor`.
  Keep the single final `Total` rule (no duplicate total or quoted-vs-charged line), completion
  Done/rating behavior, read-only rider payment-status section, and earnings card untouched.
- No driver payment summary from `receipt.payment`; if a payload unexpectedly contains payment
  fields, do not render or retain them.
- Update `design/specs/e2e-contract.md` selectors before implementation (e.g.
  `driver-receipt-subtotal`, `driver-receipt-tax`, `driver-receipt-fee-<code>`,
  `driver-receipt-discount`, `driver-receipt-tip`, preserving existing `driver-receipt*` IDs);
  update DriverLedgerStates Storybook compositions (light/dark, 390/412, 200% text) and
  regenerate baselines intentionally.

## Tests / verification

- Unit tests for driver receipt parsing/rendering: complete minor-unit fields, multiple tax/fee
  lines, discount/subtotal/total/grand total, legacy float omission, driver-safe missing tip/
  payment fields, malformed/missing optional fields fail safely, and no client arithmetic.
- Update driver receipt/rating/honesty tests and test-kit fixtures; preserve all existing
  selectors and rating/payment-status behavior.
- `npm run lint`, `npm run test:unit`, `npm run design:parity`, `npm run visual:baselines`,
  `npm run build:apps`, `npm run api:check`; Android Maestro gates remain Windows-host only per
  `AGENTS.md` fact 1.
