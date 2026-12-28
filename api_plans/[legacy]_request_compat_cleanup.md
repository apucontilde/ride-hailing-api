---
tag: legacy
depends_on: []
status: open
---

# API: remove request/cancellation legacy compatibility

Covers owner-selected legacy items:
1. legacy `/api/v1/devices` and `/api/v1/devices/:token` route aliases;
2. cancel requests with empty/absent body defaulting to `reason_code: "other"`;
3. `detail` accepted as an alias for `note` in cancel bodies;
4. db-less `cancelRideLegacy` / `ApplyLegacyCancellationSnapshot` harness path.

## 1. Remove device-token route aliases

- Delete `/api/v1/devices` and `/api/v1/devices/:token` routes in `internal/router/router.go`; keep
  only canonical `/api/v1/device-tokens` handlers.
- Migrate all callers to `/device-tokens`: `apps/rider/src/services/pushCore.ts` and any
  driver/test-kit/e2e mock callers (`packages/test-kit/src/msw/resolver.ts`, `e2e/`), update router
  authz/tests (`tests/` device-token tests), `RIDER_API_GUIDE.md`, and OpenAPI/client.
- Legacy `/devices` calls must return the standard unmatched-route 404; no redirect/alias.

## 2. Require an explicit cancel reason (remove default `other`)

- `internal/service/cancellation.go` / `internal/model/cancellation.go`: remove implicit
  `reasonCode == ""` → `other` fallback. Missing/blank `reason_code` on new cancels must fail as a
  `422 VALIDATION_ERROR` with the existing public validation message ("Cancellation reason is
  required" / catalog validation wording) before any mutation, event, or fee assessment.
- Keep idempotent repeat-cancel behavior for already-cancelled rides (validation still applies to
  explicit reason; repeat with no body behavior must be defined consistently with required reason —
  prefer requiring explicit `reason_code` on all cancel requests, including repeats).
- Update both apps to always send an explicit `reason_code` (use `other` in existing minimal cancel
  UI until the cancellation-sheet plan lands; do not rely on server default), generated
  client/OpenAPI request schema requiring `reason_code`, and all tests/docs/examples
  (`tests/cancel_*`, `apps/rider/test/lifecycle.test.ts`, app cancel flows).

## 3. Remove `detail` alias for `note`

- Remove `Detail` from `internal/handler/cancellation.go` `cancelRideRequest`; accept only
  `{reason_code, note}`. Strict body decoding must reject unknown `detail` per the standard
  malformed/validation contract (400/422 as established by strict binding).
- Update OpenAPI/DTO comments (`internal/handler/ride.go`), generated client schema, app request
  builders, `RIDER_API_GUIDE.md`, and contract tests.

## 4. Remove db-less legacy cancellation path

- Remove `legacyCancellationSnapshotRepo`, `cancelRideLegacy`, and the `cancellations == nil`
  production fallback in `internal/service/cancellation.go`; remove the
  `ApplyLegacyCancellationSnapshot` branch in `internal/service/admin.go`.
- Remove `ApplyLegacyCancellationSnapshot` from mocks (`tests/testutil/mock_repos.go`); make
  db-less tests inject a mock `CancellationRepository`/atomic cancel seam or test through the real
  atomic path. Delete legacy-path tests (`TestCancelRideWithReasonValidatesCatalogLegacyPath` etc.)
  and replace with coverage of the production path; ensure admin cancel/status overrides still work
  through the same atomic path.

## Acceptance / verification

- No `/devices` alias, `detail` alias, empty-body default reason, or `cancelRideLegacy` /
  `ApplyLegacyCancellationSnapshot` code remains; OpenAPI/client/apps/tests/docs updated.
- `go test -count=1 ./...`, `go vet ./...`, `golangci-lint` (0), targeted integration tests,
  `npm run api:generate && npm run api:check`, `npm run lint`, `npm run test:unit`, app builds pass.
