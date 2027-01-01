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

- `ready` → **solid** server polyline (green token) whose start/end — and ordered pickup/stops/
  dropoff waypoints — are the API's server-snapped road-edge projections (including the snapped
  driver-origin projection for driver routes); raw request pins are inputs only. Ready route
  responses also carry additive ordered `snapped_waypoints` (pickup, stops..., dropoff raw+snapped)
  consumed for Home/quote display markers; route/price/create/destination request bodies stay raw
  and no client road-snap/edge math is performed (`snapPickupToRoad` is retired). Markers render at
  valid server snapped coordinates else raw, while raw labels/addresses stay unchanged. Reveal over
  240 ms on arrival/refresh; never animate on every location fix.
- `is_estimate: true` → draw the **API-returned geometry** as a **dashed** line behind an explicit
  "Estimated · not fully road-routed" caption. Never synthesize a client straight line as a
  substitute; raw-pin estimate geometry stays the straight line through the raw waypoints and
  forces raw markers for the whole itinerary. See `states-route-honesty.excalidraw` (panel 1).
- Any error / failed leg / 5xx → **no polyline at all**, API `error.message` rendered verbatim, and
  a **Retry** action. A backend outage is never classified as 4xx; 4xx is fixable and not retried.
  See panel 2. Do not reintroduce a client straight-line fallback on error.
- `eta_seconds == 300` → "ETA unavailable"; never render `300` as seconds, a countdown or a number.
  See panel 3 (the same chip appears on matching, active trip and the driver offer/enroute screens).
- Money: use the API `currency` and cents (earnings) / major units (ride JSON); no hardcoded `$`,
  no whole-dollar rounding, no quoted-vs-charged comparison — the final charge replaces the quote.
- `vehicle_type` is a price tier only (dispatch ignores it). Stops are the ordered array from
  `ride.stops`; the destination is the top-level dropoff, not a client-invented stop.
- Rider routes use one raw-input waypoint request (`POST /api/v1/navigation/route`; price, create
  and destination-change bodies likewise send raw pickup/stops/dropoff, never snapped coords). A
  ready route draws the server-snapped API polyline and carries additive ordered
  `snapped_waypoints` (pickup, stops..., dropoff raw+snapped) that supplies Home/quote display
  markers; Home/Matching/Trip/Safety maps render valid snapped coords else raw (ride
  `pickup_snapped_lat/lng`, `dropoff_snapped_lat/lng`, stop `snapped_lat/lng`, route
  `snapped_waypoints`) while labels/addresses stay raw, and a raw-pin `is_estimate` straight line
  draws dashed with raw markers for the whole itinerary. Route failures draw no polyline; the client
  never synthesizes a straight line or computes road snaps (`snapPickupToRoad` retired). WS
  `ride.updated` additive raw+snapped `PlaceInfo` pickup/dropoff fields merge under
  ride/version/generation/terminal guards (destination change clears a stale dropoff snap and
  mirrors the destination sentinel); `ride.stop_progress` carries no coordinates and preserves
  existing stop snaps. The Safety ride-context map uses snapped display pickup/dropoff while the
  SOS payload always sends the raw ride pickup. Driver/person/current-location markers are never
  snapped; framing/locator key on resolved display points (first snapped hydration fits once,
  route interior updates never refit) and exclude raw off-road coords when snapped exists.
- Driver routes use one `POST /api/v1/navigation/route` waypoint request per refresh: enroute/arrived
  route driver → pickup with no intermediate stop preview; `in_progress` routes driver → pending
  intermediate stops in sequence order → destination. Request bodies stay raw (the latest raw driver
  fix as route origin plus raw pickup/stops/dropoff; no client snapping); ready response geometry
  starts at the API-snapped origin projection and ends at snapped waypoints, and markers use valid
  persisted snapped pickup/dropoff/stop fields else raw while labels/addresses remain raw. A raw-pin
  estimate keeps the raw straight-line geometry/banner and raw markers for the whole itinerary.
  Routes refresh on stage change, raw waypoint changes, stop pass/removal, destination changes,
  meaningful driver movement or explicit retry, and only snapped-field hydration issues no new
  request. The response `total_duration_s` is the stop-aware route ETA (unknown/missing still renders
  `driver-eta-unavailable`); there is no partial line and no client GPS progress. If post-accept
  stops fail to load, `in_progress` fails honestly (no direct pickup → dropoff route,
  `driver-trip-stops-error` with retry).
