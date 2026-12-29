# @ride-hailing/api-client

Typed client + Zod schemas generated from the repository's own OpenAPI output
(`docs/openapi.json`, produced by `scripts/update-openapi.sh` and reconciled by
`cmd/openapi`). The Go API and its contract are untouched.

## Generation

```bash
npm run api:generate   # regenerate src/generated/* from docs/openapi.json
npm run api:check      # verify checked-in output, hash and contract invariants
```

`scripts/generate.mjs` uses only Node built-ins. It reads the OpenAPI 3.1
document (`docs/openapi.json`), applies **tooling-only** overlays from
`src/generation/overlays.mjs`, and writes:

- `src/generated/schemas.ts` — one Zod schema per canonical PascalCase
  component definition (`HandlerEstimateSchema`, `ModelRideSchema`,
  `FeaturesFeatureStateSchema`, ...), declared in dependency order (cyclic
  components use `z.lazy`). No lower-camel compatibility aliases are emitted.
  Objects use `.catchall(z.unknown())` so additive wire fields (`is_estimate`,
  `legs`, `fare_currency`, future fields) are preserved instead of stripped.
- `src/generated/types.ts` — `z.infer` types named after the canonical schemas
  (`HandlerEstimate`, `ModelRide`, ...), with no convenience domain aliases.
- `src/generated/operations.ts` — `API_PATHS` (used by `@ride-hailing/test-kit`),
  an `OPERATIONS` descriptor per route (method, MSW-style `:param` path,
  success/error statuses, auth flag, request/response schemas) and an
  `ApiClient` class with one typed method per operation. `ApiClientBase`
  substitutes both `:param` and OpenAPI `{param}` segments before fetching.
- `src/generated/manifest.json` — source/overlay hashes, counts and known gaps.

Never hand-edit `src/generated/**`; `api:check` compares byte-for-byte.

## Hand-written surface

- `src/client.ts` — fetch transport, `ApiError`, error-envelope parser and
  `isRetryable` (5xx/429, except `503 PAYMENT_UNAVAILABLE` which is a
  non-retryable configuration gap). `message` is rendered verbatim; never
  replace it with an exception string.
- Conditional GET support (opt-in, never automatic): `ApiClientBase.callConditional`
  (also `call` with `args.conditional`) accepts a `ConditionalCacheStore` and a
  caller-derived key, sends `If-None-Match` from a validated cached entry,
  stores validated `200` payloads with their `ETag`/`Cache-Control` unless
  `no-store`/error, and maps a bodyless `304` to the cached parsed payload
  (`ConditionalResult` has `data`, `notModified`, `status`, `etag`,
  `cacheControl`). A valid 304 never throws `ApiError`; a 304 with no usable
  cached representation first retries unconditionally once for a normal 200,
  then fails closed with `ConditionalResponseError`. `createMemoryConditionalCache`
  is a small in-memory store for standalone callers; generated descriptors are
  unchanged.
  ```ts
  const store = createMemoryConditionalCache();
  const { data, notModified, etag } = await client.callConditional(
    OPERATIONS.getRiderMe,
    { conditional: { store, key: (request) => `rider-me|${request.url}` } },
  );
  ```
  The session-scoped store (account/operation/URL keying, automatic sign-out and
  account-switch clearing, 401 refresh handling) lives in `@poc/core`.
- `src/money.ts` — rides/estimates are **major units**; receipt.breakdown,
  tips, cancellation fees and payment amounts are **integer minor units**
  scaled by the declared currency exponent; driver earnings/withdrawals are
  **integer cents**. Always pass the returned `fare_currency`/`currency` to
  the formatter; never hardcode a symbol.
- `src/ws.ts` — `/ws` message types from `RIDER_API_GUIDE.md` and the
  `eta_seconds === 300` "unknown" helper. Not generated (spec has no schemas).

## Known spec/tooling gaps

Recorded in the manifest (`knownGaps`) and in `src/generation/overlays.mjs`:

1. `cmd/openapi` completes legacy operations through explicit typed
   `contractOverrides` (no synthesized schema-less `200 OK` operation remains;
   the WebSocket 101 upgrade is the only schema-less response).
2. Error responses are missing on some operations; generation injects a
   `default` response using `HandlerErrorResponse` **in memory only**.
3. Money units are not annotated in the spec; documented in code/helpers.
4. WebSocket messages have no schemas; hand-written from the API guide.
5. `{}` properties (`rides`, `place`, `places`, `queue`) become `z.unknown()`.
6. Raw operationIds contain `-`/`ByID`; method names are camelCased and both
   IDs are retained in `OPERATIONS`.

No server route, response shape or Go code was changed to make generation work.
