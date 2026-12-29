---
tag: request
depends_on: ["rider request-ride composer (STATUS.md)", "shared Sheet / CancellationSheet primitives (STATUS.md)"]
status: open
---

# Rider: final ride-request confirmation window

Add an explicit final review step between the Home quote composer and
`POST /api/v1/rides`: tapping **Confirm ride** opens a confirmation sheet that
restates the server-quoted total, the ordered route/stops, and the selected
vehicle/payment preferences, and only its own **Request ride** action creates
the ride. No API contract or server behavior changes are required.

## Goal

A rider cannot accidentally create a ride from a single tap on Home. Before the
create mutation, the rider sees the exact request payload a human cares about:

- **Final price** — the selected tier's API-quoted total and breakdown, formatted
  from the API currency/major-unit fields through the existing shared helpers
  (no client fee math, no hardcoded symbol).
- **Route stops (if any)** — pickup, ordered intermediate stops in visit order
  with their labels (or the explicit "No stops" state), and dropoff. The number
  of stops matches the draft that `POST /rides` will send.
- **Vehicle preferences** — the selected tier label plus the caveat that
  `vehicle_type` is a price tier only (dispatch does not guarantee that vehicle
  class), and the selected payment method (or "No payment method"). These are
  the only per-ride preferences the create contract accepts today.

## Assumptions / decisions

- **Always show the confirmation sheet** (locked 2026-12-29): no feature flag; Home's request
  button always opens it and only its `Request ride` action creates a ride.
- **Home CTA copy:** `Confirm ride` (locked 2026-12-29; selector stays `rider-request`).
- **Sheet copy:** title `Review your ride`, eyebrow `CONFIRM REQUEST`, primary `Request ride`,
  secondary `Back` (locked 2026-12-29; dismiss-to-edit only — no in-sheet tier/payment editing).
- **Sheet includes route distance + ETA summary** when known, in addition to pickup, ordered
  stops, dropoff, tier, payment and total (locked 2026-12-29; snapshot/staleness rules apply).
- "Vehicle preferences" here means the selected price tier/`vehicle_type` and
  payment method already captured on Home. Extra request attributes (child seat,
  AC, luggage, etc.) have no API contract; if product wants them, they need a
  separate `api_plans` plan and generated client change first.
- The confirmation sheet is a **rider composition over a role-agnostic shared
  primitive** in `@poc/ui` (built on the existing `Sheet`), following the
  `CancellationSheet` precedent. No role checks in `packages/`, no raw design
  values, tokens + props only.
- Opening the sheet does **not** write anything. Dismiss/backdrop/back/close
  discards the attempt and never calls `POST /rides`.
- One logical confirmation attempt uses one `Idempotency-Key`; the existing
  single-flight/ambiguous-create reconciliation (`resolveRideCreation`) stays
  the only create path. No auto-retry and no second create on double-tap.
- The displayed price is the server quote already returned by
  `POST /estimates/price`; the plan must not recompute or fabricate a total.
  If a stop/endpoint/tier/payment/quote change invalidates the snapshot, the
  sheet must not submit stale data.

## Current state (evidence)

- Home renders pickup/dropoff, stops, route summary, tier rows and selected-tier
  breakdown, payment-method options, and a sticky `rider-request` button whose
  `onRequest` currently calls the create handler directly —
  `apps/rider/src/features/home/HomeScreen.tsx:43-84,499-639`.
- The create handler builds `{pickup, dropoff, stops, vehicle_type,
  payment_method_id}` and resolves the create via `resolveRideCreation` —
  `apps/rider/App.tsx:766-830`, `apps/rider/src/features/ride/requestFlow.ts:33-76`.
- Quote state is REST-driven from `/navigation/route` + `/estimates/price` and
  is cleared on endpoint changes — `apps/rider/src/features/home/useLiveQuote.ts:58-135`.
