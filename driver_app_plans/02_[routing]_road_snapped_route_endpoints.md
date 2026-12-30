---
tag: routing
depends_on:
  - "api_plans/[routing]_road_edge_snapped_routes.md"
  - "../rider_app_plans/01_[routing]_road_snapped_route_endpoints.md"
  - "landed driver stop-route capability (driver_app_plans/STATUS.md [routing]; owner-locked 01 remainder only Android gates)"
status: open
---

# Driver: consume authoritative road-snapped route and ride endpoints

> **Driver `routing` stage 02** — depends on the open API road-edge contract and
> the shared rider stage 01 `@poc/mapkit` helpers. Owner decisions locked
> 2026-12-29.

## Goal

Make every driver map/navigation surface use the server's road-snapped
pickup/dropoff/stops and route endpoints (including the snapped driver origin
route start), while preserving raw addresses/labels, stop progress rows, pass
stop behavior, and the honest raw-pin estimate fallback when coverage is absent.

## Locked decisions

- No driver-local snapping or off-road connector geometry; API route polylines
  and ride/stop snapped fields are authoritative (nearest road-edge projection).
- Driver pickup/dropoff/stop map markers use snapped coordinates when present,
  raw fallback when null/uncovered; stop rows/labels/addresses remain raw
  display data. Driver live vehicle/person marker stays the actual current GPX/
  GPS fix (it is not a ride endpoint); route polyline starts at the API-snapped
  origin road projection.
- Existing offer privacy stays intact: no pre-accept stop coordinates, snapped
  or raw, beyond `stops_count`.

## Scope

1. **Model/state/parser:** parse additive `pickup_snapped_lat/lng`,
   `dropoff_snapped_lat/lng` on `RideSnapshot` and `snapped_lat/lng` on typed
   `RideStopSnapshot` from accept/detail/current/restore/WS payloads; reject
   malformed pairs; preserve raw `stops`/addresses/kind/status/sequence/
   passed_at and stop-progress monotonic merge; authoritative refresh/destination
   paths replace snapped fields.
2. **Routes/ETA:** driver route targets include pickup/dropoff/pending stops and
   driver current origin as raw request inputs; the API returns snapped route
   geometry/endpoints and duration — consume it as-is with one waypoint route
   request per stage/refresh, existing route-duration ETA honesty, estimate/
   error/retry semantics, and no stop preview before `in_progress`. No client
   waypoint snap math; route line starts at the snapped origin road point.
3. **Maps/framing/trip UI:**
   - driver pickup/destination/stop markers use snapped coordinates when
     available (fallback raw), one destination marker, pending intermediate
     stops only in `in_progress`, passed stops removed, stable marker testIDs;
   - shared framing/locator uses snapped marker/route points and still includes
     stops outside endpoint bounds; preserve vehicle car glyph sizing/rotation
     and current-location marker;
   - stop rows keep raw labels/addresses/order/next-stop/pass-stop behavior;
     no new stop pre-accept display.
4. **Stories/contracts/e2e:**
   - update driver fixtures/compositions for snapped vs raw fallback states;
     scoped visual baselines if changed; `design/specs/e2e-contract.md`/`flows.md`
     note snapped marker/route behavior and raw estimate fallback;
   - driver-core Playwright fixtures/assertions: ready route polyline starts/ends
     at snapped endpoints, snap markers rendered at snapped coords while labels
     stay raw, stop pass/removal and destination-change geometry, driver-origin
     snapped route start, uncovered estimate raw behavior, offer privacy
     unchanged; Maestro YAML updates as needed (Android gate on Windows host).
5. **Tests/gates:** driver parser/state/route-target/route-loader/stop tests,
   MapView web/native framing/marker tests, unit suite, lint, design parity,
   build apps, targeted Playwright driver-core, `npm run api:check`; no Android
   pass claimed without native emulator run.

## Out of scope

- API snapping/route/persistence contract (API plan), shared helper
  implementation (rider stage 01), geofence/arrival policy changes, offer
  payload/privacy changes beyond consuming existing snapshot fields, or rider
  screen changes.