- Destination changes from the rider arrive on WS `ride.updated` with raw+snapped `PlaceInfo`
  pickup/dropoff fields: the driver replaces the raw dropoff and its additive snapped pair under
  ride/version/generation/exited-ride guards, preserves intermediate stops and refreshes
  route/framing without needing a ride-detail re-read for the snap fields; the destination sentinel
  is never a stop row/marker.
- Arrival is server-owned via the location hot path when the global `features.arrival_geofence.enabled` capability is on; the arrival/near-pickup geofence evaluates against the ride's snapped pickup when valid, falling back to raw pickup only when absent/malformed, and E2E/Maestro approach movement targets the snapped pickup. There is no notify-arrival endpoint. When the capability is off, the driver app exposes an explicit manual `driver_arrived` status action and hides automatic-arrival/near-pickup copy; rider arrival copy follows the same capability.
- Foreground POC uses WS as authoritative. Push is best-effort and out of the foreground flow.

## Persistent sidebar menu

Both apps mount the shared `TopBar` layout row on every authenticated stage (home, search,
active rides, offers, and receipts — never on login). The bar carries the app identity: eyebrow
`RIDE HAILING` with the role title `Rider` or `Driver` centered in the bar, so the two apps stay
distinguishable. The always-visible `*-menu-open` trigger sits at the far left of the leading
slot, with the screen-level Back control next to it (`rider-place-back` on search and while the
Home itinerary editor is open); the drawer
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
2. **Home + live quote** — `rider-02-home-quote`. `POST /api/v1/navigation/route` (raw
   pickup/ordered stops/Destination waypoint body; ready response carries snapped polyline
   endpoints + additive ordered `snapped_waypoints`), `POST /api/v1/estimates/price` (raw inputs),
   `PUT /api/v1/geo/rider/location`. Tier rows show API totals. Home/quote markers use valid
   snapped `snapped_waypoints` coords else raw while composer labels/addresses and request bodies
   stay raw; a raw-pin `is_estimate` response draws the API straight-line geometry dashed and
   forces raw markers for the whole itinerary, and route errors draw no line (no client snap math;
   `snapPickupToRoad` retired).
   Rider-facing copy says **Pickup** / **Destination** (never `Dropoff`/`Drop-off`; wire fields and
   stable testIDs are unchanged). Home's map shows the rider's own current-location person marker
   (`rider-home-marker`, `aria-label="You"`) alongside — never replacing — the pickup ring,
   destination dot, stops, driver vehicle marker and locator control; camera/framing keeps working
   with the rider prop. Matching and active-trip maps stay unchanged (no person marker;
   pickup/destination/vehicle/locator semantics preserved). `rider-stop-add` and `rider-stops` are
   hidden until a final Destination is selected; clearing Destination hides them but preserves
   intermediate stops in the draft and selecting a new Destination restores them and Add stop. Add
   stop opens the itinerary editor (`rider-itinerary-editor`, same stacking level as confirmation and
   mutually exclusive with it) instead of navigating straight to search: it shows Pickup context
   (`Choose pickup` placeholder when null), ordered intermediate stops with accessible `Move up` /
   `Move down` / `Remove` controls (reordered in place, stable row keys, polite position
   announcement), the current Destination last with Change destination, Add stop (disabled at the
   8-stop cap), inline quote loading/error/retry, and Close. Add/remove/reorder/change-destination
   apply to the Home draft immediately, clear the selected tier and let the live quote recompute;
   Close/back/backdrop/Escape mutate nothing, so applied edits remain. Pickup-null editing is allowed
   when a Destination exists; quotes stay unavailable until pickup resolves. Top-bar Back from the
   editor's place search returns to the re-opened editor with draft unchanged; opening the menu
   closes the editor first. Nearby drivers renders one compact notice line:
   `Nearby drivers available` (count > 0) or `No nearby drivers` (0), `Loading nearby drivers…` on
   every refresh, or the verbatim public error text, followed by an icon-only circular-arrow refresh
   button (`Refresh nearby drivers`, busy while loading, clicks supersede in-flight requests) and a
   small zero-padded tabular timer (`10s`…`00s`, hidden from assistive tech). The 10s deadline timer
   auto-refetches at `00s` and resets to `10s`, a manual refresh retries immediately and resets to
   `10s`, stale responses are ignored, and timing/fetch runs continuously while authenticated with a
   pickup (including background/menu-hidden/search/active ride); only a null pickup, sign-out,
   unmount or request-draft reset clears it. Home's `rider-request` (Confirm ride) is disabled while
   the itinerary editor is open and otherwise opens the final confirmation sheet (`rider-request-confirm`)
   without writing anything; it restates the server-quoted total/breakdown, pickup/ordered
   stops/Destination (or No stops) + known route summary, selected price-tier caveat and selected
   payment — `Cash` + supporting copy `Pay the driver directly. The app only records that payment
   was received.` or saved method label/detail, never a placeholder no-method option. The request payment
   control is collapsed and shows only the resolved selection (+ `Default` marker); pressing opens
   the dropdown menu (`rider-request-payment-menu`) listing Cash first then server-ordered saved
   methods with server `Default` only on the saved default (Cash is the derived default only when
   no saved default card exists). Saved-method loading shows `Loading payment methods…` and error
   shows `Payment method unavailable` + inline retry in the disabled control, keeping `rider-request`
   and confirmation blocked and never resolving Cash transiently; once methods settle an auto
   selection resolves saved default card else Cash and sends the explicit resolved selection
   (`{payment_method_type:'cash'}` with no `payment_method_id`, or `{payment_method_id}` only).
   Explicit Cash stays preserved even with a saved default; an explicit deleted saved method falls
   back to auto; selection resets with the request draft; `Back`/dismiss closes with zero writes.
