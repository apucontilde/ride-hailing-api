# E2E selector contract — Expo POC thin loops

> Shared contract for the rider, driver, and e2e implementation agents. These are
> stable `testID`s (rendered as `data-testid` by react-native-web). Screens MUST
> expose them; e2e specs MUST use them rather than visual text matching. A new
> selector needs an update here first.

## Runtime inputs

- `EXPO_PUBLIC_API_BASE_URL` — API origin, default `http://127.0.0.1:8099`
  (the `cmd/e2eserver` port). Both apps normalize trailing `/api/v1`.
- `/ws` uses `buildWsUrl` from `@poc/core` with the same origin and the session token.
- States come from the API only: never synthesize a straight route, never render
  `eta_seconds === 300` as a number, never hardcode a currency symbol.

## Rider selectors

| Stage | `testID` | Meaning |
| --- | --- | --- |
| Login | `rider-login` | Login screen root |
| Login | `rider-login-email`, `rider-login-password`, `rider-login-submit` | Credentials + submit |
| Login | `rider-login-map`, `rider-login-map-chips`, `rider-login-error` | Live map on the sign-in screen + decorative, non-interactive top-center value-chip overlay (`rider-login-map-chips`; hidden from the accessibility tree, no press action) + transient credential-failure toast |
| Login | `rider-login-marker` | Accent-green person marker (`aria-label="You"`) visibly centered on the sign-in map at the default city before any location permission and recentered after a real location fix |
| Account | `rider-register`, `rider-register-email`, `rider-register-phone`, `rider-register-password`, `rider-register-submit` | Rider registration form |
| Account | `rider-forgot-password`, `rider-forgot-email`, `rider-forgot-submit`, `rider-reset-token`, `rider-reset-password`, `rider-reset-submit` | Password reset request + reset form |
| Account | `rider-social`, `rider-social-provider-<provider>`, `rider-social-token`, `rider-social-submit`, `rider-social-error` | Social provider token sign-in on login, rendered only for build-configured providers |
| Verification | `rider-verify`, `rider-verify-email`, `rider-verify-phone`, `rider-verify-code`, `rider-verify-submit`, `rider-verify-error`, `rider-verify-success` | Email/phone code-entry verification in profile (no request/resend code endpoint) |
| Home | `rider-home`, `rider-home-map` | Home screen + MapLibre host |
| Home | `rider-home-marker` | Rider's own current-location person marker (`aria-label="You"`) on the Home map alongside pickup/dropoff/stop/driver markers and the locator, never replacing them |
| Home | `rider-pickup`, `rider-dropoff`, `rider-quote` | Pickup/dropoff labels + quote sheet |
| Home | `rider-current-location`, `rider-route-summary`, `rider-nearby-drivers` | Current-location action, route summary, nearby-driver context |
| Location address | `rider-location-address-empty`, `rider-location-address-error`, `rider-location-address-retry` | Reverse-geocode loading/empty/error states for current-location pickup with explicit retry |
| Notifications | `rider-notifications`, `rider-notifications-error` | Non-blocking push permission/registration status root and explicit permission or API failure message |
| Map | `rider-map-locator` | Floating bottom-right locator; current-location focus then whole-trip fit |
| Stops | `rider-stops`, `rider-stop-add`, `rider-stop-remove-<index>`, `rider-stop-reorder-<index>`, `rider-dropoff-clear` | Ordered intermediate stops, clear destination |
| Quote | `rider-tier-<tierId>`, `rider-tier-detail-<tierId>`, `rider-request` | Tier row + breakdown + Home opener (`Confirm ride`) that opens the final confirmation sheet; never creates a ride directly |
| Request confirmation | `rider-request-confirm`, `rider-request-confirm-pickup`, `rider-request-confirm-dropoff`, `rider-request-confirm-stops`, `rider-request-confirm-stop-<index>`, `rider-request-confirm-tier`, `rider-request-confirm-payment`, `rider-request-confirm-total`, `rider-request-confirm-submit`, `rider-request-confirm-dismiss`, `rider-request-confirm-error` | Always-shown final review sheet before `POST /rides`: API-quoted total/breakdown, pickup/ordered stops (or explicit No stops)/dropoff + known route summary, selected tier caveat, selected payment method or No payment method; explicit `rider-request-confirm-submit` is the only create trigger, `rider-request-confirm-dismiss` closes without POST, inline public error on failure |
| Honesty | `rider-route-banner`, `rider-route-retry`, `rider-eta-unavailable` | Estimate caption, error Retry, unknown ETA |
| Search | `rider-place-search`, `rider-place-query`, `rider-place-result-<placeId>` | Autocomplete screen and results |
| Place map/details | `rider-place-map`, `rider-place-details-<placeId>`, `rider-place-detail`, `rider-place-detail-close`, `rider-place-detail-retry`, `rider-place-detail-select`, `rider-place-detail-error` | Map-backed search context, per-result details action, and explicit detail loading/empty/error/select states |
| Matching | `rider-matching`, `rider-matching-status` | Matching screen + status text |
| Matching / Trip | `rider-cancel-ride`, `rider-cancel-confirm`, `rider-cancel-dismiss`, `rider-cancel-error` | Explicit cancel action, confirmation, dismissal, and retryable error |
| Cancellation | `rider-cancel-open`, `rider-cancel-sheet`, `rider-cancel-loading`, `rider-cancel-reason-<code>`, `rider-cancel-note`, `rider-cancel-fee`, `rider-cancel-confirm`, `rider-cancel-dismiss`, `rider-cancel-error`, `rider-cancel-success`, `rider-cancel-continue`, `rider-cancel-fee-retry`, `rider-history-cancel-fee`, `rider-receipt-cancellation` | Server-authoritative cancellation sheet (reason options, note, fee/waiver/deadline preview), explicit result/conflict recovery, and owner-rider cancellation payment/retry visibility on receipt/history. While `rider-cancel-success` is shown it replaces Home's bottom action bar (no `rider-request`); `rider-cancel-continue` returns Home with prior endpoints/stops kept and the vehicle-tier selection cleared |
| Trip | `rider-trip`, `rider-trip-status`, `rider-driver-marker` | Active trip, status, driver marker |
| Trip | `rider-change-destination`, `rider-confirm-destination`, `rider-destination-error`, `rider-destination-retry` | Destination change + confirmation and explicit retry after a refresh-on-conflict, with the selection preserved |
| Receipt | `rider-receipt`, `rider-receipt-total`, `rider-receipt-base`, `rider-receipt-distance`, `rider-receipt-time`, `rider-receipt-conditions`, `rider-receipt-uplift`, `rider-receipt-subtotal`, `rider-receipt-tax`, `rider-receipt-fees`, `rider-receipt-tax-<code>`, `rider-receipt-fee-<code>`, `rider-receipt-discount`, `rider-receipt-tip`, `rider-receipt-fare-total`, `rider-receipt-grand-total`, `rider-receipt-error`, `rider-receipt-retry`, `rider-receipt-rate`, `rider-receipt-done` | Completion, integer-minor breakdown rows and itemized tax/fee lines, retryable error, + receipt actions |
| Receipt payment summary | `rider-receipt-payment-summary`, `rider-receipt-payment-status`, `rider-receipt-payment-amount`, `rider-receipt-payment-captured`, `rider-receipt-payment-refunded`, `rider-receipt-payment-chargeback`, `rider-receipt-payment-adjustment`, `rider-receipt-payment-net` | Owner-rider-only ledger-derived payment summary; omitted when the API omits `receipt.payment`; never claims paid without the API status |
| Rating | `rider-rating`, `rider-rating-score-1`…`rider-rating-score-5`, `rider-rating-comment`, `rider-rating-submit`, `rider-rating-submitted`, `rider-rating-error` | Accessible 1–5 rating, optional comment, submit, and result |
| Appearance | `rider-appearance-settings`, `rider-appearance-system`, `rider-appearance-light`, `rider-appearance-dark` | Login appearance root + System/Light/Dark choices (request-ride screen has none; the menu owns authenticated appearance) |
| Profile | `rider-profile`, `rider-profile-name`, `rider-profile-email`, `rider-profile-save`, `rider-profile-error`, `rider-profile-saved`, `rider-profile-refresh` | Rider account profile view/edit and result states; explicit refresh after a stale-version conflict |
| Preferences | `rider-preferences`, `rider-preferences-json`, `rider-preferences-save`, `rider-preferences-saved`, `rider-preferences-empty`, `rider-preferences-error`, `rider-preferences-reload` | Opaque JSON object preferences read/edit and validation/result states; explicit reload after a stale-version conflict |
| Tips | `rider-tip`, `rider-tip-amount-<cents>`, `rider-tip-custom`, `rider-tip-submit`, `rider-tip-sent`, `rider-tip-error` | Opt-in post-trip tip entry gated by `/version` capability; preset/custom amount, submit result/errors |
| Payment methods | `rider-payments`, `rider-payment-methods`, `rider-payment-method-<id>`, `rider-payment-method-add`, `rider-payment-method-remove`, `rider-payment-method-default-<id>`, `rider-payment-method-default-badge-<id>`, `rider-payment-default-status`, `rider-payment-method-type-card`, `rider-payment-method-type-wallet`, `rider-payment-method-brand`, `rider-payment-method-last4`, `rider-payment-method-exp-month`, `rider-payment-method-exp-year`, `rider-payment-error` | Dedicated Payments screen (menu section `payments`, screen root `rider-payments`): rider payment-method list/add/delete with safe metadata and retryable errors, explicit server-confirmed Set as default action (`rider-payment-method-default-<id>`), Default marker rendered only for API `is_default === true` (`rider-payment-method-default-badge-<id>`), and a polite success announcement (`rider-payment-default-status`) |
| Request payment | `rider-request-payment`, `rider-request-payment-none`, `rider-request-payment-option-<id>`, `rider-request-payment-error` | Optional payment-method selection sent on ride create; server-confirmed default preselects unless the rider explicitly chose none/another method, and the default option carries a visible `Default` marker |
| Ride payment | `rider-ride-payment-method`, `rider-ride-payment-change`, `rider-ride-payment-status`, `rider-ride-payment-failed`, `rider-ride-payment-retry`, `rider-ride-payment-error`, `rider-ride-payment-unavailable`, `rider-ride-payment-option-none`, `rider-ride-payment-option-<id>`, `rider-ride-payment-change-retry` | Active/completed ride payment method change/unlink, failed-payment status, explicit retry, and explicit retry after a payment-method conflict with the chooser kept open |
| History | `rider-history`, `rider-history-row-<rideId>`, `rider-history-error`, `rider-history-retry`, `rider-history-empty` | Read-only ride history list, retry/empty states, and receipt detail entry |
| History pagination | `rider-history-load-more`, `rider-history-loading-more`, `rider-history-load-more-error`, `rider-history-load-more-retry` | Explicit cursor "Load more" control, loading status, and non-destructive load-more error/retry |
| Promotions | `rider-promo`, `rider-promo-list`, `rider-promo-load-more`, `rider-promo-input`, `rider-promo-apply`, `rider-promo-clear`, `rider-promo-error`, `rider-promo-applied`, `rider-promo-evaluation` | Opt-in promotions gated by `/version` capability: cursor-paginated available list, promo-code apply on an open ride, and non-mutating quote evaluation (server integer-minor fields/messages only) |
| Safety | `rider-safety`, `rider-safety-sos`, `rider-safety-confirm`, `rider-safety-cancel`, `rider-safety-result`, `rider-safety-error` | Explicit-confirm SOS action and API result/error |
| Support | `rider-feedback`, `rider-feedback-type`, `rider-feedback-message`, `rider-feedback-submit`, `rider-feedback-error`, `rider-feedback-sent` | Feedback form, submit state, and result/error |
| Favorites | `rider-favorites`, `rider-favorite-<id>`, `rider-favorite-save`, `rider-favorite-remove`, `rider-favorites-error` | Saved places in the place picker: select/remove, save current endpoint, retryable errors |
| Menu | `rider-top-bar`, `rider-menu-open`, `rider-menu`, `rider-menu-close` | Shared top bar, sidebar trigger at the left of the leading slot, drawer root, and explicit close action |
| Menu | `rider-menu-item-<id>`, `rider-menu-item-payments`, `rider-menu-appearance-settings`, `rider-menu-appearance-system`, `rider-menu-appearance-light`, `rider-menu-appearance-dark`, `rider-menu-sign-out` | Drawer item rows (including Payment methods with section id `payments`), drawer appearance choices, and sign out |

