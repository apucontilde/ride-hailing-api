---
tag: offer
depends_on: ["landed dispatch offer loop + WS ride.offer frame (api_plans/STATUS.md)", "landed region-scoped routing/navigation service (api_plans/STATUS.md)", "landed driver payout commission config (api_plans/STATUS.md)", "landed places search data (api_plans/STATUS.md)"]
status: open
---

# API: rich driver offer snapshot over WS (chain head)

> **Unnumbered chain head.** Its prerequisites are landed capabilities. The driver-app half is
> `driver_app_plans/01_[offer]_ride_offer_snapshot.md`.

## Goal

Make the driver ride-offer card useful and honest. Today `ride.offer` carries only `ride_id`
(`internal/service/dispatch.go:498-501`), and the driver app's REST fallback
(`apps/driver/App.tsx:656-678`, `GET /api/v1/driver/rides/:id`) is hidden as 404 while the ride is
`pending` because the offered driver is not yet the assigned driver (`internal/authz/policy.go:143-156`).
The offer card therefore renders `Offer expiry unavailable`, `Pickup details unavailable`,
`Dropoff details unavailable`, `ETA unavailable`, and `Amount unavailable`.

Deliver an **additive, privacy-safe WS snapshot** on `ride.offer` so the driver app can show:

- server-owned expiry (`expires_at` + total duration),
- pickup/dropoff **area labels + distances** (never exact addresses or coordinates before accept),
- both **pickup ETA** (driver → pickup) and **trip ETA** (pickup → dropoff),
- **trip distance + duration**, intermediate **stop count**, and
- server-computed **estimated driver earnings** (after commission).

## Current state (evidence)

- Dispatch sends `ride.offer` with `Data: map[string]string{"ride_id": rideID}` only —
  `internal/service/dispatch.go:498-501`.
- The offer timer is `offerTimeout = 30 * time.Second` — `internal/service/dispatch_observability.go:218-219`;
  the frame never carries the deadline or duration.
- Driver app parses additive fields in `apps/driver/src/core/offer.ts:49-80` (`pickup`,
  `dropoff`, `pickup_address`, `dropoff_address`, `fare`, `estimate`, `expires_at`,
  `offer_timeout_seconds`, `eta_seconds`), but none are sent by the server; its fallback read
  fails authorization for pending rides (`apps/driver/App.tsx:656-678`,
  `internal/handler/ride.go:423-454`, `internal/authz/policy.go:143-156`).
- `model.Ride` stores `TotalFare` (major units quote at request time), `FareCurrency`,
  `PickupAddress`, `DropoffAddress`, `PickupLat/Lng`, `DropoffLat/Lng`, and stops;
  driver earnings credit uses `round(total_fare * (1 - payoutCommissionRate) * 100)` on completion
  (`internal/service/ride.go:825`, `internal/config/config.go:288`).
- `DispatchService` already has `navSvc` (`internal/service/dispatch.go:102-107,156-164`) and
  candidate drivers carry `Lat`/`Lng` (`model.NearbyDriverResult`, `internal/model/geo.go:27-40`).
- Places are seeded with named POIs/addresses (`internal/model/places.go`,
  `internal/repository/places_repo.go`); there is no neighborhood column on `rides`.

## Locked product decisions

1. **WS snapshot only.** Enrich `ride.offer`; do **not** add an offer-scoped REST endpoint and do
   **not** widen `CanReadRide` for pending offered drivers. After accept, the assigned driver keeps
   using the existing `GET /driver/rides/:id` / trip flow for full addresses and coordinates.
2. **Expiry: absolute + total.** Send `expires_at` (RFC3339 UTC timestamp equal to the actual
   server timer deadline) and `offer_timeout_seconds` (positive integer total seconds). The client
   derives the remaining countdown and progress bar; the server never sends a client-invented
   timer. Keep `offerTimeout` as the single TTL source (default 30 s).
3. **Privacy before accept: area + distance, not exact locations.** `ride.offer` must **not**
   contain `pickup_lat`, `pickup_lng`, `dropoff_lat`, `dropoff_lng`, `pickup_address`, or
   `dropoff_address`. Send coarse `pickup_area_label` / `dropoff_area_label` derived from the
   nearest named seeded place (no exact street address), plus distances/ETAs computed server-side.
   Exact addresses/coordinates appear only after accept through the existing ride read.
4. **Both ETAs are explicit.** Send `pickup_eta_seconds` (candidate driver's current position →
   pickup) and `trip_eta_seconds` (pickup → dropoff over the ride's ordered stops). Also send
   `pickup_distance_m` and `trip_distance_m`. Compute from the routing service at offer time:
   trip metrics once per ride per dispatch attempt, pickup metrics per candidate from the
   candidate's `NearbyDriverResult` position. Missing/unknown route values are omitted (not 300,
   not fabricated).
5. **Money is server-computed driver payout, integer minor units.** Send
   `payout_amount_minor` + `currency` + `minor_unit_exponent`, calculated as
   `round(ride.TotalFare * (1 - cfg.Payout.CommissionRate) * 100)` (same formula as the completion
   ledger credit). No client commission math. If currency or minor-unit exponent is unavailable,
   omit the payout fields; never guess a payout. No rider payment method/provider/tip data.
