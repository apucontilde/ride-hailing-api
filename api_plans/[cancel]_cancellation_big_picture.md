---
tag: cancel
depends_on: ["landed payment domain/ledger (api_plans/STATUS.md [payments])", "landed cancellation reasons/fee foundation (api_plans/STATUS.md [rides])", "landed outbox/optimistic concurrency (api_plans/STATUS.md [consistency])"]
status: open
---

# Cancellation fees — big picture (chain head)

**Purpose:** one shared end-to-end design for explicit cancellation reasons and cancellation
fees, split into one detailed API plan and one detailed plan per app. This file owns the
product/architecture decisions; implementation detail lives in the app plans:

- **API:** stage 01 landed in `api_plans/STATUS.md` `[rides]` (preview + fee attempts/retry)
- **Rider app:** [`../rider_app_plans/[cancel]_rider_cancellation_fees.md`](../rider_app_plans/[cancel]_rider_cancellation_fees.md)
- **Driver app:** [`../driver_app_plans/[cancel]_driver_cancellation_fees.md`](../driver_app_plans/[cancel]_driver_cancellation_fees.md)

## Outcome

A rider or driver cancelling a ride gets a **predictable, server-authoritative cancellation
experience**:

1. Before confirming, the app shows **who is cancelling**, the **applicable reasons** for that
   actor and current ride state, and the **exact fee preview** in integer minor units (including
   “free”, free-window countdown, or driver-arrived wait rule).
2. The cancel action submits the selected `reason_code` plus optional note idempotently; the server
   re-evaluates policy at commit time, snapshots the reason/fee/rule, cancels atomically, and
   creates an honest payment obligation/ledger entry when a fee applies.
3. Both apps converge to server state: ride cancelled, reason/fee receipt visible, owner-rider sees
   the payment status; the driver never sees rider payment method/details or tip data.
4. If a nonzero fee exists and a processor is configured, the API attempts capture through the
   existing payment domain with explicit retry/recovery; with no processor/method it stays
   honestly `pending`, never fake `paid`.
5. Support/admin can inspect reasons, fees, obligations, attempts, refunds, disputes and
   reconciliation through the existing scoped admin APIs/audit trail.

## Principles / invariants

- **Server owns truth and money.** All fee computation is integer minor units in the booked ride
  currency/region; no client-side fee math, no floats, no cross-region/currency fallback.
- **Single atomic cancel.** The landed `CancelRideWithReason` lock+reason/policy snapshot+CAS+outbox
  path remains the only cancel writer; WS/HTTP accept, geofence arrival, cancel retries and
  concurrent cancel requests cannot double-assess a fee or create duplicate ledger rows.
- **No fake charging.** Fee obligation is `pending` until a configured processor succeeds; declines
  record the fixed public failure code without undoing the cancel; retries reuse the same
  attempt/idempotency key policy as ride-fare attempts.
- **Historical immutability.** Reason label, fee amount, currency, policy/snapshot and booking
  rules on a cancelled ride are immutable; later catalog/policy versions affect only future cancels.
- **Default free unless a region policy says otherwise.** Migration 046 seeds no fee policies;
  enabling fees is an explicit operator configuration per region/effective window.
- **Least exposure.** Riders see their fee/receipt/payment summary; drivers see reason/fee only
  where policy allows and never payment method/provider/failure detail. Notes are validated and
  length-bounded, treated as user content not logs.
- **Rollout safety.** Existing clients that send no body keep working (`other` reason, free
  default). New contracts are additive. Feature gating and production rollout are explicit
  decisions (see Open decisions).

## Actors and lifecycle states

- **Rider** — owner of the ride; may cancel while `pending`, `accepted`, or `driver_arrived`
  (subject to reason applicability and fee policy; never after `in_progress`/terminal states).
- **Driver** — currently assigned driver; may cancel while `accepted`/`driver_arrived` per catalog
  rules (for example unavailable/vehicle/safety); driver-fault reasons resolve the fee liability
  to the driver, not the rider.
- **System** — `no_driver_available`/timeout/ops cancellation paths use system reasons and the
  same snapshot/outbox observability without charging a rider.
- **Admin/support** — read/inspect/cancel/reassign/status override through scoped audited admin
  APIs; catalog/fee-policy CRUD is admin-only (`cancellations:write`, reason+idempotency key).
- **States that can assess a fee:** `pending` (usually free window/no driver yet), `accepted`
  (free window or post-window fee), `driver_arrived` (wait-time/fault rules). `in_progress` or
  terminal rides are not cancellable through the rider/driver endpoints.

## Policy model (already landed foundation + target)

Landed in migration `046` / model / service / repo:

