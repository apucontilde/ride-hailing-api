# @ride-hailing/api-client

Typed client + Zod schemas generated from the repository's own OpenAPI output
(`docs/swagger.json`, produced by `scripts/update-openapi.sh` and reconciled by
`cmd/openapi`). The Go API and its contract are untouched.

## Generation

```bash
npm run api:generate   # regenerate src/generated/* from docs/swagger.json
npm run api:check      # verify checked-in output, hash and contract invariants
```

`scripts/generate.mjs` uses only Node built-ins. It reads the Swagger 2.0
document, applies **tooling-only** overlays from `src/generation/overlays.mjs`,
and writes:

- `src/generated/schemas.ts` — one Zod schema per definition, declared in
  dependency order (cyclic components use `z.lazy`), plus lower-camel aliases
  (`handlerEstimateSchema`, etc.). Objects use `.catchall(z.unknown())` so
  additive wire fields (`is_estimate`, `legs`, `fare_currency`, future fields)
  are preserved instead of stripped.
- `src/generated/types.ts` — `z.infer` types plus stable domain aliases.
- `src/generated/operations.ts` — `API_PATHS` (used by `@ride-hailing/test-kit`),
  an `OPERATIONS` descriptor per route (method, MSW-style `:param` path,
  success/error statuses, auth flag, request/response schemas) and an
  `ApiClient` class with one typed method per operation. `ApiClientBase`
  substitutes both `:param` and Swagger `{param}` segments before fetching.
- `src/generated/manifest.json` — source/overlay hashes, counts and known gaps.

Never hand-edit `src/generated/**`; `api:check` compares byte-for-byte.

## Hand-written surface

- `src/client.ts` — fetch transport, `ApiError`, error-envelope parser and
  `isRetryable` (5xx/429, except `503 PAYMENT_UNAVAILABLE` which is a
  non-retryable configuration gap). `message` is rendered verbatim; never
  replace it with an exception string.
- `src/money.ts` — rides/estimates/receipts are **major units**, driver
  earnings/withdrawals are **integer cents**. Always pass the returned
  `fare_currency`/`currency` to the formatter; never hardcode a symbol.
- `src/ws.ts` — `/ws` message types from `RIDER_API_GUIDE.md` and the
  `eta_seconds === 300` "unknown" helper. Not generated (spec has no schemas).

## Known spec/tooling gaps

Recorded in the manifest (`knownGaps`) and in `src/generation/overlays.mjs`:

1. `docs/swagger.json` is Swagger 2.0, not OpenAPI 3.x — read directly.
2. `cmd/openapi` synthesizes some operations with `200 OK` and no response
   schema; those methods are typed `unknown` rather than inventing a shape.
3. Error responses are missing on many operations; generation injects a
   `default` response using `handler.ErrorResponse` **in memory only**.
4. Money units are not annotated in the spec; documented in code/helpers.
5. WebSocket messages have no schemas; hand-written from the API guide.
6. `{}` properties (`rides`, `place`, `places`, `queue`) become `z.unknown()`.
7. Raw operationIds contain `-`/`ByID`; method names are camelCased and both
   IDs are retained in `OPERATIONS`.

No server route, response shape or Go code was changed to make generation work.
