---
tag: request
status: open
depends_on: ["landed Expo rider thin loop (STATUS.md)"]
---

# Rider: Request-ride screen completeness

## Goal

Turn the current request-ride screen scaffold into the complete pre-booking surface: a real pickup,
editable drop-off, ordered intermediate stops, route summary, a live quote with a tier breakdown,
nearby-driver context, and clear entry points for payment, promotions, favorites, and preferences
when those capabilities have real backend endpoints.

## Current state

- `HomeScreen.tsx` renders the hardcoded `DEFAULT_PICKUP` / `DEFAULT_DROPOFF` from `App.tsx:42-43`;
  there is no current-location or intermediate-stop control.
- Estimate rows show only `detail="Price tier only"` and the total; tier breakdown, route summary,
  nearby-driver count, clear/swap, and `Use current location` are not wired.
- The Home `Appearance` scaffold (`rider-profile-settings` + inline control) has been removed;
  the menu owns authenticated appearance and `[profile]` owns profile.
- `/places/geocode`, `/geo/nearby-drivers`, `/estimates/price` with `stops`, and `/rides` with
  `stops` are already implemented API-side; `/places/details` is still a stub.

## Definition of ready (implementation notes)

- Work from the current rider app: `apps/rider/src/features/home/HomeScreen.tsx`,
  `apps/rider/src/features/home/useLiveQuote.ts`, `apps/rider/src/features/map/{MapView.web,MapView.native,types}.tsx`,
  `apps/rider/src/services/{api,location}.ts`, and `apps/rider/App.tsx`.
- Do not touch unrelated parallel work in `packages/ui` or `apps/driver`; keep any existing icon /
  TopBar changes intact. No new npm dependencies are required for this plan.
- The generated operations to use are already present: `getPlacesGeocode`, `getGeoNearbyDrivers`,
  `postEstimatesPrice`, `postRides`, `putGeoRiderLocation`. `HandlerEstimatesPriceResponse` carries
  `base_fare`, `distance_fare`, `time_fare`, `surge_multiplier`, `demand_multiplier`,
  `supply_multiplier`, `grade_uplift_pct`, `legs`, `is_estimate`, `total`, and `currency`.
  `HandlerNearbyDriversResponse.drivers` is `unknown` in the generated schema, so normalize it at
  the app edge exactly as `normalizePlaces` does.
- Keep the existing `HomeScreen` props compatible where possible, but make `pickup`/`dropoff`
  nullable and pass empty-route state until both endpoints exist. Existing Playwright helpers click
  `rider-place-search` on Home and type `E2E`; that testID must remain on the dropoff button.
- Add pure helpers/tests in `apps/rider/test/` for new parsing/state logic rather than only UI
  snapshots.

## Scope

- Use the existing device-location helper (`apps/rider/src/services/location.ts`) on Home: when
  permission is granted, seed pickup from the fix and offer `Use current location` / retry states;
  never fabricate a fix when permission is denied. A manual pickup remains user-controlled.
- Start without a hardcoded destination (remove `DEFAULT_PICKUP` / `DEFAULT_DROPOFF` defaults) so
  the screen reflects real user selections and an empty `Where to?` state never quotes a fictional
  trip.
- **Remove the example route from the Home map.** With no destination selected, do not call
  `POST /estimates/price` or `GET /navigation/route`, do not draw any route polyline, and do not show
  a route error banner. Keep the map's existing marker vocabulary: show the current pickup/current
  location with the existing `pickup` marker (white ring with the pickup border in
  `MapView.web.tsx` / `MapView.native.tsx`); once a destination is selected, render the existing
  pickup/dropoff markers and route exactly as today. Do not introduce a new marker style for this
  change.
- Pickup/drop-off controls: existing place search, clear destination, swap pickup/drop-off, and
  reverse geocode selected coordinates through `GET /api/v1/places/geocode` (real backend). Quote
  and route refresh only when both endpoints are valid.
- Add ordered intermediate stops using `stops` on `POST /api/v1/estimates/price` and
  `POST /api/v1/rides`: add, remove, and reorder up to `RIDE_MAX_STOPS`; the array order is the
  visit order and the final destination remains the top-level dropoff. Quote and request must send
  the identical itinerary.
- Show a route summary (distance, duration, estimate caption) with the existing honesty rules:
  `is_estimate` keeps the API geometry behind the estimate banner, any route error draws no line,
  and unknown ETA (`300` or missing) renders `ETA unavailable`, never a countdown.
- Show nearby drivers from `GET /api/v1/geo/nearby-drivers` when a pickup is known, with explicit
  loading and retryable error states; never render an error as a zero count.
- Expand the selected tier to show the estimate breakdown (base, distance, time,
  conditions/surge/demand/supply, grade uplift as provided, total) using API currency and the shared
  money formatter. Keep the price-tier-only invariant visible; vehicle class never affects dispatch.
- Confirm button reads `Confirm <displayName>` for the selected tier, is disabled while loading or
  incomplete, and keeps the `Idempotency-Key` header on `POST /api/v1/rides`.
- Keep the request-ride form free of appearance options; the menu footer owns authenticated
  appearance selection and login keeps only its pre-auth control.
- Payment, promotions, favorites, and preferences controls enter the screen only through their own
  plans below, after their backend endpoints stop returning stubs.

## Selectors

Add `rider-current-location`, `rider-route-summary`, `rider-nearby-drivers`, `rider-stops`,
`rider-stop-add`, `rider-stop-remove-<index>`, `rider-stop-reorder-<index>`, `rider-dropoff-clear`,
and `rider-tier-detail-<tierId>` to `design/specs/e2e-contract.md` before implementation. Keep
`rider-home`, `rider-pickup`, `rider-dropoff`, `rider-quote`, `rider-tier-<tierId>`,
`rider-request`, and the route-honesty selectors unchanged.

## Invariants

- No route or quote request is made for a missing endpoint; no client-synthesized straight line.
- `stops` order is the visit order; the final destination is always the top-level dropoff.
- `vehicle_type` is a price tier only; money comes from API major units and the returned currency;
  never hardcode a symbol.
- API `error.message` is rendered verbatim; 5xx failures are retryable.
- Do not call a stub API from the app until its backend plan lands.
- Shared UI primitives live in `packages/ui`; screens use tokens only.

## Verification

```bash
npm run lint && npm run test:unit && npm run design:parity
npm run build:apps && npm test
npm run test:android   # native Windows emulator host only
```