- `cancellation_reasons`: versioned/effective-dated, optional region scope, canonical codes
  (`rider_changed_plan`, `driver_unavailable`, `driver_no_show`, `rider_no_show`, `safety`,
  `payment`, `other`), actor/fault party/applicable statuses, active window.
- `cancellation_fee_policies`: region-scoped versioned rules with currency, reason/fault-party
  targeting, fixed-minor or percentage-bps discount/fee math, max fee, min fare, free-window
  seconds, driver-arrived wait seconds, charge statuses, effective window, active uniqueness,
  currency==region trigger. No fee policies seeded (free default).
- `rides` additive immutable snapshot columns: `cancelled_by`, reason code/label/note, fee cents,
  currency, policy id/snapshot, waiver reason, assessed timestamp; legacy float mirror kept.
- Atomic database path: validate reason → select effective policy → snapshot → CAS to
  `cancelled` → write `payments(kind='cancellation_fee', status='pending')` +
  immutable `payment_ledger_entries(entry_type='fee')` only when fee > 0 → transactional
  `ride.updated` outbox event. Free/waived fees create no obligation/ledger rows.
- Idempotent repeat cancel returns `200` with no second fee/outbox/ledger row; an explicitly
  invalid reason on repeat is still `422`.

API stage 01 is landed (`api_plans/STATUS.md` `[rides]`): read-only fee/reason preview,
processor-backed cancellation-fee attempts/retry, migration `047` per-obligation active attempts,
and regenerated contract/client/docs. Optional feature gating remains a product decision.

## End-to-end flow (target)

1. **Load cancellable ride.** App already has server ride state; opens cancel sheet.
2. **Preview.** App calls `GET /api/v1/rides/:id/cancellation-options` (rider owner or assigned
   driver, authorized by `internal/authz`). Response returns server `now`, applicable reasons for
   this actor/status (code, label, optional note requirement), fee preview in minor units/currency,
   free/waived state + reason, and relevant countdown/wait thresholds. Read-only, no writes,
   no idempotency key required, `Cache-Control: no-store`.
3. **Confirm.** App disables double submit, displays exact fee/free copy, submits
   `POST /api/v1/rides/:id/cancel` (rider) / `POST /api/v1/driver/rides/:id/cancel` (driver) with
   `Idempotency-Key` and `{reason_code, note?}` (legacy empty body still valid → `other`).
4. **Commit.** API re-evaluates reason + policy at commit time under ride lock; CAS commit; snapshot;
   outbox event; fee obligation/ledger only if fee > 0; withdraws parked offer; broadcasts
   canonical `ride.updated`/cancelled state. Race/lost state returns `409` or idempotent `200`.
5. **Charge (if fee > 0).** If processor + payment method are configured, API claims/creates a
   payment attempt for the cancellation-fee obligation and captures asynchronously/in-request per
   the existing attempt/timeout/CAS policy. Declines set payment `failed` + fixed public code;
   completion/cancel stays committed; rider can retry through an explicit endpoint; nil processor
   leaves `pending`.
6. **Converge.** Both apps reconcile from ride payload (`cancellation_*` fields) and
   `receipt.cancellation`; owner-rider sees payment summary/history; both histories show reason and
   fee/free status; receipt screen can link to retry payment when failed/required.
7. **Ops.** Admin/support can list/filter cancellations, inspect fee payment/attempts/ledger and
   refunds/disputes; every admin read/mutation audited; metrics/traces cover preview/cancel/fee
   outcomes.

## Shared API contract surface (detailed in API plan)

- Existing cancel endpoints: optional `{reason_code, note|detail}`; response additive fields
  already present on ride; `receipt.cancellation` additive.
- **New preview endpoint(s):** `GET /api/v1/rides/:id/cancellation-options` and
  `GET /api/v1/driver/rides/:id/cancellation-options` (or shared `/rides/:id/cancellation-options`
  role-aware; decide in API plan) returning reasons, fee preview, currency/minor units, timing/
  waiver metadata, and server timestamp; no PII/payment details; no side effects.
- **Cancellation-fee payment attempts:** explicit retry/attempt route or payment-domain endpoint
  keyed to the cancellation-fee obligation/payment id, honoring existing attempt idempotency/CAS/
  stale recovery; never mixes ride-fare and cancellation-fee attempts.
- **Admin/catalog:** existing `/api/v1/admin/cancellation-reasons*` and
  `/api/v1/admin/cancellation-fee-policies*` endpoints remain the management surface; add preview/
  simulation endpoint only if ops needs it.
- **Decision to record:** whether cancellation fees/reasons get a global-only feature flag
  `FEATURE_CANCELLATION_FEES_ENABLED` (reasons catalog can remain available for UI while fees
  default free) or stay configured via no-seeded-policy; do not add a flag until decided.

