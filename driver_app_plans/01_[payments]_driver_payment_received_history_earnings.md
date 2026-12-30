---
tag: payments
depends_on:
  - "api_plans/[payments]_cash_pay_driver_directly_and_received_confirmation.md"
status: open
---

# Driver: Payment Received window, per-trip payment status/action in Trip History, Cash earnings split

> **Stage 01 of the driver `payments` chain (parallel with the rider plan) — OPEN.** Depends on
> the open API chain head `api_plans/[payments]_cash_pay_driver_directly_and_received_confirmation.md`.
> Owner decisions (2026-12-29): label **Cash**, supporting copy **"Pay the driver directly. The
> app only records that payment was received."** A cash ride is `Payment pending` from completion
> until the driver taps **Payment received**; the window prompts on completion, **Not now**
> defers it, and the same window stays reachable per trip in Trip History. Earnings show Cash
> amount with pending and confirmed split.
>
> **Review revision (2026-12-29, decisions resolved 2026-12-30):** API prerequisite gate,
> completed-Cash predicates, prompt/state ownership, monotonic payment sync, history total source,
> unique role-agnostic selectors/overlay, idempotency/error semantics, earnings parsing, and
> minimal Storybook/E2E/mock/accessibility coverage are applied below. Resolved choices are at the
> end.

## Prerequisite / sequencing gate

Cannot implement until API chain head lands and OpenAPI/client regenerate (`npm run api:generate`,
`npm run api:check`): confirmation route `POST /api/v1/driver/rides/:id/payment/received` does not
exist yet (`router.go:594-621`), `rides.payment_method_type`/cash earnings fields do not exist
(`model/ride.go:63-67`, `model/earnings.go:50-60`), and driver history/receipt parsers only read
existing fields (`core/history.ts:9-50`, `core/receipt.ts:148-216`). API plan locks: confirmation
response envelope `{"ride":...,"stops":...}` + version bump/`X-Entity-Version`, exact public 409
message and `/payment/attempts` Cash rejection code, no payment-method switch after completion,
receipt method type for rider (driver uses ride detail method type), required idempotency registry
entry, earnings SQL predicates (`cash_total = pending+confirmed`, confirmed only Cash ride
credits), and transaction/audit/outbox semantics. Do not fake API fields in driver-only fixtures.

## Resolved owner decisions (2026-12-30)

1. **Non-completed Cash rides:** payment state/action shown only when `status==='completed' &&
   payment_method_type==='cash' && payment_status==='pending'`; active/cancelled/`no_driver_available`
   Cash rides hide payment state/action entirely.
2. **Legacy/missing method type:** migration is `DEFAULT 'cash'` with local DB reset guard (API
   plan); client still treats missing/invalid `payment_method_type` as `unknown`, hides method
   row/action and keeps existing `Paid` status copy for legacy paid rows — never infer Cash.
3. **Prompt session lifetime:** in-memory per authenticated session keyed by `(accountKey, rideId)`,
   states `unseen/prompted/dismissed/confirmed`; Not now suppresses automatic prompt for session
   but manual reopen from receipt/history stays allowed; confirmed never auto-reprompts; reset on
   sign-out/session expiry/account switch; Done retires ride; reconnect does not reprompt dismissed.
4. **History window total:** fetch `GET /rides/:id/receipt` when opening window from history, show
   explicit loading/error/retry, disable confirm until total resolves; auto prompt only once
   authoritative detail is completed+cash+pending and total resolves; never fabricate total.
5. **Copy table:** approved plan defaults — window title `Payment received`, busy `Saving…`,
   `Not now`, public error verbatim + `Retry`; receipt/history method `Cash` or `Saved payment
   method`; completed Cash pending `Pay the driver directly. The driver confirms receipt in their
   app.`; card/wallet/unknown labels/copy as documented; earnings supporting line exactly owner
   lock plus “Paid directly — not part of Available/withdrawable.”
6. **Idempotency/errors:** fresh key on first explicit confirm press per ride/attempt; reuse exact
   key for inline Retry of retryable network/5xx/429 failures; discard on success/Not now/close/
   new reopen; required non-empty key client-side before network (like `passStop`
   client.ts:221-235). Busy disables Not now/Escape/backdrop/back. 409 non-cash/non-completed
   reconciles authoritative state, shows non-retryable conflict, closes/disables action; 404 ride
   unavailable/stop action; 422 never sent.
7. **Shared overlay:** generic role-agnostic modal/window primitive in `@poc/ui` (not
   cancellation-specific); driver owns copy/`driver-*` selectors/supporting text. Define backdrop/
   Escape/Android back = Not now/dismiss (disabled busy), initial focus, focus trap/restore
   (trigger may disappear after confirm), dialog semantics, polite error/success live region,
   safe-area/keyboard avoidance, scroll at 200%, 56px targets, token-only scrim (derive/add token
   if needed; no raw colors).
