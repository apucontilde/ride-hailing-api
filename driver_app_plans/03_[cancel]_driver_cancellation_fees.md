---
tag: cancel
depends_on: ["01_[cancel]_api_cancellation_fees.md"]
status: open
---

# Driver: cancellation reasons and fault/fee disclosure (stage 03)

**Chain:** big picture [`api_plans/[cancel]_cancellation_big_picture.md`](../api_plans/[cancel]_cancellation_big_picture.md)
→ API [`api_plans/01_[cancel]_api_cancellation_fees.md`](../api_plans/01_[cancel]_api_cancellation_fees.md)
→ this driver plan (parallel sibling: rider `02_`). Do not start UI implementation until stage 01
preview contract lands. The existing driver cancel endpoint already requires an explicit
`reason_code` (no default `other`, `detail` rejected; optional `note` only); this plan replaces
the current minimal path with server-derived applicable reasons/fault/fee disclosure.

## Goal

Give drivers a clear, policy-conformant way to cancel an accepted/arrived trip with an explicit
reason and honest driver-fault/fee disclosure, converging cleanly back to online/available state
without ever exposing rider payment details.

## Backend contract consumed (stage 01)

- `GET /api/v1/driver/rides/:id/cancellation-options` (assigned driver) returning `cancellable`,
  `status`, `as_of`, `currency`, and applicable driver `options[]` (`reason_code`, `label`,
  `fault_party`, `chargeable`, `fee_cents`, `currency`, `waiver_reason`, optional deadlines).
- `POST /api/v1/driver/rides/:id/cancel` with required `Idempotency-Key` and `{reason_code, note?}`;
  additive ride cancellation snapshot fields; driver-safe projection strips payment-method id,
  provider detail, failure detail, tip amount.
- Existing driver history/receipt cancellation fields (reason/fee/fault visible where policy says,
  no rider payment summary).

## UX / behavior

### Entry points & gating

- Show cancel action on accepted and driver-arrived trip states where driver cancellation is
  permitted by catalog; never show for `in_progress`, completed/cancelled, or when preview returns
  `cancellable=false`/no options.
- Fetch cancellation options when opening the sheet; loading/retryable-error states; never hardcode
  reason codes/labels or fee/fault math. On conflict/409 refetch ride/current state; if the trip
  already started/terminal, close sheet and render authoritative stage.
- Preserve offer countdown/accept funnel and completed-trip local reset behavior; cancellation must
  not leave stale offer/trip screens or double-fire push effects.

### Driver cancel sheet (shared `@poc/ui` primitives)

- Tokenized sheet with applicable driver reason radio list, optional `note` field with 500-char
  counter (`detail` is rejected by the API), 48px targets, keyboard avoidance, 200% text wrapping,
  accessible radio/status labels.
- Fault/fee disclosure: show only server-provided preview copy:
  - `chargeable=false`/waiver → “No cancellation fee”/mapped waiver copy;
  - driver-fault `chargeable=true` → display server fee amount/currency and copy that it may be
    assessed to the driver (final driver-fee accounting/product decision is recorded in big
    picture open decisions; UI must not invent deductions or claim rider charges).
  - Never show rider payment method/failure detail/tip; never calculate fees locally.
- Confirm disabled while loading/no reason/submitting; one `Idempotency-Key` per confirm; no auto
  retry on timeout; error envelopes rendered verbatim.
- Success: close sheet, show cancelled result and return to online/trip-cleared state through the
  existing server-authoritative driver reducer/flags; preserve online socket and republish location
  behavior as appropriate.

### History / receipt

- Driver history/receipt shows cancelled outcome, reason label, fee/fault/waiver disclosure from
  API driver-safe fields; no rider payment summary. If a driver-fault fee affects driver earnings,
  render only server-reported ledger/earnings values (no client-side deduction calc).

## Selectors (add to `design/specs/e2e-contract.md` before implementation)

`driver-cancel-open`, `driver-cancel-sheet`, `driver-cancel-reason-<code>`, `driver-cancel-note`,
`driver-cancel-fee`, `driver-cancel-confirm`, `driver-cancel-error`, `driver-cancel-success`,
`driver-history-cancel-fee`, `driver-receipt-cancellation`. Preserve existing
`driver-ride-cancel*`/trip/offer/history/receipt selectors and testIDs.

## State/pure helpers and tests

- Pure helpers for options parsing/selection, waiver/fault copy mapping with injected clock,
  submit phase reducer/reconciliation (409/network ambiguity refetch/no auto-retry), stale
  ride/offer guards on cancel, driver-safe cancellation parsing (asserts no payment fields).
- Unit tests: preview->confirm body; free vs driver-fault fee copy; expired free window refetch;
  conflict/terminal convergence; stale WS event ignored; return to online state preserves socket;
  no rider payment fields rendered; receipt/history parsing.
- Storybook composed states (light/dark, phone widths, 200%) for driver cancel sheet free/fault
  fee/error/success and history/receipt cancelled rows; baseline review intentional.
- Maestro/Playwright or focused driver E2E: open cancel sheet → select driver reason → cancel →
  online state; conflict when rider cancels concurrently; assert no payment data in UI/DOM/API
  logs; a11y selectors/target sizes.

## Verification

```bash
npm run lint && npm run test:unit && npm run design:parity
npm run build:apps && npm test
npm run visual:baselines   # update baselines only after review
npm run test:android       # native Windows emulator host only
```

## Out of scope

Rider cancel/fee payment UX is stage 02; backend preview/retry is stage 01; production fee rollout
and driver-fee payout policy are production/big-picture decisions.