## App experience blueprint

### Rider app

- Entry points: active-trip/matching cancel control; pre-pickup cancel from accepted/arrived sheet;
  never shown after `in_progress` or on terminal rides.
- Cancel sheet: reason list fetched from preview endpoint (never hardcoded codes/labels except
  loading/error copy), optional note field (500-char counter), exact fee preview/free-window copy
  in ride currency, loading/retry/error states, double-submit guard, 409/race recovery that
  reloads ride state and explains outcome.
- Result: optimistic button busy only; UI never predicts server cancellation/fee; on 200 show
  cancelled confirmation with reason/fee/waiver; on 409 refetch ride/current state; on network
  ambiguity reconcile `GET /rides/current` or ride detail; never auto-retry cancel.
- History/receipt: cancelled history rows show reason label + fee/free badge + payment status
  summary (owner rider); receipt shows cancellation summary and fee payment state/retry CTA when
  failed/pending with method; preserve selector contract extensions in `design/specs/e2e-contract.md`
  before adding testIDs.
- Accessibility/design: token-only `@poc/ui` sheet/buttons/radio rows, 48px targets, live-region
  status, 200% text wrap, keyboard avoidance for note field.

### Driver app

- Entry points: accepted/arrived trip cancel action for driver-applicable reasons; never offered
  for states/roles the preview endpoint does not return.
- Driver sheet: applicable driver reasons (unavailable/vehicle/safety/etc.), optional note,
  server fee/fault disclosure copy only if API returns one for driver (no rider payment data),
  double-submit guard, loading/retry/error states.
- After cancel: state converges to cancelled/online, offer/trip UI clears without stale events;
  driver receipt/history shows cancellation reason and driver-fault fee/waiver if applicable
  (never rider payment method/failure detail/tip).
- Accessibility/design parity with rider cancellation sheet using shared primitives; no role
  branches inside `@poc/ui`.

## Data, security, observability

- Persist snapshots on rides, append-only ledger entries, outbox events with dedup keys; payment
  attempts/refunds/disputes reuse existing payment domain tables and admin endpoints.
- Authz: extend `internal/authz` policies for preview/retry safely; hidden 404 for foreign rides;
  assigned-driver vs rider projections; admin/catalog scopes.
- Audit: cancellation admin actions already audited; add audit event for rider/driver cancel?
  Ride events/outbox cover domain; sensitive payment retry/refund actions audited via existing
  hooks. Never log notes or provider secrets in public/logged fields beyond existing server logs
  redaction policy.
- Metrics/tracing: preview/cancel outcomes by reason/actor/fee-vs-free/error class; cancellation-fee
  attempt outcomes/webhook/refund metrics and traces with request id; alert on failed/pending fee
  payments and outbox lag.
- Contract: OpenAPI 3.1/client/guide/tests updates required for new preview/attempt fields;
  idempotency registry classifies cancel already required and new fee-attempt route appropriately.

## Delivery chain / sequencing

1. **API stage 01 (landed)** — preview/cancellation-options endpoints + configured-processor fee
   attempt/retry + docs/contracts/tests in `api_plans/STATUS.md` `[rides]`.
2. **Rider app `[cancel]_rider_cancellation_fees.md`** — cancellation sheet from preview,
   state/convergence/errors, history/receipt fee/payment UX, selectors/tests/E2E.
3. **Driver app `[cancel]_driver_cancellation_fees.md`** — driver-cancel path, fault/fee
   disclosure, state convergence, selectors/tests/E2E.
4. **Ops/rollout** — seed/configure region policies only with product approval; optional global
   flag decision; monitoring + runbook.

## Open decisions (resolve before/while implementing chain)

- Preview endpoint path/shape (ride-scoped role-aware vs separate rider/driver routes) and whether
  preview response includes reason labels for both actors or only caller.
- Whether cancellation fees get a global-only `FEATURE_CANCELLATION_FEES_ENABLED` flag (reasons
  UI could still be available while fees stay free) or stay operator-configured via policy rows.
- Driver-fault fee accounting: charge driver ledger/payout vs waiver/no rider charge; policy
  liability currently records `fault_party`; product must confirm whether driver-fault fees are
  ever charged or only informational.
- Exact retry UX for failed cancellation-fee payment (ride receipt retry CTA vs next-ride
  block/reminder) and whether unpaid cancellation fees block future requests.
- Availability of reason notes: optional always vs required for `other`/`safety`.
- Production rollout specifics are tracked in the standalone
  [`docs/production-readiness.md`](../docs/production-readiness.md) checklist (linked from all
  domain `STATUS.md` files).
