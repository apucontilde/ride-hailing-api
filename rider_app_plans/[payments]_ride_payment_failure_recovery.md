---
tag: payments
status: open
depends_on: ["landed Expo rider thin loop (STATUS.md)", "[payments]_rider_payment_methods.md", "api_plans [payments]_ride_payment_lifecycle.md", "api_plans 03_[payments]_payment_contract_sync.md"]
---

# Rider: Ride payment selection and failed-payment recovery

## Goal

Use the ride's payment-method link in the rider app: show and change the selected method before
completion, surface a failed payment honestly, and let the rider change the method and retry.

## Scope

- Active trip / matching screen: show the ride's selected payment method from API data (or the
  existing no-method state). While the ride is open (or completed and not yet `paid` after the
  settled recovery policy), offer "Change payment method" backed by
  `PUT /api/v1/rides/:id/payment` with `{"payment_method_id":"<uuid>"}` or `null` to unlink; update
  local ride state only from the response.
- Completion / receipt: render `payment_status` (`pending`, `paid`, `failed`) as returned by the API.
  When `failed`, show `payment_failure_reason` only through the fixed public-code mapping (never raw
  server text), surface a recovery action, and allow choosing another saved method through the same
  PUT.
- Explicit retry calls `POST /api/v1/rides/:id/payment/attempts` and reflects the returned ride
  outcome. `409` means not retryable/already paid/attempt in progress; `503 PAYMENT_UNAVAILABLE`
  means retrying is not available (non-retryable) and must be shown honestly.
- Do not hide the receipt or block the completed trip because a payment failed; the backend keeps
  completion and the driver credit independent.

## Selectors

Add and lock in `design/specs/e2e-contract.md` before UI work:
`rider-ride-payment-method`, `rider-ride-payment-change`, `rider-ride-payment-status`,
`rider-ride-payment-failed`, and `rider-ride-payment-retry`.

## Invariants

- No client-side retry loop that could double-charge; one explicit retry action per rider intent.
- A failed payment is never rendered as paid and never hides the completion state.
- Payment method selection stays API-driven; no synthetic card/wallet display values.
- Preserve existing request-ride, trip, and receipt selectors.

## Verification

```bash
npm run lint && npm run test:unit && npm run design:parity
npm run build:apps && npm test
npm run test:android   # native Windows emulator host only
```
