---
tag: payments
depends_on:
  - "open api_plans/[payments]_rider_cash_payment_report.md (rider report endpoint + driver notification)"
  - "landed rider Cash ride/receipt state + payment refresh (rider_app_plans/STATUS.md [payments])"
  - "landed driver Cash payment-received confirmation window (driver_app_plans/STATUS.md [payments])"
status: open
---

# Rider: Cash payment confirmation window ("Did you already pay?")

## 1. Problem / current state

- **Cash settlement is driver-confirmed only.** A completed Cash ride stays `payment_status=pending`
  until the assigned driver confirms receipt via `POST /api/v1/driver/rides/:id/payment/received`
  (migration 051 / api_plans `[payments]`). The rider sees `Payment pending` on the receipt and an
  explicit `Refresh` action (`rider-receipt-payment-refresh` / `rider-ride-payment-refresh`), with
  supporting copy `Pay the driver directly. The driver confirms receipt in their app.`
  (`apps/rider/src/features/payments/{RidePaymentSection.tsx,payments.ts}`).
- **Driver side already has a settlement window.** The driver app prompts a completed + Cash +
  pending ride with the role-agnostic `@poc/ui` `ModalWindow` composition
  `PaymentReceivedWindow` (`driver-payment-received`, copy `Payment received` / `Not now`,
  `apps/driver/src/features/payment/PaymentReceivedWindow.tsx`,
  `apps/driver/src/features/payment/paymentReceivedFlow.ts`).
- **Rider gap:** nothing ever asks the rider whether they already handed cash to the driver, so a
  rider can leave the receipt unsure whether payment is owed or whether the driver still needs to
  confirm. There is no rider-side prompt, no re-openable check, and no acknowledgement state.

## 2. Locked decisions (proposed defaults; owner can adjust)

- **D1 — Trigger:** offer the prompt only for an authoritative **completed** ride whose
  `payment_method_type` is `cash` and `payment_status` is `pending` (strict parsing: missing/invalid
  or non-Cash never shows it; `paid` or driver-confirmed rides never show it). It is not shown
  during matching/trip and not for card/wallet rides.
- **D2 — Presentation:** a modal window over the receipt built on the shared role-agnostic
  `@poc/ui` `ModalWindow` (same pattern and title treatment as the driver `Payment received`
  window): title `Did you already pay?`, trip total from the receipt when available, context
  `Cash · Pay the driver directly.`, and two actions: primary `Yes, I paid` and secondary `Not now`
  (scrim/back/Escape dismiss = `Not now`). No auto-dismiss.
- **D3 — Server-/driver-visible report (owner sign-off):** pressing `Yes, I paid` calls the new
  rider endpoint `POST /api/v1/rides/:id/payment/cash-report` (from open
  `api_plans/[payments]_rider_cash_payment_report.md`, `Idempotency-Key`, optional
  `expected_version`) so the server records the rider's report and notifies the assigned driver.
  It must **never** set `payment_status=paid` or replace authoritative settlement: the receipt
  keeps showing `Payment pending` (with existing `Refresh`) until the driver confirms receipt in
  their app, then shows `Payment received`. It may show an honest line such as "You reported paying
  the driver — waiting for driver confirmation." This preserves the invariant that Cash `paid`
  comes only from driver confirmation.
- **D4 — Prompt lifecycle:** auto-prompt once per completed ride per authenticated app session;
  `Not now` suppresses automatic re-prompting for that session while the ride stays pending. The
  receipt always keeps a manual `Did you pay the driver?` action
  (proposed `rider-cash-payment-confirm`) that re-opens the same window while the ride is still
  Cash + pending. When the ride becomes `paid` (driver confirmed / refresh), the window closes if
  open and can never reopen for that ride. Acknowledgement/reported state is scoped to
  account + ride id and cleared on sign-out; the server's `cash_payment_reported_at` is
  authoritative for the "reported" state.
- **D5 — Data source:** eligibility and total come only from authoritative ride detail
  (`GET /api/v1/rides/:id`), the report endpoint from the API plan, and the already-loaded receipt
  (`GET /api/v1/rides/:id/receipt`); never fabricate a total or paid state. The report endpoint,
  additive `cash_payment_reported_at` field, WS/push driver notification, and generated-client
  update are prerequisites from `api_plans/[payments]_rider_cash_payment_report.md`.

## 3. Locked behavior

