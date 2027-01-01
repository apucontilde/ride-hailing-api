---
tag: payments
depends_on:
  - "landed Cash direct settlement + driver confirm-received endpoint (api_plans/STATUS.md [payments])"
status: open
---

# API: rider-reported Cash payment (notify server + driver)

## 1. Problem / current state

- A completed Cash ride stays `payment_status=pending` until the assigned driver calls
  `POST /api/v1/driver/rides/:id/payment/received` (migration 051). The rider has no way to report
  that they paid the driver directly, so the driver only learns about payment when the rider says
  so outside the app, and the rider has nothing server-authoritative to confirm that they reported
  payment.
- The rider Cash confirmation window (open rider plan
  `01_[payments]_cash_payment_confirmation_window.md`) needs `Yes, I paid` to inform the server and
  notify the driver **without** marking the ride paid.

## 2. Locked contract proposal (owner sign-off: notify server/driver)

- **No new paid state:** `payment_status` remains accounting truth; only the existing driver
  `POST /driver/rides/:id/payment/received` may transition Cash pending → paid. Rider reporting is
  an advisory signal, never settlement evidence.
- **Endpoint:** `POST /api/v1/rides/:id/payment/cash-report` — rider-only, own ride only (foreign
  rides hidden as 404 via authz), `Idempotency-Key` required. Allowed only for a completed Cash
  ride currently `payment_status=pending`; non-Cash or non-completed → `409`/`422` using the
  existing payment error contract; repeat call on an already-reported/paid ride is an idempotent
  no-op returning current state. Body carries optional `expected_version` (optimistic concurrency
  like other ride writes); stale version → `409`.
- **Persistence (next migration `055`):** add nullable
  `rides.cash_payment_reported_at TIMESTAMPTZ` (additive; no backfill). First successful report sets
  `reported_at` and bumps ride version; repeat/replay keeps the original timestamp. No ledger
  capture, obligation change, earning credit, or payment `paid` transition.
- **Response/read model:** additive nullable `cash_payment_reported_at` on the ride JSON
  (rider-visible at minimum; driver-safe projection may include the boolean/timestamp) and in the
  report response (`{ride, stops}` or equivalent existing write-response shape), so rider receipt
  and driver receipt/history can show "rider reported payment — awaiting driver confirmation".
- **Driver notification:** on the first successful report, emit the canonical WS
  `ride.updated` frame (additive `cash_payment_reported_at`) to the assigned driver and add a
  best-effort offline push notification to the driver. No new WS message type; duplicate/replay
  reports emit nothing. Driver app consumption of the notice is a follow-up driver-app plan, not a
  blocker for recording the report.
- **Idempotency/audit:** reuse the shared `Idempotency-Key` middleware, write an audit event for
  the report, and keep replay responses identical.

## 3. Implementation map

| Area | Files / symbols |
| --- | --- |
| Migration | New `internal/database/migrations/055_*_cash_payment_report.up.sql` adding `rides.cash_payment_reported_at` (fresh-schema additive) |
| Model/DTO | `internal/model/ride.go` / response DTOs with additive `cash_payment_reported_at`; `docs/openapi.{json,yaml}` via swag + `cmd/openapi`; regenerate client with `npm run api:generate` |
| Repo/service | Conditional CAS update in the cancellation/payment repository; service validation (own completed Cash pending ride only, idempotent repeat, no ledger mutation), driver notification hook (WS + best-effort push) |
| Handler/router | Rider route under `/api/v1/rides/:id/payment/cash-report` with authz, idempotency middleware, public error contract |
| Docs/tests | `RIDER_API_GUIDE.md`, API contract tests (`409/422/idempotent/not-owned/completed-Cash-only`), push/WS assertions, `npm run api:check`, `api_plans/STATUS.md` on landing |

## 4. Verification

- `go test -count=1 ./...`, `go vet ./...`, `golangci-lint` clean; targeted integration test with a
  live DB for migration 055 and the CAS/idempotency path.
- Contract tests: rider own completed Cash pending → 200 + `cash_payment_reported_at` + version
  bump + driver WS frame/push once; repeat/replay idempotent; card/wallet/non-completed → rejected
  without mutation; foreign ride hidden 404; stale `expected_version` → 409; payment status stays
  `pending` and no ledger/earning rows change until the driver confirms receipt.
- Regenerate OpenAPI + client, `npm run api:check`, adversarial landing review, condense into
  `api_plans/STATUS.md`.
