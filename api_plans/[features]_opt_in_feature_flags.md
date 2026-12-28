---
tag: features
status: open
depends_on: ["landed [errors] HTTP contract (api_plans/STATUS.md)"]
---

# API: Shared opt-in feature flags (tips + pgRouting)

> This plan owns the shared env/`region_features`/`/api/v1/version` flag layer and tips gating.
> The pgRouting engine-selection work that consumes it is tracked separately in
> `01_[routing]_pgrouting_opt_in.md`.

## Goal

Give unused/pre-release capabilities a shared, default-off opt-in mechanism that supports a global
kill switch, per-region overrides, and app capability discovery. This implements the settled
decisions for **tips** (`POST /api/v1/rides/:id/tip`) and **pgRouting** (currently a global
`ROUTING_ENGINE=pgrouting` opt-in). It is a logical follow-up to the payment cleanup chain
(`04_[payments]_payment_cleanup_rollout.md`).

No external feature-flag service is introduced: use the existing env config + Postgres.

## Decisions

- Both features default **off**:
  - `FEATURE_TIPS_ENABLED=false`
  - `FEATURE_PGROUTING_ENABLED=false` (replaces the special-case `ROUTING_ENGINE=pgrouting` global
    opt-in; `native` is the default engine and remains the fallback forever).
- Per-region overrides live in one small `region_features` table keyed by `routing_regions.region_id`
  (region IDs are text; `fare_regions` shares the same ID namespace):
  - `region_id TEXT NOT NULL REFERENCES routing_regions(region_id) ON DELETE CASCADE`
  - `feature_key TEXT NOT NULL` (`tips`, `pgrouting`)
  - `enabled BOOLEAN NOT NULL`
  - `updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`
  - `PRIMARY KEY (region_id, feature_key)`
- Resolution order: a `region_features` row overrides the global env default for that region
  (`true` enables, `false` disables); when no row exists, the global env default applies.
  Unknown/empty region falls back to the global default. The env flag is therefore the global
  default/kill-switch for regions without an explicit override; ops can set an override row to
  `false` to disable a region even when the global default is `true`.
- `GET /api/v1/version` stays public and additive: return a `features` object from the same resolver
  (global defaults plus any region overrides), e.g.
  `{"features":{"tips":{"enabled":false,"regions":{"cr-sj":true}},"pgrouting":{"enabled":false,...}}}`.
  Apps hide tip UI from this response; no hand-coded feature constants in screens.
- When disabled:
  - `POST /rides/:id/tip` behaves as unavailable (`404 NOT_FOUND`; no write/charge path runs).
  - pgRouting is not selected for that region; native A* handles it. Missing pgRouting extension or a
    disabled flag silently/degraded-by-log falls back to native, never crashing boot.
- Rider/driver apps: only the rider tip UI depends on the capability today; add a capability check
  to the `[tips]_rider_tips.md` implementation plan before exposing the tip entry point.

## Implementation

1. **Config**: add typed `Features`/`FeatureFlags` section in `internal/config` with env parsing for
   `FEATURE_TIPS_ENABLED` and `FEATURE_PGROUTING_ENABLED` (default false, fail-closed parse: garbage
   means off; record in `config.Load` and tests).
2. **Schema + repository**: add the next append-only migration for `region_features`; add a
   read-through `FeatureFlagResolver` (`IsEnabled(feature, regionID)`) with a small query/cache
   policy consistent with existing immutable/write-by-operator config. Seed no enabled rows by
   default.
3. **Version endpoint/DTO**: extend `handler.VersionResponse` and `PlatformHandler.Version` with the
   additive `features` object; update `docs/swagger` + generated client overlays as part of the
   contract sync and document it in `RIDER_API_GUIDE.md`.
4. **Tips guard**: compose the flag resolver into the tip handler/router setup; when
   `tips` is disabled for the ride's region (or global default), answer `404 NOT_FOUND` before
   any write. Keep existing accounting semantics unchanged when enabled (stage 03's `201`/`200`).
5. **pgRouting consumer**: the region-aware engine selection, extension availability check, and
   migration of existing `ROUTING_ENGINE=pgrouting` tests/docs are implemented in
   `01_[routing]_pgrouting_opt_in.md`. This plan supplies the shared resolver/table and the
   `features.pgrouting` version payload entry.
6. **Tests**: config default/parse tests; `region_features` repository resolution (override true,
   override false, absent fallback); `/version` features payload; tips disabled no-write + enabled
   normal path; pgRouting resolver/capability tests (engine selection tests live in the routing
   stage).

## Acceptance criteria

- No feature is active by default; the precedence is fixed and tested: region override wins over
  the global env default for that region, and absent override uses the global default. Operators can
  disable a region by setting its override row `false`; removing overrides restores the env default.
- `FEATURE_TIPS_ENABLED=false` and `FEATURE_PGROUTING_ENABLED=false` are the shipped defaults.
- Shared `region_features` table is the only per-region flag storage; no Redis/LaunchDarkly/etc.
- `GET /api/v1/version` exposes enough for the rider app to hide tips without hardcoding.
- pgRouting stays opt-in, never breaks boot when the extension is absent, and native remains the
  default and fallback.

## Verification

```bash
gofmt -w internal tests && go vet ./...
go test -count=1 ./...
make test-integration
make lint
npm run api:generate && npm run api:check
```
