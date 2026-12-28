---
tag: cursor
depends_on: ["[cursor]_page_lists_to_cursor.md"]
status: open
---

# Driver: migrate history/ratings pagination to cursor (stage 02)

**Chain:** API [`api_plans/[cursor]_page_lists_to_cursor.md`](../api_plans/[cursor]_page_lists_to_cursor.md)
→ this driver plan (parallel sibling: rider `01_[cursor]_rider_page_lists_to_cursor.md`). Do not
ship against the new API until the API stage lands and the generated client is regenerated; this
is a **hard cutover** with no `page`/`per_page` compatibility.

## Goal

Replace the driver's page-based history pagination with the shared opaque cursor contract and show
multi-page trip history safely: first page, explicit “Load more”, no duplicate/gap rows,
non-destructive retry, and no client cursor construction. Driver ratings list UI does not currently
exist in the driver app; the generated client/schema and shared test-kit updates must still consume
the cursor contract so no page-based types or fixtures remain.

## Current state (evidence)

- `apps/driver/src/api/client.ts`: `getDriverHistory()` calls `OPERATIONS.getDriverRidesHistory`
  with no args; generated operation currently exposes `page`/`per_page`.
- `apps/driver/src/core/history.ts`: `historyFrom` parses only `root.rides` from an untyped
  response (comment says route response was unmodeled/hand-parsed); no cursor metadata.
- `apps/driver/src/features/history/HistoryScreen.tsx`: one initial fetch, `Sheet "Past trips"` rows,
  selected trip receipt sheet, request-id/mount guards; no `has_more`/load-more state.
- `apps/driver/test/history.test.ts`: row parsing/date formatting only.
- `design/specs/e2e-contract.md` History row: `driver-history`, `driver-history-row-<rideId>`,
  `driver-history-error`, `driver-history-retry`, `driver-history-empty`.
- Driver ratings submission uses `POST /driver/rides/:id/rate`; there is no driver ratings-list
  screen to migrate. Any future ratings list must use cursor pagination.

## Backend contract consumed (API stage)

- `GET /api/v1/driver/rides/history?limit=&cursor=` →
  `{ rides, stops, next_cursor?, has_more }`; `stops` remains a sibling map keyed by ride id;
  `next_cursor` is opaque and omitted on final page; driver-safe ride projection is preserved by
  the API.
- `GET /api/v1/driver/ratings` (generated client/schema only unless a list screen is added) →
  `{ ratings, next_cursor?, has_more }`; `ride_id` filter remains optional.
- Invalid `limit`/`cursor` → standard `422 VALIDATION_ERROR` envelope; legacy `page`/`per_page`
  rejected with 422; no count/page metadata exists.

## UX / behavior

### API facade and parsing

- Update `apps/driver/src/api/client.ts` `getDriverHistory` to accept optional cursor args, e.g.
  `getDriverHistory(args?: { cursor?: string; limit?: number })`, forwarding only `limit`/`cursor`
  query fields through `OPERATIONS.getDriverRidesHistory`. No call may send `page`/`per_page`.
- Update `apps/driver/src/core/history.ts` to expose a pure page parser alongside row parsing,
  returning validated `rides`, `nextCursor`, and `hasMore`:
  - accept only server-provided string `next_cursor`/boolean `has_more`; never construct/parse
    cursors; missing/malformed metadata fails safe (no automatic loop, no invented end state);
  - keep existing defensive row parsing, field fallbacks, and malformed-row omission.
- Consume regenerated `HandlerRideListResponse`/`HandlerRatingListResponse` types from
  `@ride-hailing/api-client`; update any hand-written typing comments that still describe the
  history route as unmodeled/unknown.

### Trip history screen pagination

- On mount call `getDriverHistory({ limit: 20 })` (shared/default limit) and keep existing
  loading/error/empty states and selectors. Keep `driver-history`, row, error, retry, empty, and
  receipt sheet behavior.
- Maintain `rides`, `nextCursor`, `hasMore`, `loadingMore`, and `loadMoreError`. When `hasMore` and
  `nextCursor` exist, render an explicit `Load more` control at the bottom of the Past trips sheet
  (not automatic infinite scroll):
  - add selectors to `design/specs/e2e-contract.md` **before** implementation, proposed:
    `driver-history-load-more`, `driver-history-loading-more`, `driver-history-load-more-error`,
    `driver-history-load-more-retry`;
  - token-only shared `@poc/ui` Button/ErrorRow, 48px touch target, accessible label/live status,
    200% text wrap; disable while loading; guard double-tap and stale responses with request IDs.
- Append pages in server order, dedupe by ride id defensively, update cursor metadata, clear
  load-more error; preserve selected ride and open receipt sheet while loading more. On page
  failure keep existing rows, show inline load-more error + retry that retries the same cursor;
  never clear the list or invent completion. Refresh/retry initial state resets list/cursor and
  ignores stale requests; unmount ignores late responses.
- Receipt opening uses existing `getReceipt`; no receipt endpoint changes.
- If a history list story/composed state is added, update Storybook compositions and intentional
  visual baselines for light/dark and accessibility states.

### Ratings

- Consume regenerated client schemas/types; no driver ratings-list UI exists today, so no new
  screen is required. If a ratings list is introduced in this stage or later, it must use
  `limit`/`cursor` and `has_more` exactly like history; never reintroduce page params.

## Tests and gates

- `apps/driver/test/history.test.ts`: cover cursor page parsing (`next_cursor` present/omitted,
  `has_more` true/false, malformed metadata fail-safe), existing row/date/fare parsing, and
  append/dedupe/retry pure helpers.
- Add/update UI/unit tests for load-more loading, non-destructive error/retry, double-submit guard,
  stale response guard, receipt/selection preservation, and empty vs final-page copy.
- Update `design/specs/e2e-contract.md` selectors before implementation; update e2e/mock fixtures
  only if history pagination flows are covered.
- Run `npm run lint`, `npm run test:unit`, `npm run design:parity`, `npm run visual:baselines` (if
  story/UI state changes), `npm run build:apps`, and `npm run api:check`; native Android Maestro
  gates remain Windows-host only per `AGENTS.md` fact 1.

## Acceptance criteria

- No `page`/`per_page`/`total_pages` query or response field is referenced by driver app code or
  tests; history requests use `limit`/`cursor` only and append stable pages with `has_more`.
- Load-more, loading, error/retry, stale response, dedupe, receipt/selection preservation, and
  accessibility/selector gates are covered and green.
- Generated client schema changes are consumed without hand edits; all Expo static/web gates pass.
