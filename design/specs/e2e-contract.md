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
| Login | `rider-login-map`, `rider-login-error` | Live map on the sign-in screen + transient credential-failure toast |
| Home | `rider-home`, `rider-home-map` | Home screen + MapLibre host |
| Home | `rider-pickup`, `rider-dropoff`, `rider-quote` | Pickup/dropoff labels + quote sheet |
| Quote | `rider-tier-<tierId>`, `rider-request` | Tier row + confirm request |
| Honesty | `rider-route-banner`, `rider-route-retry`, `rider-eta-unavailable` | Estimate caption, error Retry, unknown ETA |
| Search | `rider-place-search`, `rider-place-query`, `rider-place-result-<placeId>` | Autocomplete screen and results |
| Matching | `rider-matching`, `rider-matching-status` | Matching screen + status text |
| Trip | `rider-trip`, `rider-trip-status`, `rider-driver-marker` | Active trip, status, driver marker |
| Trip | `rider-change-destination`, `rider-confirm-destination` | Destination change + confirmation |
| Receipt | `rider-receipt`, `rider-receipt-total`, `rider-receipt-rate`, `rider-receipt-done` | Completion + receipt actions |
| Appearance | `rider-profile-settings`, `rider-appearance-settings`, `rider-appearance-system`, `rider-appearance-light`, `rider-appearance-dark` | Home profile entry + appearance root (also on login) + System/Light/Dark choices |
| Menu | `rider-menu-open`, `rider-menu`, `rider-menu-close` | Always-visible sidebar trigger, drawer root, and explicit close action |
| Menu | `rider-menu-item-<id>`, `rider-menu-appearance-settings`, `rider-menu-appearance-system`, `rider-menu-appearance-light`, `rider-menu-appearance-dark`, `rider-menu-sign-out` | Drawer item rows, drawer appearance choices, and sign out |

## Driver selectors

| Stage | `testID` | Meaning |
| --- | --- | --- |
| Login | `driver-login` | Login screen root |
| Login | `driver-login-email`, `driver-login-password`, `driver-login-submit` | Credentials + submit |
| Login | `driver-login-map`, `driver-login-error` | Live map on the sign-in screen + transient credential-failure toast |
| Online | `driver-online`, `driver-online-toggle`, `driver-map` | Home + online switch + map |
| Offer | `driver-offer`, `driver-offer-countdown`, `driver-offer-accept`, `driver-offer-pass`, `driver-offer-dismiss` | Offer sheet and explicit actions; dismiss appears only at expiry |
| Honesty | `driver-route-banner`, `driver-route-retry`, `driver-eta-unavailable` | Same honesty rules as rider |
| Trip | `driver-trip`, `driver-trip-stage`, `driver-trip-stage-enroute`, `driver-trip-stage-arrived`, `driver-trip-stage-in-progress`, `driver-trip-stage-completed` | One state rail for accepted/enroute, at-pickup, in-progress, and completed |
| Trip | `driver-trip-location-status`, `driver-trip-near-pickup`, `driver-trip-start`, `driver-trip-complete`, `driver-trip-completed-action` | Primary location/start/complete actions and advisory near-pickup copy; arrival remains server-owned |
| Receipt | `driver-receipt`, `driver-receipt-total` | One final-fare total + compact breakdown |
| Earnings | `driver-earnings-today`, `driver-earnings`, `driver-earnings-month` | Today/Available/This month integer-cent ledger; Today is `Not reported` when the API has no today field |
| Rating | `driver-rate-rider`, `driver-rate-score-1`…`driver-rate-score-5`, `driver-rate-comment`, `driver-rate-submit`, `driver-rating-submitted` | Accessible 1-5 control, optional comment, submit, success announcement |
| Settings | `driver-settings`, `driver-appearance` | Driver settings surface + appearance control |
| Appearance | `driver-appearance-system`, `driver-appearance-light`, `driver-appearance-dark`, `driver-appearance-settings` | System/light/dark appearance choices (also on login) + login appearance root |
| Menu | `driver-menu-open`, `driver-menu`, `driver-menu-close` | Always-visible sidebar trigger, drawer root, and explicit close action |
| Menu | `driver-menu-item-<id>`, `driver-menu-appearance-settings`, `driver-menu-appearance-system`, `driver-menu-appearance-light`, `driver-menu-appearance-dark`, `driver-menu-sign-out` | Drawer item rows, drawer appearance choices, and sign out |

## Shared rules for both apps

- `testID` values are literal strings; no app name or role appears in `packages/**`.
- The sidebar trigger (`*-menu-open`) is mounted on every authenticated stage, including
  active rides, offers, and receipts — never on login, boot, or boot-error screens. A stage
  change or sign out closes the drawer. Items whose plans have not landed are visible as
  disabled rows badged `Planned`; they never navigate to a dead screen.
- A screen rendered after an error keeps the same root `testID` and exposes a
  Retry control; it never falls back to a client-drawn line.
- Countdown values are derived from the API offer expiry; when the API sends
  `eta_seconds === 300`, show `*-eta-unavailable` instead of a number.
- Money is formatted from the API currency with `formatMoney`/`formatCents`
  from `@poc/api-client`.
