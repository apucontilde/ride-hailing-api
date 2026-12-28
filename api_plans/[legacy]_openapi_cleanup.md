---
tag: legacy
depends_on: []
status: open
---

# API: remove OpenAPI filename, namespace, and generated client alias compatibility

Covers owner-selected legacy items:
1. historical `docs/swagger.json` / `docs/swagger.yaml` filenames for OpenAPI 3.1;
2. `cmd/openapi` restoration of legacy short schema namespaces (`handler.`, `model.`, `features.`);
3. generated `@ride-hailing/api-client` lower-camel schema aliases and convenience domain type aliases.

## 1. Rename canonical OpenAPI artifacts

- Rename outputs to OpenAPI-native `docs/openapi.json` and `docs/openapi.yaml`; update
  `cmd/openapi`, `scripts/update-openapi.sh`, `swag init` handoff (use temp output or explicit
  input/output), docs serving route (`internal/router/router.go` `/docs`), `packages/api-client`
  scripts/check-generated, README/AGENTS/RIDER_API_GUIDE/STATUS links, and tests. Delete legacy
  `docs/swagger.*` files; no compatibility symlink unless a documented external tool requires one
  (prefer update all in-repo consumers).
- Keep OpenAPI 3.1 content/reconciliation behavior and `/docs` UI working with the new path.

## 2. Remove legacy schema namespace restoration

- Remove `normalizeDefinitionNamespaces`'s handler/model/features short-name rewrite from
  `cmd/openapi/main.go`; define explicit stable canonical component names from swag output (or
  migrate generator/overlays/consumers to package-qualified names), update all `$ref`s,
  `internal/apicontract/registry_test.go`, overlays/definition patches, generated schema names and
  docs. No dual/legacy schema namespace aliases remain.

## 3. Remove generated client compatibility aliases

- In `packages/api-client/scripts/generate.mjs`: stop emitting historical lower-camel schema
  aliases (`handlerEstimateSchema`, etc.) and convenience domain type aliases; update
  `check-generated.mjs` to reject their reappearance.
- Migrate all consumers across `apps/rider`, `apps/driver`, `packages/*`, tests, stories, and
  test-kit to canonical generated names; regenerate client with `npm run api:generate`.
- Update `packages/api-client/README.md`, README/guide examples, and any import docs.

## Acceptance / verification

- Only `docs/openapi.{json,yaml}` exist and all generators/checks/docs/routes use them; `/docs`
  serves the spec successfully.
- Schema names are single canonical form with no legacy namespace restoration; generated client
  emits no lower-camel/domain compatibility aliases and all consumers compile.
- `go test -count=1 ./...`, `go vet ./...`, `golangci-lint`, `npm run api:generate && npm run
  api:check`, `npm run lint`, `npm run test:unit`, `npm run build:apps` pass.
