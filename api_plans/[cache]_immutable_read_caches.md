---
tag: cache
depends_on: ["routing region registry + region resolution (STATUS.md)", "fare rate cards, region attributes, demand windows (STATUS.md)"]
status: open
---

# Plan: in-process caches for immutable read sets

**Open — nothing below is implemented yet.** This plan adds in-process caches for the
handful of row sets the request path re-reads constantly and that only an operator can
change. It is **decision-complete**: the mechanism, the keys, the invalidation and the
acceptance gates are fixed here so `antagonistic-reviewer` tests choices rather than
discovering gaps.

**Why this is the priority candidate.** A single `POST /api/v1/estimates/price` with no
`vehicle_type` makes **≈24 live DB round-trips** (§1), and only **one** of them
(`CountNearbyDrivers`) is data that must be fresh. Everything else is a row an operator
changes by running `make seed-fares` or `scripts/import-road-network.sh`.

---

## 1. Problem — the measured read amplification

`PlatformHandler.EstimatesPrice` (`internal/handler/platform.go:441-443`) loops the vehicle
classes and calls `FareService.CalculateItineraryEstimate` once per class. Each call re-enters
the whole route + price path, so per class the following are re-read:

| # | Read | Evidence |
| --- | --- | --- |
| 1 | `routing_regions` registry (pickup) | `internal/service/navigation.go:139` → `resolveRegion` `:386` → `NativeNavigationRepo.RegisteredRegions` `internal/repository/navigation_repo.go:688` → `loadRegisteredRegions` `:122-139` (`regionsSQL` `:90-101`) |
| 2 | PostGIS snap (pickup) | `snapInRegion` `navigation_repo.go:236-253` (`snapRegionSQL` `:108-119`) |
| 3 | `routing_regions` registry (dropoff) | `navigation.go:152` → same `:386` |
| 4 | PostGIS snap (dropoff) | as above |
| 5 | `fare_regions` | `FareService.priceRoute` `internal/service/fare.go:188` → `GetFareRegion` `internal/repository/fare_repo.go:52-61` |
| 6 | active `fare_rates` | `fare.go:197` → `GetActiveFareRate` `fare_repo.go:63-81` |
| 7 | `fare_demand_windows` | `fare.go:422` → `ListDemandWindows` `fare_repo.go:103-116` |
| 8 | `routing_regions` default row | `fare.go:410` → `DefaultRegionID` `fare_repo.go:118-129` — **only when `route.RegionID == ""`** (the estimate path) |

Two amplifiers on top of the ×3 class fan-out:

- **The registry is read once per pin, not once per request.** `resolveRegion` re-reads the
  whole table for the pickup and again for the dropoff (`navigation.go:139,152`), and
  `GetItineraryRoute` runs `GetRoute` once per leg. With `DefaultRideMaxStops = 8`
  (`internal/config/config.go:150`) a worst-case itinerary estimate is up to 9 legs × 3
  classes × 2 pins = **54 identical `routing_regions` reads for one request**.
- **The registry is re-sorted per read.** `orderRegionsByProximity` + `bboxCenterDistance`
  (`navigation.go:391,434-447`) re-sort the whole registry on every `resolveRegion`.

Every one of these tables has a write path that is **operator-only**:

- `routing_regions` / `routing_datasources` — `scripts/import-road-network.sh:377-401`
  (`INSERT … ON CONFLICT`); no runtime API writes them.
- `fare_regions` / `fare_rates` — `SeedFaresRegion` (`internal/database/fare_seed.go:118-125`,
  and the effective-dated close at `:157-158`) via `make seed-fares` / `cmd/faretool`.
- `fare_demand_windows` — deliberately no automated writer; `internal/database/fare_seed.go`
  documents the table "stays empty unless windows are authored explicitly by an operator".

There is already precedent for exactly this pattern in the tree: the per-region routing graph
cache with LRU and single-flight (`internal/repository/navigation_repo.go:497-535`,
`evictRegionsLocked` `:576-586`), which `AGENTS.md` fact 5 documents as restart-invalidated.

## 2. Non-goals — what MUST stay uncached

- **Live fleet state.** `CountNearbyDrivers` (`internal/repository/geo_repo.go:142`) and
  `FindNearbyDrivers` / `GetDriverLocation` (`:97-159`). A stale count moves the surge
  multiplier (`internal/service/fare.go:438-449`: 0 drivers → 2.0×, <5 → 1.5×) and therefore a
  **price**; a stale nearby list breaks dispatch. Recompute per request.
- **Ride rows and the state machine.** `FindCurrentRideByRider/Driver`, `FindByID`, track
  points. Caching these invites stale status and lost updates (`[rides]` invariants).
- **Auth.** Nothing to gain: `ValidateAccessToken` is pure JWT with no DB read
  (`internal/service/auth.go:166-183`), and caching sessions would add revocation staleness
  against the "fail closed on revocation" invariant.
- **The PostGIS snap.** Deliberately out (§5) — the SQL snap disappears under the SQLite
  direction, and the native engine already answers the same question in-process via
  `NearestNode`.
- **No new dependency.** Standard library only (`sync`, `sync/atomic`); see §3 D1.
- **No response/status changes.** The `[errors]`/`[rides]` invariants "success paths and status
  codes for *valid* requests never change" hold exactly.

## 3. Design