3. **Place search** — `rider-03-place-search`. `GET /api/v1/places/autocomplete?q=…`; selecting a
   result returns coordinates to the home screen. No geocode/details UI in the POC.
4. **Matching** — `rider-04-matching`. `POST /api/v1/rides` (with `Idempotency-Key`) is triggered
   only by the confirmation sheet's explicit `rider-request-confirm-submit` (single-flight, no
   auto-retry; stale/dismissed snapshots never submit; body carries exactly one explicit payment
   field — Cash `{payment_method_type:'cash'}` with no `payment_method_id`, or saved
   `{payment_method_id}` only); rider location ping; WS `ride.updated` `{pending}` → `{accepted}`;
   `eta_seconds=300` shows "ETA unavailable"; matching status renders only its primary
   `Finding a driver` line (no eyebrow micro-label) and the polite announcement matches the visible
   text; a `cancelled` frame with `cancelled_by: driver` converges Home and shows the inline
   polite `rider-driver-cancelled-notice` card with `Cancelled by driver` + the reason label
   fetched from `GET /api/v1/rides/:id` (generic `Driver cancelled the ride` on missing/failed
   reason; no driver note or fee), dismissed by `rider-driver-cancelled-continue` and recovered on
   reopen/reconnect until dismissed; matching map markers use snapped-or-raw ride
   endpoints while estimate routes force raw for the whole itinerary, with raw labels/addresses.
