---
tag: payments
depends_on:
  - "api_plans/[payments]_cash_pay_driver_directly_and_received_confirmation.md"
status: open
---

# Rider: request payment picker summary + dropdown, Cash default, cash ride copy

> **Stage 01 of the rider `payments` chain (parallel with the driver plan) — OPEN.** Depends on
> the open API chain head `api_plans/[payments]_cash_pay_driver_directly_and_received_confirmation.md`.
> Owner decisions (2026-12-29): UI label **Cash**, supporting copy **"Pay the driver directly. The
> app only records that payment was received."** No "No payment method" option; a saved default
> card still wins, otherwise Cash is selected; Cash is always selectable. Cash rides stay
> `Payment pending` until the driver confirms receipt.
>
> **Review revision (2026-12-29, decisions resolved 2026-12-30):** selection/snapshot types,
> loading/error state matrix, exact explicit-only bodies, receipt method source, Cash picker
> availability, convergence refresh, role-agnostic stories/minimal E2E scope, and audit/E2E updates
> are applied below. Resolved choices are recorded at the end.

## Prerequisite / sequencing gate

Do not implement typed Cash fields until the API chain head lands migration/fields/routes, OpenAPI is
regenerated (`npm run api:generate`), and `npm run api:check` is green. Generated schemas currently
lack `payment_method_type` and receipt method type; no runtime temporary casts at the production
boundary. API plan supplies: explicit Cash-only request/update validation; additive
`payment_method_type` on `RideReceiptPayment` receipt payment summary; exact `409`/attempts
rejection codes/messages; confirmation response envelope/version; completed-ride no-switch rule;
default card still resolved client-side from `GET /payment-methods` (no server implicit lookup).

## Resolved owner decisions (2026-12-30)

1. **Receipt Cash source:** API receipt payment summary gains `payment_method_type`; rider receipt
   surfaces drive Cash labels/status from the receipt payload. Show `Payment received` for Cash on
   both `rider-receipt-payment-status` and `rider-ride-payment-status`; keep ledger Captured/Net
   rows method-agnostic.
2. **Loading/error/submit:** block opening confirmation/submit while saved methods load/error;
   show loading/error + Retry inline in the control; explicit Cash is always selectable/visible in
   request and ride controls; never auto-resolve Cash while loading.
3. **Submission/default:** client resolves saved default card else Cash once methods settle and
   sends the explicit selection; no implicit server-default fields. Completed rides cannot switch
   payment method at all (Cash or card), so completed pages show no `Change payment method`
   control/action.
4. **Bodies:** create Cash `{payment_method_type:'cash'}` with no `payment_method_id`; create
   saved `{payment_method_id}` only; update Cash `{payment_method_type:'cash', expected_version?}`
   no method id; update saved `{payment_method_id, expected_version?}`; null/omitted/both invalid
   per API plan.
5. **Ride picker Cash availability:** `rider-ride-payment-option-cash` stays visible/enabled even
   while saved methods load/fail; loading/error rows sit beside it (request picker follows #2
   loading gate, Cash option visible in loaded menu).
6. **Post-confirmation refresh:** add explicit Refresh affordance on receipt/ride payment plus
   re-fetch on screen re-entry/foreground with stale/generation guards and no stale 304; receipt
   payload excludes driver payment summary so refresh ride detail for payment status and receipt
   for method/totals.
7. **Copy table:** approve plan defaults: `Cash` + supporting copy; completed Cash pending
   `Pay the driver directly. The driver confirms receipt in their app.`; deleted saved method
   `Saved payment method`; missing/invalid method type `unknown` never Cash; card/wallet keep
   existing `Paid`/pending/failed labels + public failure code.
8. **Cancellation fees:** Cash rides have no card retry; cancellation-fee obligations remain
   platform/card-only per API plan; no Cash retry UI.
9. **Story/E2E scope:** minimal stories + E2E — update affected existing stories (no new receipt/
   active-trip payoff compositions beyond affected existing Cash variants), necessary request-picker
   states, intentional baseline recapture, explicit card/cash Playwright/Maestro fixtures and mock
   wiring in e2eserver/test-kit. `RiderAccountStates` Payments management screen unchanged.

## Scope and model contract

1. **Request picker on `HomeScreen`:** collapsed control shows only selected option; pressing opens
   inline dropdown/menu listing Cash + saved methods (Cash first, then server-ordered saved methods,
   each row label/detail, server `Default` badge on saved default); selecting updates summary and
   closes menu; remove inline option list and `No payment method`. Menu dismisses on Escape/outside
   tap/Android back, returns focus to `rider-request-payment-selected`, scrollable/max-height at
   200% text, tokens only. Extract pure controlled menu reducer/helper
   (`requestPaymentMenuReducer`/`RequestPaymentControl`) so static-render tests cover open/closed/
   selected states; Playwright covers real press/focus.
