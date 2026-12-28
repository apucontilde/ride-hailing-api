---
tag: cursor
depends_on: ["[cursor]_page_lists_to_cursor.md"]
status: open
---

# Rider: migrate history/ratings pagination to cursor (stage 01)

**Chain:** API [`api_plans/[cursor]_page_lists_to_cursor.md`](../api_plans/[cursor]_page_lists_to_cursor.md)
→ this rider plan. Do not ship against the new API until the API stage lands and the generated
client is regenerated; this is a **hard cutover** with no `page`/`per_page` compatibility.

## Goal

Replace the rider's page-based history pagination with the shared opaque cursor contract and show
multi-page history safely: first page, explicit “Load more”, no duplicate/gap rows, non-destructive
retry, and no client cursor construction. Ratings list UI does not currently exist in the rider
app; the generated client/schema and shared test-kit updates must still consume the cursor contract
so no page-based types or fixtures remain.

## Current state (evidence)

- `apps/rider/src/services/api.ts`: `RiderApi.rideHistory(page = 1, perPage = 20)` sends
  `{ page, per_page }`; `history(page, perPage)` is a thin alias.
- `apps/rider/src/features/history/HistoryScreen.tsx`: one `riderApi.rideHistory()` fetch, replaces
  `rides`, no cursor/`has_more`; selected receipt detail is in the same screen.
- `apps/rider/src/features/history/history.ts`: `parseHistoryRides` extracts only the `rides`
  array; no page metadata parser.
- `apps/rider/test/sections-api.test.ts`: asserts `{ page: 1, per_page: 20 }`;
  `apps/rider/test/history.test.ts` covers row formatting/parsing only.
- `design/specs/e2e-contract.md` History row: `rider-history`, `rider-history-row-<rideId>`,
  `rider-history-error`, `rider-history-retry`, `rider-history-empty`.
- Rider ratings submission uses `POST /rides/:id/rate`; there is no rider ratings-list screen to
  migrate. Any future ratings list must use cursor pagination.

## Backend contract consumed (API stage)

- `GET /api/v1/rides/history?limit=&cursor=` → `{ rides, stops, next_cursor?, has_more }`; `stops`
  remains keyed by ride id; `next_cursor` is opaque and omitted on final page.
- `GET /api/v1/rider/ratings` (generated client/schema only unless a list screen is added) →
  `{ ratings, next_cursor?, has_more }`; `ride_id` filter remains optional.
- Invalid `limit`/`cursor` → standard `422 VALIDATION_ERROR` envelope; legacy `page`/`per_page`
  rejected with 422; no count/page metadata exists.

## UX / behavior

### API facade and parsing

- Update `apps/rider/src/services/api.ts` to expose cursor args, e.g.
  `rideHistory(args?: { cursor?: string; limit?: number })` sending only defined `limit`/`cursor`
  query fields. Remove page/perPage parameters and update/remove the `history` alias so no caller
  can send page params (update all callers/tests).
- In `apps/rider/src/features/history/history.ts`, add a pure page parser returning validated
  `rides` plus `nextCursor`/`hasMore` from the response:
  - accept only string `next_cursor`/boolean `has_more` as provided; treat absent `next_cursor` as
    final; never synthesize/parse cursors;
  - preserve malformed/empty row filtering and never invent rides; if `has_more` is missing or
    malformed, fail safe (do not auto-loop infinite pagination; expose only valid server cursor).
- No request may include `page` or `per_page`; generated `HandlerRideListResponse`/
  `HandlerRatingListResponse` types are the source of truth after `npm run api:generate`.

### History screen pagination

- On mount/first load call `rideHistory({ limit: 20 })` (limit constant or shared) and show the
  existing initial loading/error/empty states. Keep `rider-history`/row/error/retry/empty
  selectors and receipt detail behavior.
- Maintain `rides`, `nextCursor`, `hasMore`, `loadingMore`, and `loadMoreError` state. When
  `hasMore` and `nextCursor` exist, render an explicit `Load more` control at the bottom (not
  automatic infinite scroll):
  - add selectors to `design/specs/e2e-contract.md` **before** implementation, proposed:
    `rider-history-load-more`, `rider-history-loading-more`, `rider-history-load-more-error`,
    `rider-history-load-more-retry`;
  - 48px touch target, accessible label/live status, 200% text wrap, token-only shared Button/
    ErrorRow; disable while loading; guard double-tap and stale requests with request IDs.
- On page success append new rides in server order, dedupe by ride id defensively, update
  `next_cursor`/`has_more`, clear load-more error; preserve selected ride/receipt if user was
  viewing detail. On page failure keep existing rows, show inline load-more error + retry that
  retries the same cursor; do not clear the list or fabricate an end state.
- Refresh/retry initial state resets cursor/list and ignores stale in-flight page responses;
  unmount cancels/ignores updates. Empty state only when `!loading && !error && rides.length === 0`.
- Existing row receipt detail fetch remains per selected id; backend receipt contract unchanged.
- If a history list story/composed state is added, update Storybook compositions and intentional
  visual baselines for light/dark and accessibility states.

### Ratings

- Consume regenerated client schemas/types; no rider ratings-list UI exists today, so no new
  screen is required. If a ratings list is introduced in this stage or later, it must use
  `limit`/`cursor` and `has_more` exactly like history; never reintroduce page params.

## Tests and gates

- `apps/rider/test/sections-api.test.ts`: assert `getRidesHistory` args use only cursor/limit
  (default has no `page`/`per_page`), including passing `{ cursor, limit }`.
- `apps/rider/test/history.test.ts`: cover cursor page parsing (`next_cursor` present/omitted,
  `has_more` true/false, malformed metadata fail-safe), existing row formatting/currency tests,
  append/dedupe/retry helpers (pure functions).
- Add/update UI/unit tests for load-more loading, non-destructive error/retry, double-submit guard,
  stale response guard, selection preservation, and empty vs final-page copy.
- Update `design/specs/e2e-contract.md` selectors before implementation; update e2e/mock fixtures
  only if history pagination flows are covered.
- Run `npm run lint`, `npm run test:unit`, `npm run design:parity`, `npm run visual:baselines` (if
  story/UI state changes), `npm run build:apps`, and `npm run api:check`.

## Acceptance criteria

- No `page`/`per_page`/`total_pages` query or response field is referenced by rider app code or
  tests; history requests use `limit`/`cursor` only and append stable pages with `has_more`.
- Load-more, loading, error/retry, stale response, dedupe, selection/receipt preservation, and
  accessibility/selector gates are covered and green.
- Generated client schema changes are consumed without hand edits; all Expo static/web gates pass.