5. **Active trip** — `rider-05-active-trip`. `GET /api/v1/rides/current`, WS `driver.location`,
   WS `ride.updated` (`driver_arrived`, `in_progress`); destination change = confirm →
   `PUT /api/v1/rides/:id/destination` (raw destination payload) → re-request
   `POST /api/v1/navigation/route` (raw pending waypoints, snapped response endpoints +
   `snapped_waypoints`). Trip map markers resolve valid ride/stop snapped fields else raw with raw
   labels/addresses; an estimate route forces raw markers for the whole itinerary; WS
   `ride.updated` additive raw+snapped `PlaceInfo` pickup/dropoff fields merge under
   ride/version/generation/terminal guards (clearing a stale destination snap and mirroring the
   destination sentinel), while `ride.stop_progress` carries no coordinates and preserves existing
   stop snaps. The active ride status header has no eyebrow micro-label: `Driver on the way` keeps
   its known `ETA N min` supporting line, `Driver arrived` shows only `Driver arrived` (no
   `Waiting at pickup`), and `On the way` keeps the short `Destination · <address>` line. The active
   ride payment section reads authoritative ride method/status and renders one compact method/status
   row (`Cash · Payment pending`) with a long active Cash supporting sentence hidden while the ride
   is active (still shown on the completed receipt/confirmation surfaces); its open-ride
   picker keeps `rider-ride-payment-option-cash` visible/enabled regardless of saved-method
   loading/error (loading/error rows beside it; no retired none option) and change submits explicit Cash
   `{payment_method_type:'cash', expected_version?}` with no `payment_method_id` or
   `{payment_method_id, expected_version?}` only; a 409 keeps the chooser available with change
   retry. Cash pending shows `Payment pending` and Cash paid `Payment received`. The Safety map
   uses snapped display pickup/dropoff while the SOS payload always uses the raw ride pickup;
   server arrival/near-pickup geofence evaluates the ride's snapped pickup when valid else raw
   (E2E/Maestro approach movement targets the snapped pickup).
6. **Completion + receipt** — `rider-06-completion-receipt`. WS `ride.updated` `{completed}` carries
   final fare and actuals; `GET /api/v1/rides/:id/receipt`; `POST /api/v1/rides/:id/rate`.
   Receipt payment method/status come from `receipt.payment` (strict `payment_method_type` parsing;
   missing/invalid is `unknown`/`Payment method`, never Cash): Cash pending shows
   `Payment pending` (completed pending detail `Pay the driver directly. The driver confirms
   receipt in their app.`), and after the driver confirms receipt
   (`POST /api/v1/driver/rides/:id/payment/received`) the rider sees `Payment received` via
   explicit Refresh (`rider-receipt-payment-refresh` / `rider-ride-payment-refresh`) or on screen
   re-entry/foreground, which re-fetch ride detail + receipt (History revalidates its list/
   receipt on re-open/retry) under stale/generation guards and handle conditional 304 so a stale
   pending never regresses confirmed paid; both `rider-receipt-payment-status` and
   `rider-ride-payment-status` read `Payment received`, while ledger Captured/Net rows stay
   method-agnostic. Completed rides cannot switch payment method at all (no `Change payment
   method`/change action; API 409), and Cash has no card retry/`Attempt payment`/503 copy (card/
   wallet retry keeps existing behavior). Entering the completed Cash pending receipt auto-prompts
   once per ride per authenticated session with the `Did you already pay?` window
   (`rider-cash-payment-window`): context `Cash · Pay the driver directly.`, trip total from the
   already-loaded receipt with loading/error/retry (`Yes, I paid` disabled until the total
   resolves), `Yes, I paid` and `Not now`. `Yes, I paid` posts one idempotent
   `POST /api/v1/rides/:id/payment/cash-report` (`Idempotency-Key`, optional `expected_version`),
   applies authoritative `cash_payment_reported_at`/version, closes and blocks reopen, and shows
   `You reported paying the driver — waiting for driver confirmation.` while the ride stays
   `Payment pending` until the driver confirms receipt; failures render the verbatim public
   error with Retry only when retryable and never fake reported/paid. `Not now`/scrim dismisses
   without recording payment, keeps `Payment pending` + `Refresh`, and leaves a manual
   `Did you pay the driver?` action (`rider-cash-payment-confirm`) that reopens the window while
   Cash pending/unreported; becoming paid or reported closes and blocks reopen, state is scoped
   per account+ride and cleared on sign-out, and card/wallet/paid/active/cancelled/unknown rides
   never show it. Done (`rider-receipt-done`) keeps the completed receipt
   intact until exited, then returns Home with a cleared request draft: fresh auto-location pickup,
   empty dropoff/stops, and no completed ride quote/tier/payment/error/cancellation-result state
   (normal missing-dropoff CTA rules apply). Cancellation Continue still keeps previous
   endpoints/stops with tier cleared, and active-ride restore still fills active endpoints.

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
   the accepted ride read after accept. When the rider cancels the active ride (`ride.updated`
   `status=cancelled`, `cancelled_by=rider`) the driver returns to Online & offers with a
   non-blocking inline `driver-rider-cancelled-notice` card (polite live region) showing
   `Rider cancelled the ride` plus the server catalog reason label fetched from
   `GET /api/v1/driver/rides/:id` (generic line when the reason is missing or the fetch fails;
   never rider notes, payment, fee or charge details). `driver-rider-cancelled-continue` dismisses
   it and persists a per-account+ride dismissal marker; the notice also clears on a new offer/ride
   or sign-out, recovers on reopen/reconnect while recent and undismissed, and never blocks offers
   or the online toggle (driver stays online/dispatch-eligible). Driver-initiated cancellations
   keep `driver-cancel-success`; `no_driver_available` remains a separate silent reset.
