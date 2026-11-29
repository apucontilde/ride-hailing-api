---
tag: cache
depends_on: []
status: open
---

# Plan: HTTP cache semantics (Cache-Control, validators, conditional requests)

**Open — nothing below is implemented yet.** This plan makes the API's HTTP caching behaviour
*explicit* instead of accidental, and adds conditional-request support where a 304 actually pays
for itself. It is decision-complete.

**Scope boundary:** this plan changes only response **headers** and adds 304 handling. It does
not add any server-side cache — that is `[cache]_immutable_read_caches.md`. Client-side opt-in
is real work and is called out in §3 D6.

---

## 1. Problem — there is no HTTP caching at all

A tree-wide search for `Cache-Control`, `ETag`, `Last-Modified`, `Expires`, `Vary`,
`If-None-Match`, `If-Modified-Since`, `Pragma`, `Age`, `Stale-While-Revalidate` and `304`
across `*.go`/`*.{ts,tsx}`/`*.json`/`*.md` finds **no real usage**. The only matches are incidental
English (a status-code list in a comment at `internal/middleware/idempotency.go:139-141`, and the
`DriverPresenceMaxAgeS` constant at `internal/repository/geo_repo.go:200`). Concretely:

- **Nothing is emitted** — no `c.Header("Cache-Control", …)`, no `c.Header("ETag", …)`, no
  `http.StatusNotModified` anywhere.
- **No success-path choke point.** Errors funnel through one function — `fail()` at
  `internal/handler/respond.go:25-32` (`c.AbortWithStatusJSON`) — but every success handler calls
  `c.JSON(...)` directly(≈60 call sites; e.g. `internal/handler/health.go:27,58`,
  `internal/handler/driver.go:88`, `internal/handler/earnings.go:59`, `internal/handler/geo.go:252`).
  Header injection for successes is therefore either per-handler or a Gin after-response
  middleware; there is no equivalent of `fail()`.
- **CORS hides the headers anyway.** `ExposeHeaders` advertises only `Content-Length`
  (`internal/router/router.go:142`), so a browser client could not read `ETag`/`Cache-Control`
  even if they were added.
- **The 429 path sets headers but no caching directive** — `internal/middleware/ratelimit.go:46-55`
  sets `Retry-After`, `X-RateLimit-Limit`, `X-RateLimit-Remaining: 0` and aborts 429 with the
  standard error envelope.

Absence is not neutral: RFC 9111 §4.2.2 permits **heuristic** freshness when no explicit
expiration is present, and MDN's guidance is to always send explicit `Cache-Control` to remove
the ambiguity. Today the responses carry an `Authorization` header and no `public`/`s-maxage`/
`must-revalidate`, so a *shared* cache must not store them (RFC 9111 §3.5) — but that is an
accident of omission, not a decision.

## 2. Non-goals — what MUST NOT be cached

- **Never `public` on authenticated data.** Every `/api/v1/*` route is behind `authMw`
  (`internal/router/router.go:214,234,247,271,283,288,295,305,311`); RFC 9111 §3.5 and MDN both
  forbid a shared cache storing those without an explicit public signal. Ride, user, driver and
  earnings payloads are personalized and must never be shared.
- **`Vary: Authorization` is NOT a privacy mechanism.** It technically keys the cache by token,
  which destroys hit rate while remaining risky; `private`/`no-store` is the correct tool (MDN
  explicitly prefers `Cache-Control: private` over putting credentials in `Vary`).
- **Do not make errors cacheable.** A cached 4xx/5xx arms the rider app's straight-line fallback
  (see §3 D6 and `AGENTS.md:169-173`).

## 3. Design

**D1 = A — `Cache-Control: no-store` by default, opt-in to anything else.** A single Gin
after-response middleware sets a safe default for every response, so a new handler is
uncacheable-by-omission rather than cacheable-by-accident; handlers that are safe opt in
explicitly. This mirrors how `fail()` funnels errors and gives the domain one place to audit.

**D2 = A — `no-store` is mandatory on the credential and throttle paths.**
`no-store` on all `/auth/*` routes (`internal/router/router.go:201-210`), and `no-store` added
to the 429 in `internal/middleware/ratelimit.go:46-55`. Rationale for the 429: without it the
replayed `X-RateLimit-*` headers would lie, and the middleware keys on client IP
(`ratelimit.go:31`) behind Gin's default proxy trust, so a shared cache must never hold it.

