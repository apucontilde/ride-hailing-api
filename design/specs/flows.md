# Thin-loop flow spec — Expo POC (wireframe stage)

> Stage 1 of the design-before-code gate. This file locks **flows and honest states only**.
> The visual identity is already locked as C · Neutral Utility in
> `design/specs/design-language.md`; no alternative directions are introduced here.
> Endpoint/event names were checked against `internal/router/router.go`,
> `RIDER_API_GUIDE.md` and `internal/websocket/messages.go` (2026-11-28).

## How to open the wireframes

- `design/wireframes/*.excalidraw` are plain JSON (`type: "excalidraw"`, `version: 2`) and diff like
  any text file. Each file has a non-empty `elements` array of rectangles, text and lines only.
- Excalidraw web: open <https://excalidraw.com> → **File → Open…** (or drag the file onto the canvas).
  Excalidraw desktop: **File → Open…**. No fonts, images or plugins are required.
- `appState.viewBackgroundColor` is light for rider scenes and dark for driver scenes; the
  honesty-state sheet is light. Low-fi labels carry the meaning — styling is not specified here.

## Rider vs driver UX differences

| Aspect | Rider | Driver |
| --- | --- | --- |
| Mode | Quiet light: `#FAFAF8` bg, `#FFFFFF` surface, `#1C1C1A` ink | Quiet dark: `#171816` bg, `#22231F` surface, `#F4F4EF` ink |
| Posture | Calm, occasional request; read and confirm | Glanceable, high-contrast, long session |
| Base type / targets | 16 px base, 48 px touch minimum | 18 px base, 56 px touch minimum, larger CTAs |
| Map | Route is the hero (~58% map / ≤42% sheet) | Map plus always-reachable offer/trip card; attribution always visible |
| Offer / confirm | One confirm at the quote, then observe | Offer sheet with countdown and estimate; explicit Accept / Pass / dismiss-on-expiry |
| Arrival | Watches driver marker and ETA; arrival-specific copy gated by global flag | Server geofence owns `driver_arrived` when the global flag is enabled; otherwise explicit manual arrival action |
| Money | Live quote → final charge only | Trip estimate → final fare breakdown → earnings ledger |
| After trip | Rate driver from the receipt | Rate rider after completion |

Both roles share primitives, green accent, tabular numerics, one 10 px micro-label per screen and
the same OpenFreeMap Positron vector style with visible attribution. Marker/route colors come from tokens, not
per-screen literals.

## Honest-state contract (all wireframes and implementation)

- `ready` → **solid** server polyline (green token), endpoint pinned to pickup/dropoff. Reveal over
  240 ms on arrival/refresh; never animate on every location fix.
- `is_estimate: true` → draw the **API-returned geometry** as a **dashed** line behind an explicit
  "Estimated · not fully road-routed" caption. Never synthesize a client straight line as a
  substitute. See `states-route-honesty.excalidraw` (panel 1).
- Any error / failed leg / 5xx → **no polyline at all**, API `error.message` rendered verbatim, and
  a **Retry** action. A backend outage is never classified as 4xx; 4xx is fixable and not retried.
  See panel 2. Do not reintroduce a client straight-line fallback on error.
- `eta_seconds == 300` → "ETA unavailable"; never render `300` as seconds, a countdown or a number.
  See panel 3 (the same chip appears on matching, active trip and the driver offer/enroute screens).
- Money: use the API `currency` and cents (earnings) / major units (ride JSON); no hardcoded `$`,
  no whole-dollar rounding, no quoted-vs-charged comparison — the final charge replaces the quote.
- `vehicle_type` is a price tier only (dispatch ignores it). Stops are the ordered array from
  `ride.stops`; the destination is the top-level dropoff, not a client-invented stop.
- Driver routes use one `POST /api/v1/navigation/route` waypoint request per refresh: enroute/arrived
  route driver → pickup with no intermediate stop preview; `in_progress` routes driver → pending
  intermediate stops in sequence order → destination. The response `total_duration_s` is the
  stop-aware route ETA (unknown/missing still renders `driver-eta-unavailable`); there is no partial
  line and no client GPS progress. If post-accept stops fail to load, `in_progress` fails honestly
  (no direct pickup → dropoff route, `driver-trip-stops-error` with retry).
