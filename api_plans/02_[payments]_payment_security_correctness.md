---
tag: payments
status: open
depends_on: ["01_[payments]_payment_money_safety.md"]
---

# API: Payment security and correctness (stage 02)

## Goal

Close open API issues **#31, #33, #32, #29, #30, #35, #34** on top of the atomic attempt/method
foundation from stage 01.

## Scope boundary (parallelization)

- **Owns:** authorization/masking/failure-code/status/replay/expiry fixes and their tests on top of
  stage 01. Runs **after** stage 01; do not edit the payment-attempt/resolver files owned by stage
  01 except to consume the new APIs.
- **Does not rename public routes or edit OpenAPI/generated client/guide** (stage 03 owns those), and
  does not edit plan/status docs (stage 04).
- **Cross-plan:** stage 02's ride/receipt checks are the first consumers of the centralized policy
  layer in `[auth]_object_authorization.md`; implement them through that helper where available and
  keep payment metadata projection role-specific.

## Scope and required changes

1. **Ride/receipt authorization (#31)**
   - `GET /api/v1/rides/:id` and `GET /api/v1/rides/:id/receipt` must authorize the authenticated
     caller: allow the ride's rider or its assigned driver; return `404 NOT_FOUND` for every other
     caller (do not leak existence). The receipt must not expose another rider's payment metadata or
     tip amount.
   - Add tests for owner rider, assigned driver, another rider, another driver, and unassigned driver.
   - Check sibling ride read paths that return the same `payment_*`/tip fields while touching this
     code; close any equivalent gap.

2. **PAN/CVV-safe debug logging (#33)**
   - Extend `maskSensitive` in `internal/middleware/debug_logger.go` with at least:
     `card_number`, `pan`, `cvv`, `cvc`, `card_cvc`, `security_code` (case/format variants
     compatible with the existing masker).
   - Add a regression test that a rejected unknown-field payment-method body containing card data is
     redacted in debug output, while normal fields remain readable for debugging.

3. **Public payment failure codes (#32)**
   - Define a fixed public code set (for example `card_declined`, `expired_card`,
     `insufficient_funds`, `processing_error`, `payment_failed`) and validate/map all provider
     errors to it; raw provider text is logged only and never stored in/returned through
     `payment_failure_reason` or a public attempt field.
   - Add DB-level/service-level validation where practical (e.g. CHECK constraint in the next
     append-only migration or a repository-validated enum) and a contract test proving arbitrary
     provider text does not leak.

4. **Completed-pending recovery (#29)**
   - Allow payment-method attach/update and retry for completed rides whose `payment_status != 'paid'`
     (including completed rides with no method), matching the settled product decision. Do not allow
     it on paid rides.
   - Protect payment methods referenced by completed `pending`/`failed` rides from deletion (the
     in-use predicate from stage 01 must include them).
   - Add tests for completed-without-method, completed-pending, completed-failed, completed-paid,
     and method deletion in each state.

5. **Open-ride status allowlist (#30)**
   - Reuse one explicit open-status predicate/constant (`pending`, `accepted`, `driver_arrived`,
     `in_progress`) for payment-method changes instead of `status != completed && status !=
     cancelled`; add the completed non-paid exception from #29.
   - Reject `no_driver_available` with `409 CONFLICT`; add a regression test.

6. **Tip replay ordering and race (#35)**
   - In `TipRepo.CreateTip`, after locking the ride and validating ownership/`completed`, return an
     existing tip **before** validating a newly supplied payment method. A replay with a deleted
     method must return the stored tip.
   - Handle a concurrent payment-method delete/FK failure as a payment-method-not-found/conflict
     response rather than misclassifying it as "ride is not completed"; add tests.

7. **Card expiry validation (#34)**
   - Compare `(expYear, expMonth)` against the current UTC year/month; reject earlier months in the
     current year (keep card expiry semantics documented in the payment-method plan and tests).
   - Update the comment/contract to match the implemented rule; add boundary tests for last month,
     current month, next month, and past years.

## Acceptance criteria

- All seven issue numbers are closed in `api_plans/STATUS.md` only after tests and adversarial
  verification confirm the behavior.
- Every new branch has a unit or DB-backed test; no raw internal error text is public.
- Existing successful behavior and response shapes remain unchanged except for the explicitly
  agreed completed-pending/unlink/status-code changes.

## Verification

```bash
gofmt -w internal tests && go vet ./...
go test -count=1 ./...
make lint
make test-integration
```
