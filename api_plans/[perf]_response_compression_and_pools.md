---
tag: perf
depends_on: []
status: open
---

# Plan: response compression, HTTP/2, and connection-pool sizing

**Open — nothing below is implemented yet.** These are the wins that are *cheaper than any
cache*: they reduce bytes and connection cost on the existing responses rather than avoiding
work. This plan is decision-complete, but **it is the lowest-priority of the `[cache]`/`[perf]`
trio and is droppable** if the byte-level work is judged out of scope — it is not caching, and
nothing in `[cache]_immutable_read_caches.md` or `[cache]_http_cache_semantics.md` depends on it.

---

## 1. Problem

Three independent, measured gaps:

1. **No compression.** `go.mod` has no `gin-contrib/gzip` and `internal/router/router.go`'s
   middleware chain (`:134-193`) has no compression middleware. The largest response in the API
   is the navigation polyline — a long list of `PolylinePoint`s
   (`internal/handler/responses.go:238-260`) — and it is sent uncompressed.
2. **No HTTP/2.** The server is started with `r.Run(addr)` (`cmd/server/main.go:88`), which is
   cleartext HTTP/1.1. Go only enables HTTP/2 automatically over TLS ("Server and DefaultTransport
   automatically enable HTTP/2 support when using HTTPS"); cleartext needs
   `Protocols.SetUnencryptedHTTP2(true)` or an `h2c` handler. There is no TLS terminator and no
   proxy tier today (`docker-compose.yml`, `Makefile` and `scripts/` contain no nginx/proxy), so
   the Flutter clients' parallel requests get no multiplexing. Note the WebSocket path
   (`/ws`, `internal/router/router.go:332`) is an HTTP/1.1 upgrade via `gorilla/websocket` and is
   unaffected either way.
3. **Pool sizing is a single global number.** `internal/database/postgres.go:14-22` sets
   `SetMaxOpenConns(25)`, `SetMaxIdleConns(10)`, `SetConnMaxLifetime(5m)`. Separately, **every
   city datasource gets its own pool** capped by `ROUTING_DATASOURCE_MAX_CONNS`
   (`internal/config/config.go:329`, default 10, applied when a datasource pool is built), so N
   cities can sum to far more connections than the main pool — against one Postgres
   `max_connections`.

## 2. Design

**D1 = A — gzip via `gin-contrib/gzip`, and no brotli/zstd for now.**
`gzip.Gzip(gzip.WithMinLength(2048))` on the chain. `WithMinLength` is the library's own
recommended default: below it the framing overhead can exceed the saving, and all the small
JSON envelopes here stay untouched. Brotli/zstd would need another dependency for a marginal
gain on JSON; revisit only if the polyline payload proves large enough to matter.
**Premise correction worth recording:** `gin-contrib/etag` **does not exist** (the GitHub repo
and pkg.go.dev both 404; the org has `cache`, `gzip`, `cors`, `sessions`, …). Any ETag work is
this repo's own code, and lives in `[cache]_http_cache_semantics.md`, not here.

**D2 = A — compression must not break cache correctness.** Emit `Vary: Accept-Encoding` whenever
compression is in play, so a shared cache cannot serve a compressed body to a client that did
not ask for it. `gin-contrib/gzip`'s README does not document `Vary` handling, so this is
asserted by a gate rather than assumed. This is the one genuine interaction between this plan
and `[cache]_http_cache_semantics.md`, and it is why the two are being written together.

**D3 = B — HTTP/2 is deferred to TLS, not h2c.** Cleartext h2c stays behind a future TLS
terminator: adding `h2c` alone buys multiplexing but leaves a second, less-tested transport path
and does not help the local dev loop. Decision: **do not** enable h2c now; make the decision
again when a TLS terminator exists. Recorded so the option is not silently re-litigated.

**D4 = A — size the pools from the box, and keep the *aggregate* in view.** The standard
guidance is that a small pool *saturated with waiters* beats a large pool (`connections ≈
cores × 2 + effective_spindle_count`, PostgreSQL wiki; HikariCP makes the same argument — "you
want a small pool, saturated with threads waiting for connections", and 100 connections is
already overkill for 10k users). On a 2–4 core SSD box that is ≈4–9 active connections, so
**today's 25 is generous but defensible**: the decision is to *measure before changing it*, and
if it moves, it moves **down**. The non-negotiable part is the aggregate: the main pool plus
`N × ROUTING_DATASOURCE_MAX_CONNS` must stay under the server's `max_connections` with headroom,
and that sum is what the plan documents.

## 3. Portability

All three are transport/connection-level. Nothing here reads SQL, and nothing is PostGIS- or
Postgres-specific except the pool arithmetic in D4, which is a client-side number. The
Postgres→SQLite direction does not invalidate any of it — though under SQLite the pool guidance
inverts toward "bound the pool explicitly" (WAL allows one writer), which is noted in D4's
rationale rather than re-planned here.

## 4. Acceptance gates

- **G1 — compression applies where it should.** Polyline (`GET /api/v1/navigation/route`) and
  other responses above the threshold come back gzip-encoded when `Accept-Encoding: gzip` is
  sent; a below-threshold response is sent uncompressed.
- **G2 — `Vary` is correct.** `Vary: Accept-Encoding` is present on compressible responses, and
  a client without `Accept-Encoding: gzip` never receives a compressed body (asserted explicitly,
  because the library's behaviour is not documented).
- **G3 — no payload change.** Decompressed bytes are byte-identical to the uncompressed
  response; no status/header regressions for clients that do not negotiate compression (the
  `[errors]` invariant).
- **G4 — pool arithmetic is documented and asserted.** A test or check pins
  `main_max_open + (datasources × ROUTING_DATASOURCE_MAX_CONNS) <= budget`, so adding a city
  cannot silently exhaust Postgres connections.
- **G5 — `make test` and `make lint` green**, and `go.mod` gains exactly one dependency
  (`gin-contrib/gzip`) if and only if it already exists in the module graph; otherwise the
  decision must be re-confirmed before adding it.

## 5. Verification

```bash
make test
make lint
gofmt -w <touched Go files> && go vet ./...

# manual: confirm compression + Vary on the largest payload
curl -si -H "Accept-Encoding: gzip" -H "Authorization: Bearer <token>" \
  "localhost:8080/api/v1/navigation/route?from_lat=9.93&from_lng=-84.08&to_lat=9.94&to_lng=-84.07" \
  | grep -Ei 'content-encoding|vary'
```

Then spawn `antagonistic-reviewer` with the specific landing claim before anything moves to
`STATUS.md` → Landed, per `skills/plan-management/SKILL.md`.
