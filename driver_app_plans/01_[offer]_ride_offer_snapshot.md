---
tag: offer
depends_on: ["api_plans/[offer]_driver_offer_snapshot.md"]
status: open
---

# Driver: ride offer card from the WS snapshot (stage 01)

> **Stage 01 of the `offer` chain** — depends on the open API chain head
> `api_plans/[offer]_driver_offer_snapshot.md`. Do not render new offer fields from a REST
> fallback; consume the WS snapshot once the API contract lands.

## Goal

Replace the driver offer card's placeholder copy (`Offer expiry unavailable`, `Pickup details
unavailable`, `Dropoff details unavailable`, `ETA unavailable`, `Amount unavailable`) with a
decision-ready card fed by the enriched `ride.offer` snapshot:

- **countdown** from server `expires_at` + `offer_timeout_seconds`,
- **pickup area + distance** and **dropoff area** (no exact address/coordinates before accept),
- **both ETAs**: pickup ETA (driver → pickup) and trip ETA (pickup → dropoff),
- **trip distance + duration**, **intermediate stop count** (only when > 0),
- **estimated driver earnings** from server minor units + currency, and
- **explicit Accept / Pass / expiry Dismiss** actions, with missing values **hidden** rather than
  permanently labelled unavailable.

## Current state (evidence)

- `OfferSheet` renders `OfferCard` with `offer.pickupAddress ?? 'Pickup details unavailable'`,
  `offer.dropoffAddress ?? 'Dropoff details unavailable'`, `formatRideAmount(offer.estimateMajor,
  offer.currency)`, `etaLabel(etaSeconds)`, and countdown via `offer.totalSeconds` —
  `apps/driver/src/features/offer/OfferSheet.tsx:37-88`.
- `App.tsx` handles `ride.offer` by parsing the frame then calling
  `driverApi.getRideById(rideId)` as a fallback (`apps/driver/App.tsx:646-679`); that read is 404
  for pending offered drivers, leaving every optional field undefined.
- `offerFromMessage`/`expiryFrom` already parse optional additive fields, and countdown copy lives
  in `packages/ui/src/components/OfferCountdown.ts` + `OfferCard.tsx`; existing driver STATUS
  records the current honest-unavailable fallback (`driver_app_plans/STATUS.md` `[offer]`).
- Existing selectors (`driver-offer`, `driver-offer-countdown`, `driver-offer-accept`,
  `driver-offer-pass`, `driver-offer-dismiss`) are documented in `design/specs/e2e-contract.md`.

## Locked product decisions (owner answers, 2026-12-29)

1. **WS snapshot only**: no `GET /driver/offers/:rideId`; remove the pending-offer ride fetch from
   `App.tsx`. The accepted trip flow continues to fetch the assigned ride for full addresses.
2. **Expiry**: consume `expires_at` + `offer_timeout_seconds`; show countdown bar and seconds when
   present; if absent, hide the expiry row (no permanent "unavailable" label, no client-invented
   timer). Expired state remains explicit Dismiss, Accept/Pass disabled.
3. **ETA**: show both `Pickup ETA` (driver → pickup, `pickup_eta_seconds`) and `Trip ETA`
   (pickup → dropoff, `trip_eta_seconds`), plus `pickup_distance_m` and `trip_distance_m`.
4. **Privacy before accept**: show coarse area labels + distances/ETAs only. Do not render exact
   pickup/dropoff addresses, coordinates, or a route preview drawn to exact endpoints before
   accept. After accept the existing trip screen owns exact addresses and route.
5. **Money**: show estimated driver earnings (`payout_amount_minor` + `currency` +
   `minor_unit_exponent`), labelled as estimated earnings; never compute commission or money on
   the client, never show rider payment metadata.
6. **Extras**: include trip distance + trip duration (trip ETA), intermediate stop count when > 0,
   and pickup distance. Do not add vehicle tier or rider name/rating in this plan.
7. **Missing data**: don't render the old unavailable strings on the offer card. Show a short
   loading skeleton only while the snapshot is initialising, then collapse rows whose values are
   absent (unknown ETA/distance/area/payout/expiry are simply omitted).

## Scope

In scope:

- `apps/driver/src/core/model.ts`: extend `OfferDetails` with snapshot fields; keep defensive
  parsing and no invented defaults.
- `apps/driver/src/core/offer.ts`: parse the new fields in `offerFromMessage`; expiry helpers use
  `expires_at` + `offer_timeout_seconds`; add pure parse/format/remaining-time helpers and tests.
- `apps/driver/App.tsx`: set the offer from the snapshot; remove the pending `getRideById` fallback
  at lines 656-678; keep offer token/staleness guards, accept/decline/expiry handling, and the
  online map/socket behavior unchanged.
- `apps/driver/src/features/offer/OfferSheet.tsx` and `apps/driver/src/features/trip/routeTargets.ts`
  if needed: stop passing offer placeholder strings; no pre-accept route preview from exact
  endpoints; map remains live behind the card.
- `packages/ui/src/components/OfferCard.tsx` (role-agnostic shared primitive): optional value props
  for countdown, pickup area/distance/ETA, dropoff area/trip distance/trip ETA/stops, payout, and
  loading state; collapse absent rows; preserve Accept/Pass/Dismiss accessibility and 56 px driver
  targets. Do not add role checks to `packages/ui`.
- `packages/ui/src/components/OfferCard.stories.tsx` + any composed driver offer states: add
  full-snapshot, missing-field, expiry, unknown-route, and payout states; regenerate intentional
  visual baselines.
- `design/specs/e2e-contract.md` and `design/specs/flows.md`: document new offer selectors/data
  contract and remove the old offer unavailable-copy expectation; update e2e helpers/fixtures
  (`e2e/helpers.ts`, `e2e/specs/driver-core.spec.ts`) for the new payload/missing-field behavior.
- `apps/driver/test/offer-countdown.test.ts` and new unit/UI tests for parser, formula-free payout
  formatting, countdown, loading/collapse, privacy (no address/coords rendered), and accessibility.
- Update `driver_app_plans/STATUS.md` `[offer]` invariant/landed evidence once landed.

Out of scope:

- API payload/transport/routing work (API plan).
- Rider identity/rating, vehicle tier, in-offer route polyline, new REST endpoints, map redesign,
  or login/other driver screens.
- Changing offer timeout or accept/decline backend semantics.

## Copy and layout intent

- Header: keep `OFFER` eyebrow + `New Ride Offer` title (attention).
- Countdown: expiry bar + `mm:ss` from server expiry; expiry row hidden if absent.
- Pickup row: area label (e.g. `Escazú area`) + distance from driver (e.g. `0.8 km away`) +
  `Pickup ETA 3 min`.
- Dropoff row: area label + `Trip 5.4 km · Trip ETA 13 min`; show `2 stops` chip only when
  `stops_count > 0`.
- Money: `Estimated earnings` label + formatted minor-unit amount/currency (e.g. `$10.54`).
- Actions: `Pass` / `Accept`, or `Dismiss` when expired; no unavailable placeholders on offer.

## Selector / contract updates (design gate first)

Add or confirm literal selectors for the rendered fields (e.g. `driver-offer-pickup-area`,
`driver-offer-pickup-distance`, `driver-offer-pickup-eta`, `driver-offer-dropoff-area`,
`driver-offer-trip-distance`, `driver-offer-trip-eta`, `driver-offer-stops`,
`driver-offer-payout`, `driver-offer-expiry`) and update `design/specs/e2e-contract.md` before
writing tests that rely on them. Keep `driver-offer`, `driver-offer-countdown`,
`driver-offer-accept`, `driver-offer-pass`, and `driver-offer-dismiss` stable. Decide and record
how `driver-eta-unavailable` is used on other driver surfaces (offer no longer shows the
unavailable label).

## Verification

- `npm run test:unit` (new parser/offer/UI tests; update old offer-countdown expectations)
- `npm run lint`
- `npm run visual:baselines` after intentional baseline updates (Storybook states covered)
- `npm run design:parity`
- `npm run verify` (including Playwright driver E2E; update `unknown-eta` fixture to assert the
  ETA row hides rather than shows `driver-eta-unavailable`)
- `npm run test:android` on native Windows for the Maestro driver offer flow if selectors/copy
  change in a way that affects it
- Adversarial review before recording landed in `driver_app_plans/STATUS.md` (`[offer]`).