**D1 = A — plain `atomic.Pointer` snapshots, no cache library.** Immutable-replace snapshots
(`atomic.Pointer[T]`) with an explicit refresh, held behind the existing repository types.
Justification: these are a *handful of entries*, not millions of keys, and the research is
explicit that key-count caches are the wrong shape here — `ristretto`/`bigcache`/`freecache`
model keys with counters and shards that will never fire for N≈3, and each brings failure modes
worse than a `map` rebuilt atomically (`ristretto` may silently drop a `Set`; `bigcache` copies
`[]byte` on every `Get`; `freecache` rejects any entry > 1/1024 of the cache). Rejected:
`otter`/`golang-lru` (overkill + a dependency for a static set), `go-cache` (no eviction at all),
and any Redis-family store (see STATUS.md → Decisions `[cache]`).

**D2 = A — one snapshot per set, keyed exactly as the query is.**
- **Region registry:** one `atomic.Pointer[[]model.RegionRef]` snapshot of the whole table
  (it is tiny — the migration seeds two rows, `internal/database/migrations/013_region_schema.up.sql:37-42`).
  The **derived proximity order is cached with it** — i.e. cache the sorted slice for a pin, or
  at minimum stop re-sorting per `resolveRegion`.
- **Fare card set:** keyed by exactly what the queries key on — `GetFareRegion` by `region_id`;
  `GetActiveFareRate` by `(region_id, vehicle_type, effective window)`; `ListDemandWindows` by
  `region_id`; `DefaultRegionID` as a single value.
- `GetFareRateByID` is documented immutable (`internal/repository/fare_repo.go:83-86`) and is
  safe to hold indefinitely.

**D3 = A — effective-dating is preserved by expiring at the active row's own boundary.** A
cached `GetActiveFareRate` entry stores an expiry of `min(now + maxAge, effective_to)` for the
resolved row — and for a not-yet-effective row, the boundary at which `effective_from` makes it
active. This is the correctness-critical decision of this plan: without it, a card change at its
`effective_from` boundary would be served stale, which is a **money** bug and a direct violation
of the `[fare]` invariant that "a rate change is a new versioned row". The
booked-quote-is-never-re-sampled invariant (`[fare]`, `internal/service/fare.go:277-309`) is
untouched: this plan caches *card lookup*, never the recompute's inputs.

**D4 = A — refresh is explicit and single-flighted.** A miss triggers exactly one load; concurrent
requests wait on it, imitating the existing `graphLoad{done chan struct{}}` single-flight
(`internal/repository/navigation_repo.go:273-278,506-534`) rather than adding
`golang.org/x/sync/singleflight` as a dependency. Other keys are never blocked.

**D5 = A — a bounded max-age as the backstop, and it is observable.** Every cached set carries a
declared max-age; a served entry older than the warning threshold logs once. Failures are **not**
cached (the existing tree is deliberate about this: `navigation_repo.go:402-404` re-attempts an
empty network every call while only datasource *resolution* failures get a timed negative cache,
`internal/repository/datasource.go:185`). Keep that distinction.

## 4. Invalidation

Three explicit hooks, no implicit magic:

1. **On the operator paths that already exist** — after `make seed-fares` / `cmd/faretool`, and
   after an import. The import already requires an API restart (`AGENTS.md` fact 5), so this is
   not a new operational burden.
2. **On the declared max-age** (§3 D5) — the backstop that bounds staleness for a deployment
   that forgets step 1.
3. **Per-entry effective-date expiry** (§3 D3) for rate cards.

**Declared staleness budget: no staler than the restart contract that already exists for the
road graph** (`AGENTS.md` fact 5). That is the ceiling this plan must not exceed, and it is
asserted by gate G2.

## 5. Portability — must survive the Postgres→SQLite direction

All five sets are **plain SQL reads with no PostGIS function** (unlike `FindNearbyPlaces`,
`snapRegionSQL`, or the GIST/GIN-backed queries), and the caches are pure Go. They therefore
survive the unapproved-but-real Postgres→SQLite migration unchanged. The PostGIS snap is
explicitly excluded (§2) because caching it would buy a Postgres-only win that the migration
deletes.

## 6. Acceptance gates

- **G1 — effective-date correctness.** A rate-card change whose `effective_from` has passed takes
  effect within the declared window, driven by a fake clock; and an entry whose `effective_to`
  has passed is never served. *(This is the gate that would catch the money bug.)*
- **G2 — staleness bound.** A cached set is never served older than its declared max-age
  (fake clock), and the log-once warning fires exactly once per stale window.
- **G3 — read amplification collapses.** Query-count assertion on the estimate path, warm vs
  cold: the ~24-round-trip trace in §1 must fall to the live set only (ideally 1 —
  `CountNearbyDrivers`). Without this gate the plan has no measured benefit claim.
- **G4 — live data is still live.** Ordering guarantee/lockstep test that
  `CountNearbyDrivers` is re-queried every request and the surge multiplier follows a changed
  driver count immediately.
- **G5 — nothing else moves.** `make test` and `make lint` green; no status-code, header, or
  response-body change (the `[errors]` invariant); `tests/testutil` mocks move in lockstep with
  the repositories (a mock must be able to return the failures its production counterpart can).

## 7. Verification

```bash
make test            # includes the new gates
make lint            # golangci-lint v2 must stay green
gofmt -w <touched Go files> && go vet ./...
```

Then spawn `antagonistic-reviewer` with the specific landing claim before anything moves to
`STATUS.md` → Landed, per `skills/plan-management/SKILL.md`.