2. **Cash-capable types** (`apps/rider/src/features/payments/payments.ts`):
   ```ts
   type RequestPaymentSelection =
     | { kind: 'auto' }
     | { kind: 'cash' }
     | { kind: 'method'; id: string };
   type ResolvedRequestPayment =
     | { kind: 'cash'; label: 'Cash'; detail: string; isDefault: boolean;
         submit: { paymentMethodType: 'cash' } }
     | { kind: 'method'; id: string; label: string; detail?: string; isDefault: boolean;
         submit: { paymentMethodId: string } };
   ```
   Remove `'none'`; `resolveRequestPayment(selection, methods)` returns `undefined` while
   loading/error; explicit Cash persists even with saved default card; explicit method falls back
   to `auto` if deleted; both reset with request draft on Done/sign-out. `Default` badge: saved
   method only when server `is_default===true`; Cash derived `Default` only when no saved default
   exists (not a server flag). Auto resolves saved default else Cash after methods settle and
   sends explicit resolved choice; never sends omitted payment fields.
3. **State matrix (code/tests):** methods `loading | error | loaded-empty | loaded-with-default |
   loaded-no-default` × picker collapsed/open × auto/cash/method resolution × confirmation
   open/submit/create-body. Returning from Payments shows loading, not transient Cash. Pass
   loading/error into `RequestConfirmationInput`; include selection/display fields in fingerprint;
   show `rider-request-payment-error` + Retry inline when collapsed too.
4. **Final confirmation:** snapshot gains resolved payment kind/label/detail/submit payload;
   `CreateInput` carries exact typed `{ paymentMethodType?: 'cash'; paymentMethodId?: string }`
   (exactly one); sheet shows `Cash` + supporting line or saved label/detail, never “No payment
   method”; fingerprint changes on Cash/saved/selection switch; Refresh stale flow unchanged;
   submit single-flight `rider-request-confirm-submit`.
5. **Payment state plumbing:** add strict `payment_method_type` parsing to receipt
   `receipt.payment` and ride `RidePaymentSnapshot`/`paymentStatusFromRide`; missing/invalid =
   `unknown`, never infer Cash. Add type to `RidePaymentPatch`/`paymentPatchFromRecord`/
   `mergeRidePaymentFields`/`paymentPatchFromRideMessage`, lifecycle `paymentRetryChange` and
   conflict retry target (`{kind:'cash'} | {kind:'method'; id}`). `canRetryRidePayment` false for
   Cash; hide `rider-ride-payment-retry`/`Attempt payment` and `503` copy; no payment-method switch
   on completed rides (API rule), so completed surfaces show read-only state with no change action.
6. **Ride payment picker + receipt:** replace `rider-ride-payment-option-none` with
   `rider-ride-payment-option-cash`; keep Cash visible independent of methods loading/error;
   switching to Cash sends API body; receipt/ride status copy: Cash pending `Payment pending`, Cash
   paid `Payment received` (both status selectors), card/wallet keep existing labels + public
   failure copy; completed pending Cash copy per resolved #7; receipt ledger rows method-agnostic
   (Captured/Net stay); update `receiptBreakdown.ts`, `receipt.test.ts`, history cancellation retry
   per #8.
7. **Convergence refresh:** explicit Refresh affordance on receipt/ride payment plus re-fetch on
   screen re-entry/foreground under stale guards (refresh ride detail + receipt/history; handle
   conditional 304/ETag correctly); test pending → driver confirm → refresh → received.
8. **Typed API boundary:** replace loose `Record<string, unknown>` builders
   (`services/api.ts:620-642,678-692`) with typed generated request bodies/pure builders tested
   against `HandlerRideRequest`/`HandlerUpdateRidePaymentMethodRequest`; regenerate client after
   API landing.

## Contract/selectors (update `design/specs/e2e-contract.md` + `flows.md` first)

- `rider-request-payment` root; `rider-request-payment-selected` collapsed control
  (`accessibilityRole="button"`, `accessibilityState={{expanded, disabled}}`, label includes
  selected method + optional `Default`, toggles menu); `rider-request-payment-menu` mounted only
  while open; `rider-request-payment-option-cash` (label `Cash` + exact supporting copy; replaces
  removed `-none`); `rider-request-payment-option-<id>` saved row with server `Default` only;
  error/retry per state matrix; `rider-ride-payment-option-cash`; receipt/ride payment statuses
  and refresh selector (e.g. `rider-ride-payment-refresh`/`rider-receipt-payment-refresh`, add to
  contract).