## Driver selectors

| Stage | `testID` | Meaning |
| --- | --- | --- |
| Login | `driver-login` | Login screen root |
| Login | `driver-login-email`, `driver-login-password`, `driver-login-submit` | Credentials + submit |
| Login | `driver-login-map`, `driver-login-map-chips`, `driver-login-error` | Live map on the sign-in screen + decorative, non-interactive top-center value-chip overlay (`driver-login-map-chips`; hidden from the accessibility tree, no press action) + transient credential-failure toast |
| Online | `driver-online`, `driver-online-toggle`, `driver-map` | Home + online switch + map |
| Map | `driver-map-locator` | Floating bottom-right locator; current-location focus then whole-trip fit |
| Offer | `driver-offer`, `driver-offer-countdown`, `driver-offer-expiry`, `driver-offer-pickup-area`, `driver-offer-pickup-distance`, `driver-offer-pickup-eta`, `driver-offer-dropoff-area`, `driver-offer-trip-distance`, `driver-offer-trip-eta`, `driver-offer-stops`, `driver-offer-payout`, `driver-offer-accept`, `driver-offer-pass`, `driver-offer-dismiss` | WS `ride.offer` snapshot card + explicit actions: countdown/progress (`driver-offer-expiry` wraps `driver-offer-countdown`) only when server expiry exists; coarse area labels, distances and pickup/trip ETAs; intermediate stops chip only when `stops_count > 0`; estimated earnings from server minor units; absent rows collapse (no unavailable placeholders); dismiss appears only at expiry. Pre-accept privacy: never exact addresses/coordinates, route preview, rider payment metadata or rider identity |
| Honesty | `driver-route-banner`, `driver-route-retry`, `driver-eta-unavailable` | Same honesty rules as rider; `driver-eta-unavailable` is for route/trip honesty only — the offer card hides absent/unknown ETA rows instead |
| Trip | `driver-trip`, `driver-trip-stage`, `driver-trip-stage-enroute`, `driver-trip-stage-arrived`, `driver-trip-stage-in-progress`, `driver-trip-stage-completed` | One state rail for accepted/enroute, at-pickup, in-progress, and completed |
| Trip | `driver-trip-location-status`, `driver-trip-near-pickup`, `driver-trip-mark-arrived`, `driver-trip-start`, `driver-trip-complete`, `driver-trip-completed-action` | Primary location/arrival/start/complete actions and advisory near-pickup copy; arrival is server-owned via the geofence when enabled, with `driver-trip-mark-arrived` shown only as the explicit manual fallback when the global arrival-geofence capability is off |
| Trip stops | `driver-trip-stops`, `driver-trip-stop-<sequence>`, `driver-trip-pass-stop`, `driver-trip-pass-stop-error`, `driver-trip-stops-error` | `in_progress` only: ordered pending intermediate stop rows (sequence order, row label `Stop N`, stop address when present, first pending row marked `Next stop`, destination sentinel excluded, passed stops removed). `driver-trip-pass-stop` is the explicit manual stop-pass control, rendered only while more than one pending intermediate stop remains (hidden when the next stop is the last remaining stop or none remain; disabled when busy) with inline retryable error; `driver-trip-stops-error` is the honest stops-load failure state. No stop rows/markers exist before `in_progress` |
| Map markers | `driver-map-marker-pickup`, `driver-map-marker-destination`, `driver-map-marker-stop-<sequence>` | One visible marker per pending intermediate stop (sequence-stable), pickup and single destination marker; pending stops are included in itinerary framing and removed when passed |
| Cancellation | `driver-cancel-open`, `driver-cancel-sheet`, `driver-cancel-loading`, `driver-cancel-reason-<code>`, `driver-cancel-note`, `driver-cancel-fee`, `driver-cancel-confirm`, `driver-cancel-dismiss`, `driver-cancel-error`, `driver-cancel-success`, `driver-history-cancel-fee`, `driver-receipt-cancellation` | Server-authoritative driver cancellation sheet (applicable reasons, note, fault/fee disclosure), safe conflict convergence to online/available, and driver-safe cancellation visibility on history/receipt (never rider payment detail) |
| Receipt | `driver-receipt`, `driver-receipt-total`, `driver-receipt-base`, `driver-receipt-distance`, `driver-receipt-time`, `driver-receipt-subtotal`, `driver-receipt-tax`, `driver-receipt-fees`, `driver-receipt-tax-<code>`, `driver-receipt-fee-<code>`, `driver-receipt-discount`, `driver-receipt-done` | One final-fare total + driver-safe integer-minor breakdown rows and itemized tax/fee lines (never a rider tip/payment summary); Done locally exits the completed trip back to online/offers |
| Payment | `driver-receipt-payment-status`, `driver-receipt-payment-failed` | Read-only rider payment status; failure copy appears only when failed (mapped public code, never raw server/provider text) |
| Earnings | `driver-earnings-today`, `driver-earnings`, `driver-earnings-month` | Today/Available/This month integer-cent ledger; Today is `Not reported` when the API has no today field |
| Earnings | `driver-earnings-screen`, `driver-earnings-refresh`, `driver-earnings-error` | Dedicated earnings surface, refresh control, and retryable error state |
| History | `driver-history`, `driver-history-row-<rideId>`, `driver-history-error`, `driver-history-retry`, `driver-history-empty` | Read-only trip history list, retry/empty states, and receipt detail entry |
| History pagination | `driver-history-load-more`, `driver-history-loading-more`, `driver-history-load-more-error`, `driver-history-load-more-retry` | Explicit cursor "Load more" control, loading status, and non-destructive load-more error/retry |
| Profile | `driver-profile`, `driver-profile-name`, `driver-profile-email`, `driver-profile-save`, `driver-profile-error`, `driver-profile-saved` | Driver account profile view/edit and result states |
| Vehicle | `driver-vehicle`, `driver-vehicle-make`, `driver-vehicle-model`, `driver-vehicle-color`, `driver-vehicle-year`, `driver-vehicle-plate`, `driver-vehicle-type-<type>`, `driver-vehicle-empty`, `driver-vehicle-save`, `driver-vehicle-saved`, `driver-vehicle-error` | Driver vehicle details editor: root, text/numeric fields, seven selectable `vehicle_type` options (`sedan`, `suv`, `hatchback`, `van`, `premium`, `motorcycle`, `bicycle`, with `accessibilityState.selected`), first-setup empty state, save action, polite saved status, and retryable load/save/stale-conflict error row (explicit Refresh after a stale version) |
| Menu | `driver-menu-item-vehicle` | Vehicle drawer destination (label `Vehicle`, description `Vehicle details and plate`; placed after Earnings and before Trip history) |
| Support | `driver-feedback`, `driver-feedback-type`, `driver-feedback-message`, `driver-feedback-submit`, `driver-feedback-error`, `driver-feedback-sent` | Feedback form, submit state, and result/error |
| Rating | `driver-rate-rider`, `driver-rate-score-1`…`driver-rate-score-5`, `driver-rate-comment`, `driver-rate-submit`, `driver-rating-submitted`, `driver-rating-error` | Accessible 1-5 control, optional comment, submit, success announcement, retryable rating error |
| Appearance | `driver-appearance-settings`, `driver-appearance-system`, `driver-appearance-light`, `driver-appearance-dark` | Login appearance root + System/light/dark choices (online screen has none; the menu owns authenticated appearance) |
| Menu | `driver-top-bar`, `driver-menu-open`, `driver-menu`, `driver-menu-close` | Shared top bar, sidebar trigger at the left of the leading slot, drawer root, and explicit close action |
| Menu | `driver-menu-item-<id>`, `driver-menu-appearance-settings`, `driver-menu-appearance-system`, `driver-menu-appearance-light`, `driver-menu-appearance-dark`, `driver-menu-sign-out` | Drawer item rows, drawer appearance choices, and sign out |

