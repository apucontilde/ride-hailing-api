---
tag: payments
depends_on: ["api_plans/[payments]_rider_default_payment_method.md"]
status: open
---

# Rider: Payments menu screen — manage methods and choose a default

> **Stage 01 of the `payments` chain** — depends on the **open** API chain head
> `api_plans/[payments]_rider_default_payment_method.md`. Do not fake default state before the
> generated client exposes `is_default` and `PUT /rider/payment-methods/{id}/default`.

## Goal

Add a first-class **Payments** (label: “Payment methods”) item to the rider app's sidebar menu
that opens a dedicated screen where the rider can list, add, delete, and choose a **default**
payment method. Make that screen the single home for payment-method management (moving it out of
Profile), and make the chosen default preselect in the request-ride payment picker.

Current state:
- Menu items are Home, Ride history, Profile, Safety & SOS, Feedback
  (`apps/rider/src/features/menu/AppMenu.tsx`, `apps/rider/src/features/ride/state.ts`
  `RiderStage` / `RiderMenuSection` / `isRiderMenuSection`, rendered by `apps/rider/App.tsx`).
- Payment-method management is embedded in
  `apps/rider/src/features/profile/ProfileScreen.tsx` via
  `apps/rider/src/features/payments/PaymentMethodsSection.tsx` (root `rider-payment-methods`).
- The request screen loads methods through `usePaymentMethods` and sends only an explicitly
  selected `payment_method_id`; state starts `selectedPaymentMethodId = undefined`
  (`apps/rider/App.tsx:177`, `apps/rider/src/features/home/HomeScreen.tsx`).
- Existing payment selectors are locked in `design/specs/e2e-contract.md` and covered by
  `packages/ui/test/rider-a11y.test.tsx`, Storybook `RiderAccountStates`, and
  `apps/rider/test/payments.test.ts`.

## Product and navigation decisions

1. **Menu entry:** label “Payment methods”, section id `payments`, icon `card`, description
   “Saved methods and default”, active highlight when selected; selector
   `rider-menu-item-payments`. Add `'payments'` to `RiderStage` / `RiderMenuSection` (and
   `isRiderMenuSection`), render the new screen from `App.tsx` for `menuSection === 'payments'`,
   use the existing `rider-section-back` leading slot, close the drawer on navigation, and
   reset/clear state on sign-out.
2. **Single management home:** remove `PaymentMethodsSection` from `ProfileScreen`. The new
   `PaymentsScreen` owns list/add/delete/default and all existing payment selectors. Update the
   history/receipt cancellation “open payment methods” callback
   (`apps/rider/src/features/history/HistoryScreen.tsx`, `App.tsx`) to navigate to
   `menuSection: 'payments'` instead of `'profile'`.
3. **Default is explicit and server-authoritative:** show a visible Default marker/badge only
   from API `is_default === true`; a “Set as default” action calls the new
   `PUT /rider/payment-methods/{id}/default` via a typed `riderApi.setDefaultPaymentMethod(id)`
   facade that always sends an `Idempotency-Key`. On success apply only the server-returned
   method (one default, others cleared); never optimistically mark before confirmation. Repeat
   setting the current default is a no-op/disabled; errors render the public API message verbatim
   (retryable), keep current list/selection, and allow retry. A 404/409 stale list reloads the
   authoritative list rather than fabricating state. Do not auto-set the first method as default.
4. **Request-ride preselect:** add `isDefault: boolean` to `RiderPaymentMethodView`
   (`paymentMethodFromApi` / `paymentMethodsFromResponse` default missing/non-boolean to
   `false`; never copy unknown/sensitive fields). Add pure helpers (e.g.
   `defaultPaymentMethodId(methods)`, `resolveRequestPaymentPaymentMethod(methods, selection)`)
   and model explicit selection as:
   - **auto** (initial state, no user choice yet): use the loaded default when present, else no
     method (`rider-request-payment-none` selected);
   - **none** (user pressed “No payment method”): stay none even if a default exists;
   - **method(id)**: keep the chosen method while it still exists; if deleted, fall back to auto
     (default if any, else none).
   A default changed on the Payments screen is reflected for an auto selection; explicit
   none/method choices are preserved. Reset explicit selection on ride completion/sign-out as
   today. Show a “Default” detail/marker on the request payment option (`rider-request-payment-*`
   selectors preserved). Do not change server ride-create semantics or send a default unless it
   resolves to a saved selected method.
5. **Lightweight UI only:** reuse shared `@poc/ui` primitives and tokens; no app-local shims, no
   raw design values. Keep safe metadata display (`paymentMethodLabel`, `paymentMethodDetail`).
   Loading, empty, error/retry, busy/single-flight guards, stacked layout at 200% text scale, and
   accessible names/roles must match the existing section's standards.

## Selectors and design contract (update contract first)

Update `design/specs/e2e-contract.md` (and `design/specs/flows.md` if it enumerates menu items)
**before** screen code:

