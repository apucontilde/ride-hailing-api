---
tag: routing
depends_on: ["03_[routing]_rider_pending_stop_markers.md", "shared route response validation + framing helpers (rider_app_plans/STATUS.md)"]
status: open
---

# Rider: active-trip route state, restore and camera framing

> **Stage 04 of the rider `routing` chain** — depends on rider pending-stop
> selectors and shared framing helpers.

## Scope

- **Route origin/ETA rules (locked):** on-trip route origin remains pickup →
  pending intermediate stops → destination (server waypoint route), matching
  existing rider destination-change behavior. Route durations populate
  `totalDurationS`/route summary only; **active-trip driver ETA remains
  `rideEta` from ride API/WS only** — never expose quote/route duration as
  driver ETA (`rider_app_plans/STATUS.md` invariant).
- **Restore route:** on `restoreCurrentRide` / reconnect / cold start with an
  active ride (`matching`, `trip`) and endpoints, fetch one server waypoint route
  for pickup → pending stops → destination; guard with a request generation/ride
  id token so stale responses cannot overwrite newer ride/WS state; on failure
  clear line/totals and set `tripRouteError` so `TripScreen` shows existing retry;
  on matching stage route fetch is optional preview only if stage has endpoints.
- **Destination-change state:** update `routeState`, `totalDistanceM`,
  `totalDurationS`, `etaSeconds` together on changed/conflict/retry; source stops
  from authoritative response `outcome.stops` (typed by `kind`/`status`), fallback
  to typed current ride stops only when response omits stops; conflict refresh
  failure keeps explicit retry/error; route errors map to `tripRouteError`/retry.
- **Retry guard:** replace `lifecycleEpochRef.current` guard in `handleRetryRoute`
  with a guard keyed on ride id + request id + terminal tombstone so concurrent
  `driver.location` dispatches do not discard an in-flight route retry; test
  stale-ride/terminal rejection.
- **Camera framing:** use shared `itineraryFramingPoints` helper; auto-fit when
  stage/endpoints/pending stops/destination changes (not on driver-location or
  route coordinate-only updates); manual locator focus preserved until user
  gesture/itinerary change; wire both `MapView.web.tsx` and `MapView.native.tsx`;
  update framing tests/visual baselines as needed.

## Verification

- `npm run test:unit`, `npm run lint`, `npm run design:parity`,
  `npm run visual:baselines`, `npm run verify`; Android Maestro on native Windows
  host for changed trip flow; add tests for restore success/error/retry, stale
  guard, destination totals/retry under concurrent dispatch, framing with stops.
