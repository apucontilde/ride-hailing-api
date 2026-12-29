---
tag: promotions
status: open
depends_on: ["landed rider promotions API (api_plans/STATUS.md [promotions])", "landed Expo rider thin loop (STATUS.md)"]
---

# Rider: Promotions and promo codes

## Goal

Let a rider see available promotions and apply a real promo code to an existing open ride (or a
server-evaluated quote), with no fake discounts and no client-side discount math.

## Backend contract (landed)

- `GET /api/v1/promotions` is rider-only, cursor-paginated (`limit` default 20/max 50, opaque
  `cursor`, `{promotions, next_cursor?, has_more}`). Optional `region_id`/`vehicle_type` filters
  return only active, effective, eligible promotions scoped to one region and one ISO-4217
  currency; legacy page params are rejected 422.
- `POST /api/v1/promotions/apply` accepts
  `{code, region_id, currency, vehicle_type, fare_cents, ride_id?}`:
  - without `ride_id`, returns a non-mutating quote evaluation
    `{message, redeemed:false, promotion, base_fare_cents, discount_cents, final_fare_cents, currency}`;
  - with `ride_id`, atomically redeems on the rider's open ride, updates the ride's integer
    `discount_minor`/total breakdown, writes the redemption/outbox row, and replays on the same
    optional `Idempotency-Key`; only one redemption per ride (no stacking). Receipt/completion
    preserve the booked integer discount snapshot; `receipt.breakdown.discount_minor` is the
    authoritative discount display.
- All promotion money is integer minor units (`discount_cents`/`fare_cents`/`base_fare_cents`/
  `final_fare_cents`); discount types are `fixed_cents` or `percentage_bps` (10000 bps = 100%,
  server half-up rounding). Errors use the standard envelope: unknown code/foreign missing ride
  `404 NOT_FOUND`; inactive/archived/expired/not-yet-effective/region/currency/vehicle/min-fare/
  new-rider/limit/exhausted/already-applied/idempotency conflict `409 CONFLICT`; malformed input,
  missing `region_id`/`fare_cents`, bad cursor `422 VALIDATION_ERROR`. Render the public message
  verbatim.
- `FEATURE_PROMOTIONS_ENABLED` is global-only and default-off; `/api/v1/version` exposes
  `features.promotions.enabled`. When off, promotion routes answer `404` and the app must hide
  promo entry points and make no promo calls.
- **Remaining API gap:** `POST /api/v1/estimates/price` / `POST /api/v1/rides` do not accept a
  pre-booking `promo_code` yet; the pre-booking reservation/expiry product/DTO contract is open in
  `api_plans/[promotions]_rider_promotions.md`. Until it lands, the app can only list promotions,
  evaluate a quote via `/promotions/apply` without `ride_id`, or redeem against an existing open
  ride. Do not fake a discounted pre-booking quote.

## App scope (current state: no promotions UI landed yet)

- **Capability gate:** fetch `GET /api/v1/version` through the existing version/capability
  pattern (fail closed on error/malformed); when `features.promotions.enabled !== true`, hide
  promo entry points, do not call `/promotions*`, and keep the normal request/receipt flow
  unchanged.
- **Available promotions:** load `GET /promotions` with `limit`/`cursor` through the generated
  client, show a cursor-paginated list/empty/retryable-error state with explicit Load more (never
  parse/construct cursors), and display server fields only (no hardcoded labels/discounts).
- **Apply to open ride:** provide a promo-code entry/apply flow on the active/matching ride
  surface using the ride's authoritative `region_id`/`currency`/`vehicle_type` and fare in integer
  minor units; call `POST /promotions/apply` with `ride_id` and one `Idempotency-Key` per logical
  apply. Show loading/disabled state, render success/error messages verbatim, never double-apply
  on retry of the same action (reuse key only for the exact same request), and update the ride
  state/breakdown from the authoritative response or re-read the ride after success/conflict.
  Clear stale promo state when switching rides/sessions; never apply to a closed ride.
- **Quote evaluation (when no ride is open or as a preview):** use the non-mutating
  `POST /promotions/apply` without `ride_id` to show server `base_fare_cents`/`discount_cents`/
  `final_fare_cents` for the current quote context; label it clearly as an evaluation and do not
  claim it is reserved or applied to a future booking. Pickup/destination/stop/vehicle changes
  invalidate the evaluation and require re-evaluation; never compute a discount locally.
- **Receipt/history:** ensure the rider receipt exposes the server
  `receipt.breakdown.discount_minor` row per the receipt breakdown plan; no client-side discount
  recomputation or legacy float discount field.

## Selectors

Add `rider-promo`, `rider-promo-list`, `rider-promo-load-more`, `rider-promo-input`,
`rider-promo-apply`, `rider-promo-clear`, `rider-promo-error`, `rider-promo-applied`, and
`rider-promo-evaluation` to `design/specs/e2e-contract.md` before implementation. Preserve all
existing request/receipt selectors.

## Invariants and tests

- Never hardcode a discount/currency/promo result or show a client-computed total; only
  API-returned money/components/messages are rendered.
- A failed apply never leaves a previous promo marked applied; a 409/422/404 shows the public
  message and refreshes authoritative ride state where needed.
- Promo state never bypasses pickup/dropoff/stop validation or route-honesty rules.
- Unit tests for capability fail-closed, cursor list parsing/load-more/error, apply request
  building (one idempotency key, integer cents), quote evaluation invalidation, error mappings,
  stale-response guards, and receipt discount row rendering; update test-kit fixtures/mocks and
  composed Storybook states/baselines if new UI is added.
- `npm run lint && npm run test:unit && npm run design:parity && npm run visual:baselines`
  (when UI changes), `npm run build:apps`, `npm run api:check`; Android Maestro gates remain
  Windows-host only per `AGENTS.md` fact 1.
