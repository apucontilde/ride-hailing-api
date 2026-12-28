---
tag: payments
status: open
depends_on: ["landed Expo rider thin loop (STATUS.md)", "[profile]_rider_profile.md", "[request]_rider_request_ride_screen.md", "api_plans [payments]_rider_payment_methods.md"]
---

# Rider: Payment methods

## Goal

Give the rider a real payment-method surface that the request-ride screen can select from, instead
of the backend's current payment stub.

## Backend prerequisite

`GET /api/v1/rider/payment-methods`, `POST /api/v1/rider/payment-methods`, and
`DELETE /api/v1/rider/payment-methods/:id` are persisted rider-scoped endpoints
(`api_plans/[payments]_rider_payment_methods.md`). Ride linkage, pre-completion updates, and failed
payment recovery are defined in `api_plans/[payments]_ride_payment_lifecycle.md` and tracked for the
app in `[payments]_ride_payment_failure_recovery.md`. The app must not render fake card data or
pretend a ride was charged.

## Scope

- Add a payment-method management view reachable from the profile surface (and any checkout entry
  point approved by the request-ride plan), loading `GET /api/v1/rider/payment-methods` through the
  generated client.
- Support the operations the backend actually exposes (list/create/delete); do not invent a
  default-selection endpoint. If the backend adds one, reflect it in the same plan.
- On the request-ride screen, load the rider's payment methods, let the rider pick one, and send its
  `payment_method_id` on `POST /api/v1/rides` only when selected (omit the field when none; do not
  send `null`). With no methods, keep requesting available without a method.
- Handle loading, empty, validation, conflict, and retryable 5xx states with public `error.message`
  verbatim.

## Selectors

Add `rider-payment-methods`, `rider-payment-method-<id>`, `rider-payment-method-add`,
`rider-payment-method-remove`, and `rider-payment-error` to
`design/specs/e2e-contract.md` before implementation. Keep the existing request-ride selectors
stable.

## Invariants

- No card data is synthesized, logged, or stored in plain app storage; tokens stay provider-owned.
- A failed create/delete is never shown as success; deleting a method in use follows the API's 409
  `CONFLICT` response and keeps the row until resolved.
- Requesting a ride never requires a payment method; omission stays a valid no-method request.
- Payment status is rendered only from API data; never assume a charge succeeded.
- Money remains API-driven; no hardcoded currency symbols.

## Verification

```bash
npm run lint && npm run test:unit && npm run design:parity
npm run build:apps && npm test
npm run test:android   # native Windows emulator host only
```
