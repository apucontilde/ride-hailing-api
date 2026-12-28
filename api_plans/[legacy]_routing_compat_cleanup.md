---
tag: legacy
depends_on: []
status: open
---

# API: remove pre-region routing fallback and always-snap opt-in

Covers owner-selected legacy items:
1. pre-region routing path (`NavigationService.legacyRoute`, frozen `GetShortestPath`/unscoped
   legacy graph + weights);
2. `ROUTING_SNAP_RADIUS_M=0` always-snap compatibility opt-in.

## 1. Retire the pre-region unscoped routing path

- Remove `NavigationService.legacyRoute` and the fallback branches in
  `internal/service/navigation.go` that route unscoped when a repo lacks `RegionSource` or the
  region registry is unreadable; require region resolution for every route and define fail-closed
  behavior for registry/read failures (standard 5xx/internal contract — never silently flatten all
  routes to unscoped; preserve route-coverage behavior: uncovered/cross-region → `200 is_estimate`).
- Remove `GetShortestPath` from the active `NavigationRepository` contract or make region-scoped
  routing the only implementation seam; remove `legacyRoute`/unscoped graph state and
  `legacyWeights` from `internal/repository/navigation_repo.go` and the frozen-contract special
  case in `internal/repository/composite_routing_repo.go`; keep pgRouting/native selection and
  elevation fallback behavior intact.
- Migrate mocks/testutil (`tests/testutil/mock_navigation_repo.go`),
  `internal/service/destination_test.go`/dispatch stubs, routing integration/parity tests, route
  contract tests, `scripts/update-openapi`/docs/STATUS invariants (the frozen
  `GetShortestPath` invariant is explicitly superseded by this plan).

## 2. Remove `ROUTING_SNAP_RADIUS_M=0` always-snap opt-in

- `internal/config/config.go`: remove/0-disable the always-snap branch; require a positive snap
  radius (invalid/non-positive boot config fails closed with a clear config error; retain documented
  50000 m default unless product picks a new value). Update `.env.example`, README/AGENTS/guide,
  config tests, `internal/repository/pin_uncovered*`, `snap_radius_test.go`, and integration
  coverage so outside-radius pins always answer `200 is_estimate`.
- Confirm no routing caller/doc still describes `0` as always-snap.

## Acceptance / verification

- No unscoped `legacyRoute`/`GetShortestPath`/legacy graph path remains; routing always resolves
  through region sources, with uncovered/cross-region estimate behavior unchanged and registry
  outages fail closed (5xx).
- `ROUTING_SNAP_RADIUS_M` rejects non-positive values and docs/tests describe only the positive
  coverage gate.
- `go test -count=1 ./...`, `go vet ./...`, `golangci-lint`, routing benchmark/integration tests,
  `api:generate`/`api:check` if contract docs change, Expo relevant gates stay green.