## Shared rules for both apps

- `testID` values are literal strings; no app name or role appears in `packages/**`.
- Every authenticated stage renders the shared `*-top-bar` row: the sidebar trigger
  (`*-menu-open`) at the far left of the leading slot, with a Back control (when the screen
  has one) next to it, and the centered role title — never on login, boot, or boot-error
  screens. The bar is layout, not an overlay, so it never covers a screen control. A stage change or sign out closes the
  drawer. Items whose plans have not landed are visible as disabled rows badged `Planned`;
  they never navigate to a dead screen.
- A screen rendered after an error keeps the same root `testID` and exposes a
  Retry control; it never falls back to a client-drawn line.
- Countdown values are derived from the WS `ride.offer` server expiry
  (`expires_at` + `offer_timeout_seconds`); an absent expiry hides the offer
  expiry row rather than showing an unavailable label. Legacy `eta_seconds` on
  `ride.offer` is ignored: unknown/missing `pickup_eta_seconds` or
  `trip_eta_seconds` hide those offer rows. On route/trip honesty surfaces,
  `eta_seconds === 300` shows `*-eta-unavailable` instead of a number.
- Money is formatted from the API currency with `formatMoney`/`formatCents`/
  `formatMinor` from `@poc/api-client`; offer estimated earnings format
  `payout_amount_minor` + `currency` + `minor_unit_exponent` with no client
  commission math.