- Driver arrival is server-owned via the location hot path when the global `features.arrival_geofence.enabled` capability is on; there is no notify-arrival endpoint. When the capability is off, the driver app exposes an explicit manual `driver_arrived` status action and hides automatic-arrival/near-pickup copy.
- Foreground POC uses WS as authoritative. Push is best-effort and out of the foreground flow.

## Persistent sidebar menu

Both apps mount the shared `TopBar` layout row on every authenticated stage (home, search,
active rides, offers, and receipts — never on login). The bar carries the app identity: eyebrow
`RIDE HAILING` with the role title `Rider` or `Driver` centered in the bar, so the two apps stay
distinguishable. The always-visible `*-menu-open` trigger sits at the far left of the leading
slot, with the screen-level Back control next to it (`rider-place-back` on search); the drawer
opens over the current screen with an explicit Close action and an appearance/sign-out footer. Items that are not
implemented yet render as disabled `Planned` rows; each has an open plan in the owning app's
plan domain. Rider sidebar items are Request a ride/Current ride, Ride history, Profile,
Payment methods (`rider-menu-item-payments`), Safety & SOS, and Feedback; Payment methods opens the
dedicated `rider-payments` screen where saved methods are listed/added/removed and the rider can set
the explicit server-confirmed default (never inferred client-side). Driver sidebar items are Online &
offers/Current trip, Earnings, Vehicle (`driver-menu-item-vehicle`), Trip history, Profile, and
Feedback.

## Rider loop

1. **Login** — `rider-01-login`. `POST /api/v1/auth/login`, then `GET /api/v1/rider/me`; open `GET /ws`.
   The live map centers on the default city immediately and shows the accent-green person marker
   (`rider-login-marker`, `aria-label="You"`) in light and dark without waiting for location
   permission; a real location fix recenters the map on the marker. The live map also carries a
   decorative, non-interactive top-center value-chip overlay (rider copy, one chip at a time, 4 s
   loop, static first chip under reduced motion); credentials stay in the form and every existing
   login selector/behavior is unchanged.
2. **Home + live quote** — `rider-02-home-quote`. `GET /api/v1/navigation/route`,
   `POST /api/v1/estimates/price`, `PUT /api/v1/geo/rider/location`. Tier rows show API totals.
   Home's map shows the rider's own current-location person marker (`rider-home-marker`,
   `aria-label="You"`) alongside — never replacing — the pickup ring, dropoff dot, stops, driver
   vehicle marker and locator control; camera/framing keeps working with the rider prop. Matching
   and active-trip maps stay unchanged (no person marker; pickup/dropoff/vehicle/locator semantics
   preserved). Home's `rider-request` (Confirm ride) opens the final confirmation sheet (`rider-request-confirm`)
   without writing anything; it restates the server-quoted total/breakdown, pickup/ordered
   stops/dropoff (or No stops) + known route summary, selected price-tier caveat and selected
   payment method (or No payment method). The request payment picker preselects the
   server-confirmed default for an auto selection and marks that option `Default`, while an explicit
   `No payment method` or other saved-method choice stays preserved; `Back`/dismiss closes with zero
   writes.
3. **Place search** — `rider-03-place-search`. `GET /api/v1/places/autocomplete?q=…`; selecting a
   result returns coordinates to the home screen. No geocode/details UI in the POC.
4. **Matching** — `rider-04-matching`. `POST /api/v1/rides` (with `Idempotency-Key`) is triggered
   only by the confirmation sheet's explicit `rider-request-confirm-submit` (single-flight, no
   auto-retry; stale/dismissed snapshots never submit); rider location
   ping; WS `ride.updated` `{pending}` → `{accepted}`; `eta_seconds=300` shows "ETA unavailable".
5. **Active trip** — `rider-05-active-trip`. `GET /api/v1/rides/current`, WS `driver.location`,
   WS `ride.updated` (`driver_arrived`, `in_progress`); destination change = confirm →
   `PUT /api/v1/rides/:id/destination` → re-request `GET /api/v1/navigation/route`.