- Shared sheet surface + accessible explicit-confirm pattern already exists —
  `packages/ui/src/components/Sheet.tsx:9-44`,
  `packages/ui/src/components/CancellationSheet.tsx:21-150`,
  `packages/ui/src/components/cancellation.ts:234+`.
- Existing formatting/tier/stop helpers: `apps/rider/src/features/ride/format.ts`,
  `estimateBreakdown.ts`, `itinerary.ts`, `routeSummary.ts`.
- Selector contract + e2e/Maestro flows currently expect one-tap `rider-request`
  → matching — `design/specs/e2e-contract.md:34`,
  `e2e/specs/rider-core.spec.ts`, `e2e/maestro/rider-core.yaml`.

## UX / behavior contract

1. **Trigger** — Home's existing `rider-request` button becomes the opener and
   its label is **Confirm ride** (locked 2026-12-29; testID stays `rider-request`).
   It stays disabled under the current conditions (loading, missing endpoints,
   no selected estimate/estimate error, request busy).
2. **Sheet contents** (scrollable, safe-area + keyboard aware, 200% text scale):
   - Title/eyebrow: **Review your ride** / **CONFIRM REQUEST** (locked).
   - Route section: pickup label, `Stop 1..N` rows in itinerary order with
     labels/`Stop N` fallback, then dropoff label; when there are no intermediate
     stops show an explicit "No stops" / direct route line. Never invent an
     address for a point without a label. When known, include the server route
     distance + ETA summary (no client calculation; omit if unknown).
   - Vehicle section: selected tier label and its price breakdown rows (reuse
     `estimateBreakdownRows`); total row uses `formatApiMoney`; unknown price
     shows `Price unavailable` rather than `$0`.
   - Payment section: selected payment method label/detail or
     "No payment method".
   - Total / primary action area: the API total (server quote) and one primary
     **Request ride** button; secondary **Back** dismiss button (closes to Home
     for edits; no in-sheet tier/payment editing).
3. **Snapshot + freshness** — On open, capture one immutable request draft
   snapshot (points, ordered stops, selected tier/estimate + currency, payment
   method, route summary/ETA if known). While the sheet is open, pause/ignore
   quote refreshes that would silently change the displayed price; if the
   underlying draft/quote context changes, mark the sheet stale, disable submit,
   and offer Refresh/Back instead of submitting mismatched data.
4. **Confirm** — `Request ride` submits that snapshot through the existing
   `handleRequest` create/reconcile path with one fresh `Idempotency-Key`,
   single-flight busy state ("Requesting…"), and no auto-retry. On success
   (created or reconciled) close the sheet and converge to matching/active ride
   exactly as today. On failure keep the sheet open with the public API message
   inline (`ErrorRow`); dismissed/closed sheet clears transient error.
5. **Dismiss / lifecycle** — Back, hardware back, and backdrop (if used) close
   without POST. A stage change (WS/restore, ride created, sign
   out, auth epoch change) closes the sheet and invalidates any in-flight
   result so a stale response cannot reopen or submit.
6. **Honesty** — No client arithmetic, no fake payment/tier guarantees, no
   estimated route line added by the sheet; keep existing `is_estimate` route
   banner semantics on Home if the sheet is opened from an estimate quote.
   Show the price from the quote as the request total, not a charged final fare.

## Selector contract (`design/specs/e2e-contract.md` first)

Keep `rider-request` as the Home opener. Add a contract row before code:

- `rider-request-confirm` — confirmation sheet root
- `rider-request-confirm-pickup`, `rider-request-confirm-dropoff`
- `rider-request-confirm-stops` — ordered stops list root; stop rows
  `rider-request-confirm-stop-<index>`
- `rider-request-confirm-tier`, `rider-request-confirm-payment`
- `rider-request-confirm-total`
- `rider-request-confirm-submit` — explicit `POST /rides` trigger
- `rider-request-confirm-dismiss`
- `rider-request-confirm-error`

Update the existing Quote row wording so `rider-request` means "open final
confirmation" and the submit action is `rider-request-confirm-submit`.