8. **Earnings display:** `cash_total = pending + confirmed`, `confirmed` only Cash ride credits;
   `available_cents`/Withdraw platform-only; Today/Available/This month remain, with docs/copy
   noting Cash inclusion in month/lifetime; add `textScale` to EarningsScreen; ReceiptScreen
   earnings sheet Cash section is out of scope unless API/owner later asks.
9. **Story/E2E scope:** minimal stories + E2E — update affected existing `DriverLedgerStates`
   states plus necessary Cash/window states (no new payoff/active-trip compositions beyond affected
   existing), intentional baseline recapture; explicit card/cash Playwright/Maestro fixtures and
   mock wiring in `e2eserver`/test-kit.
10. **Completed-ride payment switch:** API blocks any payment-method change after completion; no
    driver switch/recovery affordance is added.

## Scope and state contracts

1. **Payment Received window (generic shared overlay primitive + driver composition):**
   - Content per resolved copy: title, trip total formatted with API currency + minor exponent,
     method line `Cash` + exact supporting copy, primary `Payment received`, secondary `Not now`;
     no fake confirmed state. Total loading/error/retry states per #4.
   - Single-flight confirm; required fresh key lifecycle per #6; busy locks both actions/dismiss;
     error inline public verbatim + Retry same key; duplicate POST prevented across receipt/history/
     auto prompt.
   - Trigger/state machine per #3: pure prompt/confirm controller keyed `(accountKey,rideId)`;
     automatic only from authoritative ride detail/restore/WS completion path (`loadCompletion`
     etc.) when completed+cash+pending and total resolved; duplicate `loadCompletion`/reconnect/
     retry never re-prompts/dismisses in-flight/errored window; reset paths listed
     (`completedTripResetState` exact object `core/tripExit.ts:71-107`, `exitCompletedTrip`
     App:1274-1299, cancelled reset App:444-470, auth/session reset App:1301-1363); tests include
     `completed-trip-exit.test.ts:21-37`, conditional flows.
   - On success: apply authoritative confirm response atomically (status paid/method cash/version/
     paid_at), mark confirmed, close, refresh ride detail + history row + earnings; partial refresh
     failure surfaces separately and never reverts pending/duplicates POST.
   - Selectors: `driver-payment-received` root, `-total`, `-confirm`, `-not-now`, `-error`,
     `-loading-total`, `-retry-total`.
