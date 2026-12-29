---
tag: cancel
depends_on: ["01_[cancel]_api_cancellation_fees.md"]
status: open
---

# Rider: cancellation reasons, fee preview, and fee payment (stage 02)

**Chain:** big picture [`api_plans/[cancel]_cancellation_big_picture.md`](../api_plans/[cancel]_cancellation_big_picture.md)
→ API [`api_plans/01_[cancel]_api_cancellation_fees.md`](../api_plans/01_[cancel]_api_cancellation_fees.md)
→ this rider plan. Do not start UI implementation until the API preview (and fee retry contract)
in stage 01 lands. The existing cancel endpoint is already live and requires an explicit
`reason_code` (no default `other`, `detail` rejected; optional `note` only); the current minimal
cancel action sends `reason_code: "other"` until this plan replaces it with the server sheet.

## Goal

Replace the current minimal cancel action with a server-authoritative cancellation flow: applicable
reasons, clear fee/free preview, optional note, safe ID conflict/network recovery, and receipt/
history visibility of fee payment/retry — without ever predicting or fabricating fees client-side.

## Backend contract consumed (stage 01)

- `GET /api/v1/rides/:id/cancellation-options` (rider owner; `Cache-Control: no-store`) returning
  `cancellable`, `status`, `as_of`, `currency`, and `options[]` (`reason_code`, `label`,
  `fault_party`, `chargeable`, `fee_cents`, `currency`, `waiver_reason`, optional deadline fields).
- `POST /api/v1/rides/:id/cancel` with existing required `Idempotency-Key` (generated client only)
  and JSON `{reason_code, note?}`; additive ride response cancellation snapshot fields.
- `GET /api/v1/rides/:id/receipt` and history ride payload `cancellation`/`receipt.cancellation`
  with reason/fee/waiver/payment summary (owner rider only).
- `POST /api/v1/rides/:id/cancellation-fee/attempts` (stage 01) for explicit fee retry when
  failed/pending with a method; `503 PAYMENT_UNAVAILABLE` rendered verbatim/non-retryable.

## UX / behavior

### Entry points & gating

- Show cancel action on Matching (`pending`), Accepted, and Driver-arrived/active pickup stages
  where existing ride state allows cancellation; never on `in_progress`, completed, cancelled, or
  `no_driver_available` terminal states.
- Open sheet → fetch cancellation options fresh (no stale cached fee); show loading state; do not
  show reason list or fee until server response. On preview failure show retryable error; cancel
  may remain available only via fallback legacy cancel if product allows (prefer error + retry,
  never fabricate fees).
- If preview returns `cancellable=false`/empty options, keep cancel disabled with server-derived
  copy and refresh ride state; race with status changes (driver starts trip/arrives) must converge
  to server state, not force cancel.

### Cancel sheet (`@poc/ui` shared role-agnostic primitives)

- Token-only bottom sheet/radio rows: title “Cancel ride?”, server-provided reason options, optional
  `note` input with 500-char counter (`detail` is rejected by the API and must not be sent), selected
  reason state.
- Fee block from server preview: free copy when `chargeable=false` (map known waiver reasons to
  localized copy; unknown waiver reason falls back to “No cancellation fee”), exact formatted
  `fee_cents`/`currency` using shared API money formatting when chargeable; countdown from
  `as_of`/`free_cancel_until` or `wait_threshold_until` only as informational, never recompute fee
  locally when it expires (re-fetch preview or submit; server re-evaluates at commit).
- Confirm button disabled while preview loading, no reason selected where options exist, or submit
  in-flight; note validation errors from API rendered verbatim; standard error envelope messages
  from 409/422/5xx rendered safely.
- Accessibility: 48px targets, radio group labels/state, keyboard/scroll avoidance for note,
  200% text stacking, live-region status updates; reuse shared components, no app-local shims.

### Submit / reconciliation

- Generate one `Idempotency-Key` per confirm attempt; no automatic retry of cancel after timeout
  (existing invariant). On 200 update ride state from server response, close sheet, show cancelled
  result with reason label/fee/waiver from response.
- On 409/not-cancellable: refetch `GET /rides/:id` or current ride; if terminal/cancelled, close
  sheet and show authoritative state; if network ambiguous, reconcile via current-ride recovery
  and never re-submit cancel automatically.
- Keep WS/lifecycle reducer convergence: stale `ride.updated` events after local cancel must not
  resurrect Matching/Trip/Home; terminal tombstone from server status; maintain existing
  `rider-request`/Home guards.

### Receipt, history, and fee payment UX

- Cancelled ride history row: reason label, cancelled-by context, fee/free badge, and owner-only
  payment status summary; tap opens receipt/details.
- Receipt/detail: cancellation section from `receipt.cancellation` (reason, note, fee cents,
  currency, waiver); show payment status/totals when present. If cancellation fee is `failed` or
  `pending` with a method and amount > 0, show retry CTA calling stage 01 retry endpoint with
  `Idempotency-Key`, disable while in-flight, show `503 PAYMENT_UNAVAILABLE`/other error verbatim;
  no fake paid; if no method, direct to payment methods.
- Preserve existing receipt Retry for ride fare (separate state/action); do not conflate fare and
  cancellation-fee attempts.

## Selectors (add to `design/specs/e2e-contract.md` before implementation)

`rider-cancel-open`, `rider-cancel-sheet`, `rider-cancel-reason-<code>`, `rider-cancel-note`,
`rider-cancel-fee`, `rider-cancel-confirm`, `rider-cancel-error`, `rider-cancel-success`,
`rider-cancel-fee-retry`, `rider-history-cancel-fee`, `rider-receipt-cancellation`. Preserve all
existing `rider-cancel*` phase/result selectors and matching/trip/receipt IDs.

## State/pure helpers and tests

- Add pure request/response mapping helpers: options parsing/selection, waiver-copy mapping, fee
  formatting (through shared money util), deadline copy with injected clock, submit phase reducer
  (loading/ready/submitting/success/error/reconcile), stale-response guards by ride id/generation.
- Unit tests: preview->selection->confirm payload; fee-free vs chargeable rendering; expiry
  refetch; 409/404/422/500 mappings verbatim; ambiguous network → current-ride reconcile, no
  auto-retry; stale ride events ignored; receipt cancellation parsing + fee retry states; no
  client-side fee math.
- Storybook composed states (light/dark, 390/412, 200% text) in `packages/ui` using existing
  role-agnostic primitives: cancel sheet free, chargeable fee, error, success, receipt fee failed/
  pending/paid, history cancelled row; add baselines intentionally.
- Playwright/E2E: two-app or mocked contract flow cancel with reason/fee display → cancelled state
  convergence; race driver advances to in_progress while sheet open → cancel disabled/conflict;
  fee retry success/failure; focus/keyboard/a11y selector assertions.

## Verification

```bash
npm run lint && npm run test:unit && npm run design:parity
npm run build:apps && npm test
npm run visual:baselines   # update baselines only after review
npm run test:android       # native Windows emulator host only
```

## Out of scope

Driver cancel sheet/copy is stage 03; backend preview/retry is stage 01; production fee rollout
configuration is a production-readiness decision.
