---
tag: tips
status: open
depends_on: ["landed Expo rider thin loop (STATUS.md)", "[receipt]_rider_receipt_breakdown.md", "[payments]_rider_payment_methods.md", "api_plans [tips]_rider_tips.md", "api_plans [features]_opt_in_feature_flags.md"]
---

# Rider: Post-trip tipping

## Goal

Let a rider add a tip after a completed ride without faking a payment.

## Backend prerequisite

`POST /api/v1/rides/:id/tip` is persisted and idempotent per `api_plans/[tips]_rider_tips.md` and
the contract sync in `03_[payments]_payment_contract_sync.md` (`201` first create, `200` replay;
accounting record only, no external charge). **Tips are opt-in**: the app must read the capability
from `GET /api/v1/version` (`features.tips`, with the ride's fare region when available) and hide
the entire tip entry point while disabled; the backend returns `404` when disabled. Feature-flag
work is defined in `api_plans/[features]_opt_in_feature_flags.md`.

## Scope

- Gate the tip UI on `GET /api/v1/version` feature capability; do not show a tip entry when tips are
  disabled for the current context.
- Add an optional tip entry to the completed-trip receipt surface, using preset amounts derived from
  the API's currency and the ride total, plus a custom amount that is validated as positive money.
- Submit through `POST /api/v1/rides/:id/tip` with an `Idempotency-Key` where the backend contract
  requires it; show server success and failure messages verbatim.
- Never show a "tip sent" state until the API confirms; never pre-fill or invent a tip amount.
- Keep the Done action available without tipping; a tip failure must not block the receipt or trap
  the rider on the screen.

## Selectors

Add `rider-tip`, `rider-tip-amount-<cents>`, `rider-tip-custom`, `rider-tip-submit`,
`rider-tip-sent`, and `rider-tip-error` to `design/specs/e2e-contract.md` before implementation.

## Invariants

- No tip is computed or charged client-side; all amounts are API-confirmed and rendered in the API
  currency.
- The receipt's final charge is never changed client-side by the tip UI; any updated total comes
  from the API.
- Requesting a ride is out of scope for this plan; receipts remain readable without a tip.
- Retrying a timed-out tip must not double-charge.

## Verification

```bash
npm run lint && npm run test:unit && npm run design:parity
npm run build:apps && npm test
npm run test:android   # native Windows emulator host only
```