6. **Stop count is intermediate stops only.** `stops_count` counts non-destination stops
   (`kind != "destination"`); a direct ride sends `0`.
7. **No rider identity in the offer snapshot.** Rider name/rating/photo is a separate privacy
   decision and is not part of this plan.

## Payload contract (`{type:"ride.offer", data:{...}}`)

Additive fields (all absent/omitted when unavailable; legacy `eta_seconds` is not sent for new
offers and clients must ignore it if present):

```json
{
  "type": "ride.offer",
  "data": {
    "ride_id": "uuid",
    "expires_at": "2026-12-29T18:00:30Z",
    "offer_timeout_seconds": 30,
    "pickup_area_label": "Escazú",
    "dropoff_area_label": "San José centro",
    "pickup_distance_m": 820,
    "pickup_eta_seconds": 165,
    "trip_distance_m": 5400,
    "trip_eta_seconds": 780,
    "stops_count": 1,
    "payout_amount_minor": 1054,
    "currency": "USD",
    "minor_unit_exponent": 2
  }
}
```

- Values stay in `data` (the existing `{type, data}` envelope); `packages/core` already unwraps it.
- Do not include any address/coordinate keys in the pending offer payload.
- `pickup_eta_seconds` and `trip_eta_seconds` are non-negative integers; unknown route results are
  omitted, never sent as `300`/`0` placeholders.
- Area labels come from a small `AreaLabeler` seam (nearest named seeded place within **1.5 km**,
  locked 2026-12-29); if no named place is found, omit that label (distance may still be sent).
  No reverse-geocoded street address fallback. The app labels the payout amount
  `Estimated earnings` (locked 2026-12-29; see driver stage plan).

## Implementation plan

1. **Snapshot builder**
   - Add an `OfferSnapshot` value type + builder in `internal/service` (e.g.
     `internal/service/offer_snapshot.go`) that takes the fresh ride, candidate location, stops,
     routing service, optional area labeler, and payout config/rate.
   - Compute `expires_at` from the same start/timeout used by the timer in
     `offerRideToDriver`; set `offer_timeout_seconds` from that timeout.
   - Compute trip route once per dispatch/ride attempt (pickup → ordered intermediate stops →
     dropoff via `navSvc.GetItineraryRoute`/`GetRoute`); compute pickup route per candidate
     (`navSvc.GetRoute(driver.Lat, driver.Lng, pickupLat, pickupLng)`).
   - Route errors/data gaps omit the corresponding numeric fields (log best-effort) and never
     fail the offer send. Keep the existing offer token/generation guards untouched.
   - Compute payout from the ride quote/currency/minor exponent + `Payout.CommissionRate`, using
     the same rounding rule as `RideService` completion credit; omit on missing inputs.
   - Load stops through the existing ride repository method (or include them in the fresh read)
     and count only non-destination stops.
   - Area labels: add an `AreaLabeler` interface/setter (nil-safe; default no labels) wired from
     `router.go` using the existing places repository; never query for exact addresses.
2. **Dispatch wiring**
   - Send the snapshot map in `websocket.OutgoingMessage{Type:"ride.offer", Data: snapshot}` at
     `internal/service/dispatch.go:498-501`; preserve existing `ride.offer_closed` and timer
     behavior.
   - Wire `SetPayoutCommissionRate(cfg.Payout.CommissionRate)` and the area labeler in
     `internal/router/router.go`; update test constructors/fakes so db-less tests still build.
3. **Client contract types/docs**
   - Update `packages/api-client/src/ws.ts` `RideOfferMessage` typings with the additive optional
     fields (WS is hand-transcribed; no OpenAPI operation change).
   - Update `RIDER_API_GUIDE.md` WS `ride.offer` table/notes with the payload fields, privacy
     boundary (no addresses/coords before accept), omission semantics, and expiry/payout rules.
   - Update `design/specs/flows.md` online-offer data note if it names the old ID-only frame.
4. **Tests**
   - Unit tests for snapshot builder: field values, expiry matches timer, payout rounding and
     commission edge cases, stops count, route failure omission, area label absent fallback.
   - Dispatch tests (including race/withdrawal paths) assert the sent `ride.offer` payload shape
     and that no address/coordinate keys are present.
   - Handler/authz tests prove the pending offered driver still cannot read the ride via REST
     before accept (privacy boundary unchanged) and can read after accept.
   - Update any e2e/mock fixture that assumed generic `eta_seconds`; the new snapshot fields are
     the contract.

## Out of scope

- Driver app rendering, selectors, stories, baselines, E2E/Maestro updates — handled by
  `driver_app_plans/01_[offer]_ride_offer_snapshot.md`.
- Offer redelivery/reconnect protocol changes, new REST offer endpoints, rider identity/rating,
  vehicle tier in the offer, route preview geometry before accept, or dispatch algorithm changes.

## Verification

- `go test -count=1 ./internal/service/... ./internal/handler/... ./internal/authz/... ./tests/...`
- `go vet ./...`, `golangci-lint run ./...` (0 issues)
- `gofmt -w` touched Go files; `git diff --check`
- Adversarial review before recording landed in `api_plans/STATUS.md` (`[offer]`).