1. Entering the completion receipt for a completed Cash ride with `payment_status=pending` opens
   the `Did you already pay?` window after the receipt total is known (loading total shows the
   shared loading line; total/error/retry follows the driver window contract, and the primary action
   stays disabled until the total resolves or the receipt has no total).
2. `Yes, I paid` submits one idempotent report call (single-flight, one fresh `Idempotency-Key` per
   explicit attempt, reused only for inline retry of retryable failures; verbatim public error +
   Retry on failure), applies the authoritative `cash_payment_reported_at`/version response, closes
   the window, and leaves the receipt payment state exactly as the API reports it (`Payment pending`
   until driver confirmation). It shows no success/paid banner that could imply server settlement;
   offline/retryable failure keeps the window open and never fabricates "reported".
3. `Not now` dismisses the window without recording paid; the receipt shows the existing
   `Payment pending` + `Refresh` and a manual `Did you pay the driver?` action to reopen the
   window. Manual reopen stays available in later sessions while the ride is still pending.
4. Recovery/guards: restore/reconnect/foreground refreshes re-evaluate eligibility from the
   authoritative ride; a late/stale pending snapshot never reopens the window after it became
   `paid`; a different ride/account or sign-out resets the prompt state. No window for cancelled
   rides, non-completed rides, card/wallet rides, or unknown/missing method type.
5. Existing receipt payment UI/selectors and `Refresh` behavior stay intact; the window only adds
   the prompt/acknowledgement layer. The window has stable `rider-*` testIDs,
   `accessibilityLiveRegion="polite"` on status/error lines, and uses `@poc/ui` components and
   theme tokens only (no raw colors or app-local modal duplication).

## 4. Implementation map

| Area | Files / symbols |
| --- | --- |
| Prompt eligibility/state | New pure helpers under `apps/rider/src/features/payments/` (e.g. `cashPaymentConfirmation.ts`): eligibility from ride snapshot (`completed` + strict Cash + pending), account/ride-scoped dismissed/acknowledged state, guards for paid/terminal/stale snapshots; integrate with `paymentStatusFromRide`, `canRetryRidePayment` rules in `payments.ts` |
| Window UI | New rider composition `apps/rider/src/features/payments/CashPaymentConfirmationWindow.tsx` over shared `@poc/ui` `ModalWindow`/`Button`/`TierRow`/`ErrorRow` (pattern of driver `PaymentReceivedWindow`) |
| App/receipt wiring | `apps/rider/App.tsx` (receipt entry/completion/restore/foreground + `refreshRidePayment` settlement updates, open/dismiss state, manual reopen callback); `apps/rider/src/features/ride/ReceiptScreen.tsx` (manual action + passing prompt callbacks); `apps/rider/src/features/payments/RidePaymentSection.tsx` only as needed for the manual trigger/state |
| API/contract | Consumes open `api_plans/[payments]_rider_cash_payment_report.md`: `POST /rides/:id/payment/cash-report` façade with `Idempotency-Key`, additive `cash_payment_reported_at` on ride detail, regenerated client/OpenAPI; no other contract change |
| Design/docs | `design/specs/e2e-contract.md` + `flows.md` for new testIDs/copy; `rider_app_plans/STATUS.md` on landing |

## 5. Tests / verification

- Pure unit tests (`apps/rider/test/`): eligibility matrix (completed Cash pending only; paid,
  card/wallet, pending/active, cancelled, unknown/missing method never); total missing/loading/error
  states; report calls the endpoint once with one idempotency key and applies
  `cash_payment_reported_at` without changing payment status to paid; retryable failure keeps
  pending and shows public error/Retry; repeat/replay/paid transition closes and blocks reopen;
  per-account/per-ride dismissal, sign-out clears, stale snapshot guard.
- Component tests: window renders title/context/total/actions; primary disabled until total
  resolves; `Not now`/scrim closes; no fake paid copy after `Yes, I paid`; manual trigger only while
  Cash + pending; selectors preserved and polite error/status announcements.
- Playwright rider-core: complete a Cash ride → `Did you already pay?` appears on receipt; `Not
  now` leaves `Payment pending` + manual action; reopen works; `Yes, I paid` leaves pending until
  driver confirmation/refresh flips to `Payment received`; non-Cash/paid rides never show it.
- Gates: `npm run test:unit`, `npm run lint`, `npm run design:parity`, `npm run visual:baselines`,
  `npm run build:apps && npm test`, `npm run verify`; Android Maestro on the native Windows host;
  adversarial landing review before condensing into `rider_app_plans/STATUS.md` and deleting this
  plan file.
