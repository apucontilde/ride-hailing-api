---
tag: favorites
status: open
depends_on: ["landed Expo rider thin loop (STATUS.md)", "landed rider request screen (STATUS.md)", "api_plans 01_[favorites]_rider_favorites.md (partial remainder)"]
---

# Rider: Saved places (favorites)

## Goal

Let a rider save frequently used places and pick them as pickup or drop-off without retyping the
search query.

## Backend prerequisite

Persisted rider-scoped favorites endpoints are planned in
`api_plans/01_[favorites]_rider_favorites.md` (replacing the current `StubPayment` responses). Wait
for that plan to land; the app must not treat the stub's response as data.

## Scope

- Add a saved-places section to the request-ride screen or its place picker, listing favorites from
  `GET /api/v1/rider/favorites` through the generated client.
- Allow saving the current pickup/drop-off as a favorite (`POST /api/v1/rider/favorites` with the
  backend's real payload) and removing one with `DELETE /api/v1/rider/favorites/:id`; optimistic
  removal is reverted on failure.
- Selecting a favorite fills the correct target (pickup or destination) and triggers the normal
  route/quote refresh; it never skips confirmation or sends a ride request.
- Show explicit loading, empty, and retryable API-error states. If the backend is unavailable, keep
  manual place search fully usable.

## Selectors

Add `rider-favorites`, `rider-favorite-<id>`, `rider-favorite-save`, `rider-favorite-remove`, and
`rider-favorites-error` to `design/specs/e2e-contract.md` before implementation. Keep
`rider-place-query` and the result-row IDs for manual search.

## Invariants

- No local-only favorites and no fabricated favorite IDs; a failed write is never shown as saved.
- Favorites are presentation data only: selecting one never changes ride status or bypasses the
  normal quote/request validation.
- API `error.message` is rendered verbatim; money and coordinates still use the existing API
  contracts.

## Verification

```bash
npm run lint && npm run test:unit && npm run design:parity
npm run build:apps && npm test
npm run test:android   # native Windows emulator host only
```