3. **Enroute** — `driver-03-trip-enroute`. WS `ride.updated {accepted}`; continued location fixes
   (the raw current fix is the route origin); `near_pickup` on `driver.location` is advisory only and
   uses the snapped pickup geofence when valid else raw, never changing status. Ready route geometry
   starts at the snapped origin projection; markers use snapped-or-raw coordinates with raw labels.
4. **Driver arrived** — `driver-04-trip-arrived`. With the global arrival-geofence flag on,
   the server geofence evaluates the snapped pickup when valid else raw pickup, emits WS
   `ride.updated {driver_arrived}` and no button owns that transition. With the flag off,
   `driver-trip-mark-arrived` calls `PUT /api/v1/driver/rides/:id/status {driver_arrived}`
   explicitly.
5. **In progress → complete** — `driver-05-trip-progress-complete`.
   `PUT /api/v1/driver/rides/:id/status {in_progress}` then `{completed}`; WS `ride.updated`;
   `GET /api/v1/rides/:id/receipt` shows the final fare breakdown. On a completed Cash ride
   (`payment_method_type=cash`, `payment_status=pending`) the driver is prompted by the
   `Payment received` window (`driver-payment-received`) once authoritative detail resolves the
   trip total from `GET /api/v1/rides/:id/receipt`: `Cash` + `Pay the driver directly. The app
   only records that payment was received.`, total/loading/error/retry, primary `Payment
   received`, secondary `Not now`. `Not now` closes the window and suppresses automatic
   re-prompting for the session while the ride stays `Payment pending` on the receipt
   (`driver-receipt-payment-method` `Cash`, `driver-receipt-payment-status` `Payment pending`,
   `driver-receipt-payment-received` action) and Trip History (`Cash · Payment pending` +
   per-trip action). Confirming calls `POST /api/v1/driver/rides/:id/payment/received` with an
   `Idempotency-Key`, shows `Saving…` and locks dismissal, applies the authoritative
   `{ride,stops}`/version response, closes the window, and refreshes ride detail + history +
   earnings to read-only `Payment received`; a stale pending GET/304 must never regress a
   confirmed paid snapshot. Card/wallet rides stay read-only with no window/action (`Saved
   payment method` + existing status/failure copy), non-completed Cash rides hide payment
   state/action, and legacy/missing method type stays `unknown` (no method row/action,
   existing `Paid` copy). No payment-method switch is offered after completion. While
   `in_progress` the trip card
   lists every pending intermediate stop in sequence order with raw labels/addresses (`Stop N` +
   address when present; first pending row marked `Next stop`) under `driver-trip-stops`, and the map
   shows one marker per pending stop at snapped-or-raw coordinates; the destination sentinel is never
   a stop row/marker. The explicit `Pass next stop` control (`driver-trip-pass-stop`) calls
   `POST /api/v1/driver/rides/:id/stops/:sequence/pass` with an `Idempotency-Key`, disabled while
   busy, shows inline retryable error, and reconciles from the response (preserving its nested stop
   snapped fields) and `ride.stop_progress` WS frames (passed stops leave the list, markers and route;
   client GPS never advances a stop). The control is hidden when the next stop is the last remaining
   stop (no pass action remains once only one pending intermediate stop is left). A rider destination
   change arrives on WS `ride.updated` raw+snapped `PlaceInfo` and refreshes the route/framing with
   the new dropoff while preserving stops. No stop rows/markers or stop preview route appear before
   `in_progress`. Ready routes use the server-snapped polyline endpoints; a raw-pin estimate keeps
   its banner, raw straight-line geometry and raw markers.