**D3 = A — conditional requests only where the body is big enough to be worth a round-trip.** A
304 costs a full round-trip and saves bytes, not latency (MDN), so validators are opt-in per
route, targeted at the larger per-user payloads:

| Endpoint | Directive | Rationale |
| --- | --- | --- |
| `GET /rides/history`, `GET /driver/rides/history` | `private, no-cache` + `ETag` | up to 50 rides + stops — the largest payloads, and chunks are immutable once a ride ends |
| `GET /rides/:id`, `/receipt`, `GET /driver/rides/:id` | `private, no-cache` + `ETag` | stable until status advances |
| `GET /rider/me`, `GET /driver/me`, `/driver/me/earnings`, `/rider/ratings`, `/driver/ratings` | `private, no-cache` + `ETag` | small; validator only, no freshness claim |

A **strong** `ETag` derived from the response representation plus the row's `updated_at`. Do
**not** send `Last-Modified` where the source has no reliable timestamp; if sent, remember
`If-None-Match` takes precedence over `If-Modified-Since` (RFC 9110 §13.2.2).

**D4 = A — do not enable 304 on state machines or the realtime paths.** Excluded:
`GET /rides/current`, `GET /driver/rides/current`, `/driver/rides/queue`,
`/geo/nearby-drivers`, `/drivers/:id/location`, `/geo/eta`, `/estimates/eta` — these are polled
on a short interval and via WS events (`apps/rider/App.tsx`, `apps/driver/App.tsx`); their whole point
is freshness. They keep the `no-store` default (D1) precisely so a client cannot serve a stale ride
state. (The former Flutter path citations in this section are historical: the tree was hard-deleted
2026-11-28; git history is the archive.)

**D5 = A — CORS must expose what we add.** Add `ETag` and `Cache-Control` to `ExposeHeaders`
(`internal/router/router.go:142`), and set `Vary` correctly — `Vary: Accept-Encoding` once the
compression work lands (`[perf]_response_compression_and_pools.md`), never `Vary: *`.

**D6 = A — client opt-in is part of the plan, and the error asymmetry must not widen.** Both Expo
apps would have to send `If-None-Match` and handle 304 before any of this pays off; that is a
`rider_app_plans/` / `driver_app_plans/` follow-up, noted here so it is not lost. The hard
constraint from `AGENTS.md` (`## Routing endpoint contract`): the rider app draws **no** line on a
route error (`apps/rider/src/features/map/route.ts`), so a validator implementation must never turn
a success into a 4xx, and a 304 must never be produced for a response the client cannot
reconstitute from its cache.

## 4. Portability

Pure transport-layer behaviour: no SQL, no PostGIS, nothing that the Postgres→SQLite migration
touches. Validators are derived from the response representation and a row timestamp that exists
on every store.

## 5. Acceptance gates

- **G1 — 304 works.** A matching `If-None-Match` on an opted-in GET returns `304` with no body
  and the expected headers.
- **G2 — correctness on change.** A changed resource returns `200` with a new `ETag` and the new
  body; a *stale* validator never yields a 304 for changed content.
- **G3 — mandatory directives present.** `/auth/*` responses and the 429 carry `no-store`; a test
  asserts it so a future route cannot silently omit it.
- **G4 — headers are reachable.** `ETag` and `Cache-Control` are visible through CORS
  (`ExposeHeaders`), asserted on a preflight.
- **G5 — no regression for non-conditional traffic.** A request without `If-None-Match` gets a
  byte-identical body and status to today (the `[errors]` invariant "success paths and status
  codes for *valid* requests never change").
- **G6 — rate-limit honesty.** A 429 is not replayable and its `X-RateLimit-*` headers are never
  served from a cache.

## 6. Verification

```bash
make test            # includes the new header/304 gates
make lint            # golangci-lint v2 must stay green
gofmt -w <touched Go files> && go vet ./...

# manual, against a live server
curl -si -H "Authorization: Bearer <token>" localhost:8080/api/v1/rider/me | grep -Ei 'etag|cache-control'
curl -si -H "Authorization: Bearer <token>" -H 'If-None-Match: <etag>' localhost:8080/api/v1/rider/me
curl -si -X POST localhost:8080/api/v1/auth/login | grep -i cache-control   # expect no-store
```

Then spawn `antagonistic-reviewer` with the specific landing claim before anything moves to
`STATUS.md` → Landed, per `skills/plan-management/SKILL.md`.
