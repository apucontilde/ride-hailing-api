---
tag: payments
status: open
depends_on: ["landed Expo driver thin loop (STATUS.md)"]
---

# Driver: Read-only payment status on receipt

## Goal

Show the rider's ride payment status on the driver receipt as read-only information, per the
settled product decision. The driver does not choose, change, or retry payment methods.

## Backend prerequisite

Ride JSON already carries additive `payment_status` (`pending`/`paid`/`failed`),
`payment_failure_reason`, and payment timestamps (`internal/model/ride.go`; API payment lifecycle
plan). `GET /api/v1/driver/rides/:id` returns that ride JSON (after ownership authorization); the
`GET /api/v1/rides/:id/receipt` response currently carries fare breakdown + additive `tip_amount`
only. This plan therefore reads payment status from the ride detail, not the receipt payload; no
driver API mutation or payment route is added.

## Scope

- Extend the driver completion load (`apps/driver/App.tsx` `loadCompletion`) to fetch
  `driverApi.getRideById(rideId)` in parallel with `getReceipt` and `getEarnings`, and pass the
  parsed payment status into the receipt snapshot/screen. Keep the existing receipt totals/earnings
  units unchanged.
- Extend `apps/driver/src/core/receipt.ts` with a safe parser for the ride's `payment_status` and
  `payment_failure_reason` (public code mapping only) while keeping `receiptFrom` focused on fare
  fields.
- On `apps/driver/src/features/payment/ReceiptScreen.tsx`, add a read-only payment status row:
  - `pending`: "Payment pending"
  - `paid`: "Paid"
  - `failed`: "Payment failed" plus mapped public failure text (never raw server/provider text)
  - missing/legacy field: no row or "Not reported" (match existing honesty conventions; do not
    fabricate paid status).
- Ensure payment-status loading failure does not delay or block the completion/rating flow and does
  not alter driver earnings; handle it honestly (no row/"not reported", not a fake paid status).
- Add unit tests for ride/payment parsing and rendered statuses; update driver story/baseline
  coverage if the shared component changes.

## Selectors

Add/lock in `design/specs/e2e-contract.md` before UI work:
`driver-receipt-payment-status`, `driver-receipt-payment-failed`.

## Invariants

- Read-only: no "retry payment" or payment-method controls in the driver app.
- Never display `paid` unless the API says `paid`; never display raw provider error strings.
- Driver earnings remain integer cents and are unaffected by rider payment state.

## Verification

```bash
npm run lint && npm run test:unit && npm run design:parity
npm run build:apps && npm test
npm run test:android # native Windows emulator host only
```