- Rider Menu row: add `rider-menu-item-payments`.
- Rider payment methods row: keep existing `rider-payment-methods`, `rider-payment-method-<id>`,
  `rider-payment-method-add`, `rider-payment-method-remove`, `rider-payment-method-type-card`,
  `rider-payment-method-type-wallet`, `rider-payment-method-brand`,
  `rider-payment-method-last4`, `rider-payment-method-exp-month`,
  `rider-payment-method-exp-year`, `rider-payment-error`; note they now live on the Payments
  screen. Add `rider-payments` (screen root), `rider-payment-method-default-<id>` (Set as
  default action), `rider-payment-method-default-badge-<id>` (server-confirmed Default marker),
  and a live status if a success announcement is added (one stable ID, e.g.
  `rider-payment-default-status`).
- Request payment selectors stay `rider-request-payment`, `rider-request-payment-none`,
  `rider-request-payment-option-<id>`, `rider-request-payment-error`.
- Verify no selector is invented outside the contract (existing `rider-a11y.test.tsx` guard).

## Implementation surfaces

- **State/navigation:** `apps/rider/src/features/ride/state.ts` (`RiderStage`,
  `RiderMenuSection`, `isRiderMenuSection`), `apps/rider/src/features/menu/AppMenu.tsx` (menu
  item + ordering), `apps/rider/App.tsx` (render `PaymentsScreen`, history callback target,
  selection state/derivations, sign-out/completion reset).
- **Screen:** new `apps/rider/src/features/payments/PaymentsScreen.tsx` (uses `ScreenFrame`,
  `SectionHeader`, wraps shared list/add controls). Refactor/extend
  `PaymentMethodsSection.tsx` as needed so the list, add form, delete, default action/badge,
  loading/empty/error states, and `usePaymentMethods` stay cohesive; remove it from
  `ProfileScreen.tsx`. `usePaymentMethods` must expose update/reload helpers used after
  add/delete/set-default without stale-response races.
- **Client/data:** extend `apps/rider/src/services/api.ts` with
  `setDefaultPaymentMethod(id, idempotencyKey = newIdempotencyKey())` using the generated
  operation; update generated client only through `npm run api:generate` after the API plan
  lands. Extend `payments.ts` view parsing/helpers and `HomeScreen.tsx` payment option UI for the
  Default marker and explicit none/auto selection.
- **Stories/visual:** add/update Storybook states for the Payments screen (default row, loading,
  empty, error, in-use delete error, 200% text scale) in `RiderAccountStates.stories.tsx` /
  `RiderCompositionFixtures.tsx` as appropriate; keep profile story free of payment management;
  regenerate/approve impacted visual baselines with `npm run visual:baselines:update`. Update
  `packages/ui/test/rider-a11y.test.tsx` selector manifest, touch targets, contrast, and 200%
  checks for the new screen/selectors.

## Tests and acceptance criteria

- Unit/helper tests in `apps/rider/test/payments.test.ts`:
  - parsing `is_default` strictly (missing/false/true, no sensitive fields copied);
  - default resolution for auto/none/method selections, default changes, deleted selected method
    fallback, and no default;
  - request body/idempotency behavior for default action; API failure keeps state and surfaces
    the API message.
- Screen/component tests (react-test-renderer/jsdom patterns already in `apps/rider/test`) for:
  - menu item opens Payments screen; back/close behavior; history callback goes to Payments;
  - list/add/delete/default success and busy single-flight; default badge only after server
    response; error/retry; 404/409 reload; empty state; profile no longer contains payment
    management;
  - request screen preselects default and preserves explicit “No payment method”.
- Update any existing tests/Storybook fixtures expecting `PaymentMethodsSection` in Profile or
  `RiderMenuSection` union.
- E2E (web): add deterministic coverage in `e2e/specs/rider-core.spec.ts` for opening the
  Payments menu item, seeing a saved method, setting it default, and seeing the default marker
  on the screen and request picker (use API fixtures/seeded methods; do not depend on external
  card vaults).
- Acceptance: after the generated client includes the API contract, the rider can open the menu
  → Payment methods on every authenticated stage, add/delete methods, choose one default with
  loading/error handling, and see that server-confirmed default marked and preselected for a new
  request; no fake default/paid state, no duplicate management entry in Profile, no regressed
  selectors or a11y/design gates.

## Verification

```bash
npm run api:check
npm run lint && npm run test:unit
npm run design:parity
npm run visual:baselines
npm run verify
```

Native Android check (`npm run test:android`) only on the native Windows emulator host
(`AGENTS.md` fact 1). Per `skills/plan-management/SKILL.md`, land only after the
`antagonistic-reviewer` checks code evidence against this plan.

## Out of scope

- Real card/wallet vault or provider tokenization; auto-charging/default applied silently by the
  server on ride creation; multiple defaults; driver payment UI; server-side preference sync
  beyond the default flag; changing existing ride-payment recovery flows.