- Interaction/a11y: collapsed visible text only selected label (+Default marker); accessible
  labels include method name + Default; 48px target; menu order Cash then saved; outside/Escape/
  Android back dismiss; focus return; keyboard selection; menu scroll/max-height at 200%; tokens
  only, `useTextScale`, no raw literals; no `rider-*` literals in shared packages runtime.
- Docs: update `design/specs/e2e-contract.md` rows 37 (confirmation), 47 (receipt summary), 54
  (request payment), 55 (ride payment) and `design/specs/flows.md:91-97`; remove “No payment
  method”/`-none` everywhere for rider.

## Implementation touchpoints

- `apps/rider/src/features/payments/payments.ts` — selection/resolved types, Cash copy constant,
  default resolution, method-type parser, patch/merge/retry predicates, menu helper.
- `apps/rider/src/features/home/HomeScreen.tsx` — collapsed summary + controlled menu state,
  expanded/disabled accessibility, state matrix/loading/error/retry.
- `apps/rider/src/features/home/requestConfirmation.ts` — Cash-aware snapshot/create input/
  fingerprint/loading gating.
- `apps/rider/src/services/api.ts` + `apps/rider/App.tsx` — typed explicit create/change bodies,
  selection/reset/return-from-Payments loading, refresh wiring, receipt method props.
- `apps/rider/src/features/payments/RidePaymentSection.tsx`, `features/ride/{ReceiptScreen.tsx,
  receiptBreakdown.ts,state.ts}`, `features/history/history.ts` — Cash copy/status/retry/refresh.
- `packages/ui` — only generic picker/menu primitive if shared; role-agnostic props/copy/testIDs,
  tokens, `useTextScale`.
- Minimal Storybook: replace/rename `NoPayment` variants in
  `RiderRequestConfirmStates.stories.tsx:10,22,60,91`, `RideConfirmSheet.stories.tsx:77`,
  `RiderActiveTripStates.stories.tsx:101-125`, `RiderReceiptStates.stories.tsx:168-185`; add
  necessary picker collapsed/open/Cash/saved/loading/error/200% states (e.g. `RiderHomeStates` or
  minimal new composed fixture); update `packages/ui/test/rider-a11y.test.tsx` registry/assertions
  (`:610,618,744-817`); do not add extra payoff/receipt compositions beyond affected existing
  stories; capture baselines with `npm run visual:baselines:update` after review.

## Tests / verification

- Unit: `apps/rider/test/payments.test.ts` (selection/resolution state matrix, default rules,
  Cash/saved/deleted method, strict method/receipt type parsing, patch/merge, retry false for
  Cash, typed facade explicit bodies, no `none`, copy), `request-confirmation.test.ts`
  (snapshot/Cash/fingerprint/create input/loading gate), `request-confirm-overlay.test.tsx:155`,
  `receipt.test.ts:331-350` (receipt method field), `receipt-screen.test.tsx`, `history.test.ts`,
  `payments-screen.test.tsx`.
- Component/UI: static render collapsed/open/selected/loading/error/Cash/Default, no `-none`,
  exact copy, expanded/disabled accessibility, 200% text; receipt/active-trip Cash pending/paid/
  no-retry states; receipt method from `receipt.payment`; menu open/select/close via pure helper.
- E2E/Playwright `e2e/specs/rider-core.spec.ts`: update existing `No payment method`/inline option
  assertions (`:256`, `:734-735,765-793`); new flows: no-default Cash default (explicit Cash sent),
  saved default card wins (explicit id sent), explicit Cash override, saved non-default, loading/
  error gating, Cash active/receipt pending, driver companion confirm helper/API
  `POST /driver/rides/:id/payment/received` → Refresh → received/no retry/completed no change
  action; update e2e helpers/fixtures with `payment_method_type` and receipt method field.
- Docs/status: update contract/flows, `rider_app_plans/STATUS.md` on landing (delete plan after
  adversarial verification).
- Gates: `npm run api:check`, `npm run lint`, `npm run test:unit`, `npm run design:parity`,
  `npm run visual:baselines:update` (review), `npm run visual:baselines`, `npm run verify`,
  `npm run build:apps && npm test`; Android Maestro/manual on Windows host only.

## Out of scope

No API contract/migration implementation here (API chain head owns it); no driver UI; no
savings/promotion work; no change to Payments management screen; no extra payoff/receipt story
compositions beyond affected existing states.
