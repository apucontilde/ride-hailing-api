---
tag: rides
status: open
depends_on: ["landed payment domain/ledger (api_plans/STATUS.md [payments])"]
---

# API: Cancellation fees and explicit cancellation reasons

## Goal

Make cancellation policy explicit: capture who cancelled and why, apply a documented fee policy,
and account for any fee through the payment/ledger domain instead of ad-hoc float columns.

## Scope

- Add a canonical cancellation-reason code catalog (rider/driver/system; e.g.
  `rider_changed_plan`, `driver_unavailable`, `driver_no_show`, `rider_no_show`, `safety`,
  `payment`, `other`) plus optional note; persist on the ride/cancellation event and return through
  ride/history/receipt DTOs. Reject unknown codes with 422.
- Define the fee policy (time/distance/status/region-aware; free-cancellation window; rider vs
  driver/system fault; whether `driver_arrived` wait time triggers a fee) and store fee amounts as
  integer cents (or ledger entries) aligned with `[payments]_payment_domain_model.md`; do not
  use float accounting.
- Make cancellation mutation conditional/atomic via the shared transition pattern
  (`[consistency]_conditional_transitions_and_outbox.md` and
  `api_plans/STATUS.md [rides]`); cancellation idempotency must not double-assess a fee.
- Charge/authorize any fee through the payment domain (ledger entry + attempt/status) and expose
  fee/reason on the receipt; late payment failure follows the payment failure/retry policy.
- Config/region policy for fee amounts and free-cancellation windows; admin/reporting visibility
  through the admin plan if operations need it.

## Tests / acceptance

- Table tests for every reason/actor/state combination and fee-policy boundary; concurrent cancel
  requests charge at most once; cross-region fee config isolation; no fee ledger/audit row when the
  policy says free; verification with `go test -count=1 ./...`, `make test-integration`, `make lint`.
