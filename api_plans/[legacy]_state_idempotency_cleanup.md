---
tag: legacy
depends_on: []
status: open
---

# API: remove state backend aliases and legacy idempotency replay fallback

Covers owner-selected legacy items:
1. `STATE_BACKEND` historical aliases (`shared`, `single`, `single-instance`);
2. idempotency `replayBody` pre-change raw JSON document / `null` empty-sentinel fallback.

## 1. Strict `STATE_BACKEND` values

- `internal/state/state.go`: accept only explicit `memory` and `postgres` (plus documented empty
  default if retained); remove `shared`/`single`/`single-instance` aliases. Invalid values must fail
  startup/config validation rather than silently falling back to memory.
- Update config tests (`internal/config/state_config_test.go`), `.env.example`, `README.md`,
  `AGENTS.md`, `RIDER_API_GUIDE.md`/ops docs, and deployment scripts; document migration for any
  environment still using old values.

## 2. Remove legacy idempotency body fallback

- `internal/middleware/idempotency.go`: remove the raw-JSON-document/`null` sentinel back-compat
  behavior in `replayBody`; require the stored JSON-string shape written by `replayableBody` for
  every content type. Corrupt/legacy-shaped rows (which migration 047 invalidates) must not replay
  silently.
- Update middleware unit/integration tests (`idempotency_test.go`,
  `idempotency_integration_test.go`) and comments to pin only the canonical JSON-string storage
  format; keep replay byte-faithfulness and migration 047 legacy-row rejection contract.

## Acceptance / verification

- Only `memory`/`postgres` accepted for `STATE_BACKEND`; old aliases are covered as rejected config
  or removed from docs/tests; multi-instance Postgres integration remains green.
- No `replayBody` raw-JSON/`null` fallback remains; malformed/legacy stored bodies never replay a
  misleading response, and canonical replay remains byte-faithful through Postgres.
- `go test -count=1 ./...`, `go vet ./...`, `golangci-lint`, targeted integration tests pass.