6. **Completion + receipt** — `rider-06-completion-receipt`. WS `ride.updated` `{completed}` carries
   final fare and actuals; `GET /api/v1/rides/:id/receipt`; `POST /api/v1/rides/:id/rate`.
   Done (`rider-receipt-done`) keeps the completed receipt intact until exited, then returns Home
   with a cleared request draft: fresh auto-location pickup, empty dropoff/stops, and no completed
   ride quote/tier/payment/error/cancellation-result state (normal missing-dropoff CTA rules apply).
   Cancellation Continue still keeps previous endpoints/stops with tier cleared, and active-ride
   restore still fills active endpoints.

## Driver loop

1. **Login** — `driver-01-login`. `POST /api/v1/auth/login`, `GET /api/v1/driver/me`, `GET /ws`.
   The live map carries a decorative, non-interactive top-center value-chip overlay (driver copy,
   one chip at a time, 4 s loop, static first chip under reduced motion); credentials stay in the
   form and every existing login selector/behavior is unchanged.
2. **Online + offer sheet** — `driver-02-online-offer`. `PUT /api/v1/driver/me/status`, location
   published with `PUT /api/v1/geo/driver/location`; the WS `ride.offer` snapshot drives the card
   (server `expires_at` + `offer_timeout_seconds` countdown/progress, coarse pickup/dropoff area
   labels, pickup/trip distances + ETAs, intermediate stop count, and server-computed estimated
   earnings in integer minor units) with no pre-accept exact address/coordinate/route preview and no
   REST fallback for pending offers; absent fields hide their rows. `ride.accept` / `ride.decline`
   (HTTP alternative `POST /api/v1/driver/rides/:id/accept`).
   `GET /api/v1/driver/rides/current` restores state on reconnect; exact addresses/route come from
   the accepted ride read after accept.
3. **Enroute** — `driver-03-trip-enroute`. WS `ride.updated {accepted}`; continued location fixes;
   `near_pickup` on `driver.location` is advisory only and does not change status.
4. **Driver arrived** — `driver-04-trip-arrived`. With the global arrival-geofence flag on,
   the server geofence emits WS `ride.updated {driver_arrived}` and no button owns that
   transition. With the flag off, `driver-trip-mark-arrived` calls
   `PUT /api/v1/driver/rides/:id/status {driver_arrived}` explicitly.
5. **In progress → complete** — `driver-05-trip-progress-complete`.
   `PUT /api/v1/driver/rides/:id/status {in_progress}` then `{completed}`; WS `ride.updated`;
   `GET /api/v1/rides/:id/receipt` shows the final fare breakdown. While `in_progress` the trip card
   lists every pending intermediate stop in sequence order (`Stop N` + address when present; first
   pending row marked `Next stop`) under `driver-trip-stops`, and the map shows one marker per pending
   stop; the destination sentinel is never a stop row/marker. The explicit `Pass next stop` control
   (`driver-trip-pass-stop`) calls `POST /api/v1/driver/rides/:id/stops/:sequence/pass` with an
   `Idempotency-Key`, disabled while busy, shows inline retryable
   error, and reconciles from the response and `ride.stop_progress` WS frames (passed stops leave
   the list, markers and route; client GPS never advances a stop). The control is hidden when the
   next stop is the last remaining stop (no pass action remains once only one pending
   intermediate stop is left). No stop rows/markers or stop preview route appear before
   `in_progress`.
6. **Earnings + rate rider** — `driver-06-earnings-rate-rider`.
   `GET /api/v1/driver/me/earnings` (integer cents → major units), `POST /api/v1/driver/rides/:id/rate`.
7. **Vehicle details** — `driver-vehicle`. Openable from the sidebar `Vehicle` entry
   (`driver-menu-item-vehicle`) on any authenticated stage. `GET /api/v1/driver/me/vehicle`
   returns the active vehicle or `{"vehicle": null}`; `null` renders the empty setup state
   (`driver-vehicle-empty`) with a blank form and no fabricated defaults. The form edits make,
   model, color, year, plate number and one of the seven `vehicle_type` values; `PUT
   /api/v1/driver/me/vehicle` sends trimmed values plus `expected_version` only when a loaded
   vehicle has a version. A stale `409` keeps the draft visible, renders the server message
   `vehicle details were modified; refresh and retry` verbatim, and exposes an explicit Refresh
   action that re-reads the vehicle/version (no auto-loop or silent overwrite). Saving vehicle
   details never changes online, ride, or earnings state.