2. **Receipt payment section:**
   - `driver-receipt-payment-method` (`Cash` / `Saved payment method` from ride
     `payment_method_type`; never id/brand/last4/provider/failure detail),
     `driver-receipt-payment-status` (Cash pending `Payment pending`, Cash paid `Payment received`;
     card/wallet keep existing labels + public failure code; legacy/unknown per #2),
     `driver-receipt-payment-received` opens window only for completed pending Cash.
   - Parser in `core/receipt.ts` strict method/status/version/paid_at; missing/invalid = unknown,
     never inferred Cash/paid. Driver receipt payload has no payment summary
     (`handler/ride.go:1344-1351`): authoritative payment source = ride detail/confirm response.
3. **Trip History per trip:**
   - Parse `payment_method_type`/`payment_status`/`version` in `core/history.ts`; missing/malformed
     = unknown/not shown, never fabricated.
   - Predicate per #1: Cash pending `Cash · Payment pending` with per-trip action
     `driver-history-payment-received-<rideId>`; Cash confirmed `Cash · Payment received` no action;
     card rows read-only pending/paid/failed; non-completed cash no payment state/action. Row testID
     `driver-history-payment-status-<rideId>`. Restructure row so payment action is sibling of body
     Pressable, not nested interactive child (`HistoryScreen.tsx:191-224`); row accessibility label
     includes payment state; keep pagination/loading/error/retry/200% behavior.
   - Selected-ride detail sheet shows method/status/action with selectors
     `driver-history-detail-payment-method`, `driver-history-detail-payment-status`,
     `driver-history-detail-payment-received`; place payment section outside receipt loading/error
     gate (`HistoryScreen.tsx:276-345`).
   - State ownership: lift window/confirm state into `App.tsx` (or shared driver payment context);
     typed props/callbacks to History/Receipt; define unmount/in-flight behavior; confirm updates
     row/detail from one monotonic source; refresh ride detail (not receipt) + history + earnings;
     stale history page refresh cannot overwrite confirmed paid.
4. **Monotonic payment state sync:**
   - Add typed ride payment snapshot to `RideSnapshot` (status/method type/paid_at/version) instead
     of separate unguarded `paymentStatus` state; parser/merge ignores older pending snapshots
     after authoritative paid confirm (request generation + version/paid_at); conditional GET/ETag
     cannot regress paid→pending; history refresh merges confirmed state monotonically; tests
     deferred pending GET after confirm, concurrent confirms, history refresh race, partial
     refresh failure.
5. **Earnings Cash split:**
   - Parse cash fields via strict non-negative safe-integer validation; all-or-nothing complete
     consistent set + currency required before showing Cash section (partial/malformed/negative/
     decimal/missing currency hides section; never synthesize zeros); API omits fields → hide
     section; complete server values including zero shown.
   - EarningsScreen Cash section: `driver-earnings-cash-section` root/label `Cash` + supporting
     copy, `driver-earnings-cash-total`, `driver-earnings-cash-pending`,
     `driver-earnings-cash-confirmed` using tokenized primitives/TierRow with 200% text/font-scale
     (`EarningsScreen` currently lacks textScale), accessibility labels; unique testIDs (no
     duplicate `driver-earnings-cash`).
   - `driver-earnings` Available/Withdraw remain only `available_cents`; no Cash withdrawal.
     Today/Available/This month unchanged except agreed cash-inclusion copy; server values only.

## Contract/selectors and docs

- Update `design/specs/e2e-contract.md` rows for receipt (currently read-only statement at :82),
  history, earnings, new window/history-detail selectors before code; update
  `design/specs/flows.md` driver loop cash prompt/history/earnings behavior and
  `driver_app_plans/STATUS.md` `[payments]` wording on landing (currently says no payment controls/
  earnings changes at :242-246).
- Role-agnostic shared primitive: copy/testIDs passed from `apps/driver`; no `driver-*` literals/
  driver copy defaults in `packages/ui` runtime.
- Exact copy constants with exact-string tests per resolved #5.

## Implementation touchpoints

- API prerequisite: chain head + generated client operation/type + `apps/driver/src/api/client.ts`
  wrapper with required non-empty `Idempotency-Key` and typed response.
- `apps/driver/src/core/{model,receipt,history,earnings,stops,conditional,tripExit}.ts`,
  `apps/driver/src/features/payment/{ReceiptScreen.tsx,PaymentReceived*.tsx}`,
  `apps/driver/src/features/history/HistoryScreen.tsx`,
  `apps/driver/src/features/earnings/EarningsScreen.tsx`, `apps/driver/App.tsx`.
- `packages/ui/src/components/<generic modal/window primitive>.tsx` + barrel, role-agnostic
  a11y/focus/scroll/scrim tokens.
- Fixtures/mocks/E2E: `cmd/e2eserver/main.go`, `tests/testutil/{mock_repos,mock_earnings_repo,mock_payment_domain,mock_rider_services}.go`,
  `e2e/helpers.ts`, `e2e/specs/driver-core.spec.ts`, `e2e/maestro/driver-core.yaml`/`api.js`.
- Minimal stories: update affected `DriverLedgerStates.stories.tsx` states (cash earnings/receipt/
  history/window open/pending error, no dead confirmed-window state) + generic modal story; update
  `packages/ui/test/*` registry/touch-target assertions; capture baselines/manifest with
  `npm run visual:baselines:update` after review.
- Tests: `apps/driver/test/{payment-status,receipt-rating,history,earnings,completed-trip-exit,conditional-flows,conditional-requests}.test.*`,
  new prompt-state/confirm-flow/history-window component tests, `packages/ui/test/*` modal a11y/
  focus tests, isolated-port Playwright + Maestro.

## Tests / verification

- Unit: predicates (completed+cash+pending only; non-completed/card/unknown no action/copy),
  prompt state/reset/duplicate loadCompletion/Not now/confirmed, idempotency/error matrix,
  malformed/valid method/receipt/cash parsing incl. unknown legacy, monotonic merge races,
  history/detail row state, earnings all-or-nothing parsing, withdrawal never includes Cash,
  exact copy table.
- Component/UI: window only eligible pending Cash, Not now zero POST, busy lock, error/retry same
  key, no fake confirmed; card/wallet/non-completed never action; history row non-nested action/
  a11y/56px; receipt method/status/action independent of receipt error; earnings Cash split + 200%
  text; shared modal focus/Escape/back/backdrop/live-region.
- DB/E2E/Playwright: cash completion prompt → Not now → history action → confirm updates
  row/receipt/earnings and never reverts on stale GET; existing card flows explicit card-ride or
  dismiss prompt; e2eserver mocks produce real-shaped transport; conditional cache no stale pending
  304; Maestro flow updates listed; Android only Windows host.
- Gates: `npm run api:check`, `npm run lint`, `npm run test:unit`, `npm run design:parity`,
  `npm run tokens:build` (if token added), `npm run visual:baselines:update` (review),
  `npm run visual:baselines`, `npm run verify`, `npm run build:apps && npm test`; API-owned
  `go test`/integration gates tracked by API plan.

## Out of scope

No API contract/migration implementation here (API chain head owns it); no rider UI here; no
proof-of-payment photo/dispute UI/partial cash/cash refund; no change to card processor retry flows
beyond hiding card retry for Cash; no payment-method switch after completion; no extra
payoff/active-trip story compositions beyond affected existing states.