## Implementation tasks

1. **Contract/spec first**: update `design/specs/e2e-contract.md` selector row;
   note the flow change in `design/specs/flows.md` rider loop step 2→4 (Home
   quote → review confirmation → matching `POST /rides`).
2. **Shared primitive** (`packages/ui`):
   - Add `RideConfirmSheet` (or similarly named role-agnostic review sheet) +
     props/types in `packages/ui/src/components/`, exported from the barrel.
     Sections/rows receive already-formatted strings; one primary/secondary
     action pair, busy/error state, a11y roles/labels/live status, `textScale`,
     token-only styling. Keep it role-agnostic (no rider/driver branches).
   - Add `RideConfirmSheet.stories.tsx` covering with/without stops, payment
     selected/none, loading/unknown price, error, busy and 200% scale; include
     in rider composition stories/visual baselines intentionally.
3. **Pure request-confirmation helper** (`apps/rider/src/features/requestConfirmation.ts`
   or under `features/home/`): build/validate the immutable snapshot from
   `pickup`, `dropoff`, `intermediateStops`, `selectedTier` + estimates/currency,
   resolved payment method and route summary; expose `canOpen` / `canSubmit` /
   `isStale` and row-building views (stops order, labels, total/breakdown) so
   the screen has no ad-hoc formatting or client math. Unit test all edge cases
   (no stops, max stops/labels missing, unknown price/currency, no payment,
   stale context, busy/double submit).
4. **Wire Home + App**:
   - Home: `rider-request` opens the sheet (`onRequest` becomes `onReview`);
     render the sheet as an overlay/modal above Home without hiding the
     underlying map/state; wire dismiss/submit/retry callbacks and busy/error.
   - App: add confirmation open/snapshot state; gate quote-driven mutations and
     stage changes (close/invalidate on `rideCreated`/`rideRestored`/sign-out);
     refactor `handleRequest` to accept/validate the snapshot (or its revalidated
     equivalent) and keep `resolveRideCreation` + idempotency key + busy ref
     unchanged. Ensure no `POST /rides` path remains reachable from Home
     without the confirmation submit.
   - Close the sheet on `setStage` transitions and reset `requestError` as today.
5. **E2E + Maestro**: update Playwright rider-core and Maestro rider-core to
   open confirmation, assert price/stops/tier/payment rows, assert dismissing
   makes zero `POST /rides` calls, then submit and reach matching; keep existing
   honesty assertions and add no-POST-before-submit coverage.
6. **Docs/status**: update `rider_app_plans/STATUS.md` `[request]` entry on
   landing (condense one-line capability with evidence, delete this plan file).

## Non-goals

- No API/OpenAPI changes; no new preference fields or dispatch semantics.
- No changes to server-side quoting, fee math or ride creation reconciliation.
- No new map route drawing inside the confirmation sheet.
- Not a replacement for cancellation confirmation (separate landed flow).

## Verification

- `npm run lint`, `npm run test:unit`, `npm run design:parity`,
  `npm run visual:baselines`, `npm run build:apps && npm test` (`npm run verify`).
- Playwright rider-core covers open → dismiss (no POST) → re-open → submit →
  matching; includes stops + payment + price assertions.
- `npm run test:android` on the native Windows emulator host (`AGENTS.md` fact 1)
  for the Maestro flow.
- `npm run api:check` unchanged (no contract change).

## Exit criteria

- `rider-request` never calls `POST /rides` directly; only
  `rider-request-confirm-submit` can create a ride, exactly once per explicit
  confirm with reconciliation on ambiguity.
- The sheet shows API-provided total/breakdown, ordered stops (or no-stops
  state), selected tier caveat, and payment method using shared formatting.
- Dismiss/back/backdrop/stale-state produce zero create requests.
- A11y, 200% scale, Storybook/baselines, selector contract, unit + web e2e
  gates are green; native Maestro flow verified on the Windows host.
