---
tag: payments
status: open
depends_on: ["03_[payments]_payment_contract_sync.md"]
---

# API: Payment cleanup and plan hygiene (stage 04)

## Goal

Close open API issues **#41, #42** and finish the pre-release cleanup after behavior is locked.

## Scope boundary (parallelization)

- **Owns:** final cleanup and plan/status reconciliation only; runs **after** stages 01–03 and the
  feature-flag/routing plans land (or are explicitly deferred). Do not change behavior already tested
  in earlier stages without a finding in `api_plans/STATUS.md`.

## Work

1. **API/error cleanup (#41)**
   - Move `ErrPaymentMethodNotFound` out of `tip_repo.go` into shared repository errors (or
     `payment_method_repo.go`), update its comment for both tip and ride-payment callers, and update
     imports.
   - Replace the `(model.PaymentMethod, string, error)` validation return with one typed validation
     error (public message + cause) and remove redundant `msg != ""` checks.
   - Finalize `PaymentProcessor`/`ChargeRequest`/`ChargeResult` naming and context/idempotency/result
     semantics from stage 01; remove any leftover compatibility shim from the unreleased old API.
   - Trim/rewrite comments:
     - keep invariants: no fake `paid`, decline does not undo completion/credit, write failures are
       5xx after broadcast, atomic method reset, delete-in-use reason, CAS/idempotency rationale;
     - remove history-style notes (`without changing historical signature`) and noisy navigation
       comments (`TipDriver is implemented ...`), and align the card-expiry comment with the code.
   - Confirm final route/status naming (`PUT /rides/:id/payment`, `POST
     /rides/:id/payment/attempts`, `POST /rides/:id/tip` `201`/`200`) is documented consistently in
     handlers, guide, and plans.

2. **Plan/status reconciliation (#42)**
   - After stages 01–03 pass adversarial verification, condense/land the relevant API plans per
     `skills/plan-management/SKILL.md` (including `[payments]_ride_payment_lifecycle.md`,
     `[payments]_rider_payment_methods.md`, `[preferences]_rider_preferences.md`,
     `[tips]_rider_tips.md`, `[places]_place_details.md` as applicable).
   - Update `api_plans/STATUS.md`, `rider_app_plans/STATUS.md`, `driver_app_plans/STATUS.md`,
     `RIDER_API_GUIDE.md`, and `design/specs/flows.md` so no row claims `StubPayment`/backend stub
     for implemented endpoints and no landed claim says "Go API unchanged" incorrectly.
   - Update rider app plans for the final route/capability contract
     (`[payments]_ride_payment_failure_recovery.md`, `[payments]_rider_payment_methods.md`, tips
     opt-in gating) and add the driver read-only payment-status plan as a linked app dependency.

3. **Rollout flags (linked decision)**
   - The opt-in feature flag work for tips and pgRouting is tracked separately in
     `[features]_opt_in_feature_flags.md`; this stage wires its plan/status references and confirms
     no stale payment/plan copy remains.

## Acceptance criteria

- #41 and #42 can be marked resolved with `file:line` evidence after adversarial review.
- No duplicate/stale old route names, removed sentinel locations, or misleading stub comments remain
  in touched payment/tip code.
- Plan/status files agree with the final code and generated contract.

## Verification

```bash
gofmt -w internal tests && go vet ./...
go test -count=1 ./...
make lint
npm run api:check
# adversarial plan verification for each landing claim
```