## Screen → API / event map

| Wireframe file | Screen | API | WS / state source |
| --- | --- | --- | --- |
| `rider-01-login.excalidraw` | Rider login | `POST /auth/login`, `GET /rider/me` | `GET /ws` after token |
| `rider-02-home-quote.excalidraw` | Home map + live quote | `GET /navigation/route`, `POST /estimates/price`, `PUT /geo/rider/location` | none (REST-driven); `is_estimate` from route/price |
| `rider-03-place-search.excalidraw` | Place search | `GET /places/autocomplete` | none |
| `rider-04-matching.excalidraw` | Matching | `POST /rides`, `PUT /geo/rider/location` | `ride.updated {pending,accepted}` |
| `rider-05-active-trip.excalidraw` | Active trip, stops, driver marker | `GET /rides/current`, `PUT /rides/:id/destination`, `GET /navigation/route` | `driver.location`, `ride.updated {driver_arrived,in_progress}` |
| `rider-06-completion-receipt.excalidraw` | Completion + receipt | `GET /rides/:id/receipt`, `POST /rides/:id/rate` | `ride.updated {completed}` (fare + actuals) |
| `driver-01-login.excalidraw` | Driver login | `POST /auth/login`, `GET /driver/me` | `GET /ws` after token |
| `driver-02-online-offer.excalidraw` | Online home + offer sheet | `PUT /driver/me/status`, `PUT /geo/driver/location`, `GET /driver/rides/current`, `POST /driver/rides/:id/accept` | `ride.offer` (privacy-safe snapshot: expiry, areas, distances, ETAs, stops, payout), send `ride.accept`/`ride.decline` |
| `driver-03-trip-enroute.excalidraw` | Enroute to pickup | `PUT /geo/driver/location` | `ride.updated {accepted}`, `driver.location.near_pickup` |
| `driver-04-trip-arrived.excalidraw` | Flag-aware `driver_arrived` | `PUT /driver/rides/:id/status {driver_arrived}` only when the global geofence flag is off | `ride.updated {driver_arrived}` (server geofence when enabled) |
| `driver-05-trip-progress-complete.excalidraw` | In progress → complete + fare breakdown | `PUT /driver/rides/:id/status {in_progress,completed}`, `POST /navigation/route` (ordered waypoints), `POST /driver/rides/:id/stops/:sequence/pass`, `GET /rides/:id/receipt`, `GET /driver/me/earnings` | `ride.updated {in_progress,completed}`, `ride.stop_progress` |
| `driver-06-earnings-rate-rider.excalidraw` | Earnings + rate rider | `GET /driver/me/earnings`, `POST /driver/rides/:id/rate` | none |
| — | Vehicle details | `GET /driver/me/vehicle`, `PUT /driver/me/vehicle` | none |
| `states-route-honesty.excalidraw` | Estimated / error / ETA-unknown states | `GET /navigation/route`, `POST /estimates/price` | `ride.updated`; offer unknown ETA fields are omitted from `ride.offer` |

All paths above are under `/api/v1`; `/ws` is the non-API socket path.

## Assumptions

- The POC skip list is authoritative for this screen pass (no promos UI, place geocode/details UI,
  isochrone, heatmap, social/verify UI, driver queue or rider-info UI). Payment methods, favorites,
  tips and preferences have explicit open app plans under `rider_app_plans/`; backend payment/tip/
  preferences/favorites endpoints are landed and tracked in `api_plans/STATUS.md`.
- Illustration amounts and ETA/countdown values are placeholders; the implementation renders the
  API's `currency`, tier totals and cents conversion. Driver dark variants of the honesty-state
  panels use the dark ramp from `design-language.md` and are not redrawn as new directions.
- Any server contract change needs a separate `api_plans` plan; OpenAPI/client-generation fixes do
  not change these flows.