6. **History + earnings + rate rider** — `driver-06-earnings-rate-rider`.
   `GET /api/v1/driver/me/earnings` (integer cents → major units), `POST /api/v1/driver/rides/:id/rate`.
   Trip History (`driver-history`, menu `driver-menu-item-history`) lists completed trips with the
   per-trip payment state above (`Cash · Payment pending` with per-trip `Payment received`
   action, `Cash · Payment received` read-only, card/wallet `Saved payment method · …`
   read-only, non-completed Cash hidden) and a selected-ride detail payment section
   (method/status/action outside the receipt loading/error gate); the row or detail action
   opens the same `Payment received` window with the trip total loaded from
   `GET /api/v1/rides/:id/receipt` (loading/error/retry), and confirm refreshes ride detail +
   history + earnings from one monotonic payment source. Dedicated Earnings
   (`driver-earnings-screen`) render the Cash section (`driver-earnings-cash-section`,
   `-total`, `-pending`, `-confirmed`) only when the API returns a complete consistent cash
   field set (complete zeros shown; partial/malformed/missing hides it and never synthesizes
   zeros) with the approved supporting copy and `Paid directly — not part of
   Available/withdrawable.`; Available (`driver-earnings`) and Withdraw remain platform-only
   `available_cents`, while Today/This month stay ledger values including Cash. Rate rider
   (`POST /api/v1/driver/rides/:id/rate`) follows.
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
| `rider-02-home-quote.excalidraw` | Home map + live quote | `POST /navigation/route` (raw waypoint body, snapped response + `snapped_waypoints`), `POST /estimates/price` (raw), `GET /rider/payment-methods`, `PUT /geo/rider/location` | none (REST-driven); `is_estimate` from route/price |
| `rider-03-place-search.excalidraw` | Place search | `GET /places/autocomplete` | none |
| `rider-04-matching.excalidraw` | Matching | `POST /rides` (explicit Cash/saved payment field, `Idempotency-Key`), `PUT /geo/rider/location` | `ride.updated {pending,accepted}` (additive raw+snapped `PlaceInfo`) |
| `rider-05-active-trip.excalidraw` | Active trip, stops, driver marker | `GET /rides/current`, `PUT /rides/:id/destination` (raw), `POST /navigation/route` (raw pending waypoints, snapped response), `PUT /rides/:id/payment` (explicit Cash/saved + `expected_version`), `GET /rides/:id` (refresh + driver-cancel snapshot), `GET /rides/history` (reopen notice recovery) | `driver.location`, `ride.updated {driver_arrived,in_progress}` (raw+snapped `PlaceInfo`), `ride.stop_progress`, `ride.updated {cancelled, cancelled_by:driver}` |
| `rider-06-completion-receipt.excalidraw` | Completion + receipt | `GET /rides/:id/receipt`, `GET /rides/:id` (payment refresh), `POST /rides/:id/payment/cash-report` (rider advisory report), `POST /rides/:id/rate` | `ride.updated {completed}` (fare + actuals/payment fields) |
| — | Rider history + payment refresh | `GET /rides/history`, `GET /rides/:id`, `GET /rides/:id/receipt` | ride/receipt/history responses only (conditional 304 revalidation; no stale pending regression) |
| `driver-01-login.excalidraw` | Driver login | `POST /auth/login`, `GET /driver/me` | `GET /ws` after token |
| `driver-02-online-offer.excalidraw` | Online home + offer sheet | `PUT /driver/me/status`, `PUT /geo/driver/location`, `GET /driver/rides/current`, `GET /driver/rides/:id`, `POST /driver/rides/:id/accept` | `ride.offer` (privacy-safe snapshot: expiry, areas, distances, ETAs, stops, payout), send `ride.accept`/`ride.decline`; `ride.updated {cancelled, cancelled_by=rider}` plus authoritative ride detail reason label drives the inline `driver-rider-cancelled-notice` |
| `driver-03-trip-enroute.excalidraw` | Enroute to pickup | `PUT /geo/driver/location`, `POST /navigation/route` (raw origin/waypoints, snapped response endpoints) | `ride.updated {accepted}`, `driver.location.near_pickup` (snapped pickup geofence when valid else raw) |
| `driver-04-trip-arrived.excalidraw` | Flag-aware `driver_arrived` | `PUT /driver/rides/:id/status {driver_arrived}` only when the global geofence flag is off | `ride.updated {driver_arrived}` (server geofence when enabled, snapped pickup when valid else raw) |
| `driver-05-trip-progress-complete.excalidraw` | In progress → complete + fare breakdown + Cash receipt confirmation | `PUT /driver/rides/:id/status {in_progress,completed}`, `POST /navigation/route` (ordered raw waypoints, snapped response endpoints), `POST /driver/rides/:id/stops/:sequence/pass`, `GET /rides/:id/receipt`, `GET /driver/me/earnings`, `POST /driver/rides/:id/payment/received` | `ride.updated {in_progress,completed}` (including raw+snapped `PlaceInfo` destination changes), `ride.stop_progress` |
| `driver-06-earnings-rate-rider.excalidraw` | Earnings + rate rider | `GET /driver/me/earnings`, `POST /driver/rides/:id/rate` | none |
| — | Trip history + Cash payment settlement | `GET /driver/rides/history`, `GET /rides/:id/receipt`, `POST /driver/rides/:id/payment/received`, `GET /driver/me/earnings` | ride/earnings responses only (monotonic payment sync; no payment WS frame) |
| — | Vehicle details | `GET /driver/me/vehicle`, `PUT /driver/me/vehicle` | none |
| `states-route-honesty.excalidraw` | Estimated / error / ETA-unknown states | `POST /navigation/route` (raw waypoint body), `POST /estimates/price` | `ride.updated`; offer unknown ETA fields are omitted from `ride.offer` |

All paths above are under `/api/v1`; `/ws` is the non-API socket path.

## Assumptions

- The POC skip list is authoritative for this screen pass (no promos UI, place geocode/details UI,
  isochrone, heatmap, social/verify UI, driver queue or rider-info UI). Payment methods/Cash
  settlement, favorites, tips and preferences are landed in the apps and tracked in
  `rider_app_plans/STATUS.md` (`[payments]`/`[favorites]`/`[tips]`/`[preferences]`) and
  `driver_app_plans/STATUS.md` (`[payments]`); backend payment/tip/preferences/favorites endpoints
  are landed and tracked in `api_plans/STATUS.md`.
- Illustration amounts and ETA/countdown values are placeholders; the implementation renders the
  API's `currency`, tier totals and cents conversion. Driver dark variants of the honesty-state
  panels use the dark ramp from `design-language.md` and are not redrawn as new directions.
- Any server contract change needs a separate `api_plans` plan; OpenAPI/client-generation fixes do
  not change these flows.
