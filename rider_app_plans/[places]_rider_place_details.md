---
tag: places
status: open
depends_on: ["landed Expo rider thin loop (STATUS.md)", "landed rider request screen (STATUS.md)"]
---

# Rider: Place details and reverse geocode

## Goal

Make place search and pin selection honest and complete: show the map context behind search, resolve
a selected coordinate to a real address, and render place details only when the backend returns
real data.

## Definition of ready (implementation notes)

- `GET /api/v1/places/geocode?lat=&lng=` is real today
  (`internal/handler/platform.go:235-268`); add a typed `RiderApi.geocode` facade around
  `OPERATIONS.getPlacesGeocode` and normalize its `place` unknown the same way `normalizePlaces`
  handles autocomplete results.
- `GET /api/v1/places/details?id=<uuid>` is now a real lookup by place id in the landed backend
  (`api_plans/STATUS.md [places]`, `internal/handler/platform.go` / `internal/repository/places_repo.go`),
  returning `200 {"place": ...}`, `404 NOT_FOUND` for unknown ids, and the standard error envelope
  on failures. It is safe for the rider app to call with a typed client facade; never fabricate a
  place when the API returns an error/null.
- The search screen currently has no map (`PlaceSearchScreen.tsx`); the approved wireframe keeps
  the map behind results. Implement that only with existing `MapView` primitives and the
  `rider-place-map` selector in the e2e contract. A separate agent may touch the search screen for
  copy; preserve `rider-place-search`, `rider-place-query`, `rider-place-back`, and result IDs.

## Scope

- Keep the search flow on `GET /api/v1/places/autocomplete`; the screen should follow the approved
  wireframe's map-behind-results layout rather than replacing the map with a blank full-screen list.
- Wire the real reverse-geocode endpoint `GET /api/v1/places/geocode?lat=&lng=` when a pickup or
  drop-off coordinate needs a human-readable label (current location, pin adjustment, manual
  coordinate). Handle the documented `{"place": null}` result without inventing an address.
- Add a place-detail surface for a selected result using the now-real
  `GET /api/v1/places/details?id=<uuid>` endpoint through the generated/typed client; show explicit
  loading, empty/not-found, and retryable API-error states without fabricating an address. The result
  row remains name + address + distance/coordinates from autocomplete.
- Keep the selected place (`id`, name, address, lat, lng) for the request ride screen and never
  mutate the active ride from search.

## Selectors

Add `rider-place-detail`, `rider-place-detail-error`, and `rider-place-map` to
`design/specs/e2e-contract.md` before implementation. Keep `rider-place-search`, `rider-place-query`,
`rider-place-back`, `rider-place-result-<placeId>`, and `rider-route-banner` stable.

## Invariants

- A failed/missing `GET /places/details` response is never converted into a fabricated address;
  API `error.message` is rendered verbatim with a Retry action.
- Search results and reverse geocodes come from the API; API `error.message` is rendered verbatim
  with a Retry action.
- The search flow never creates a ride or changes an active ride's destination without the existing
  destination-confirmation path.
- No raw colors or app-local primitives; missing place data is an explicit empty state.

## Verification

```bash
npm run lint && npm run test:unit && npm run design:parity
npm run build:apps && npm test
npm run test:android   # native Windows emulator host only
```
