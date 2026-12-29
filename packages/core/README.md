# @poc/core

Framework-neutral runtime plumbing shared by the Expo POC apps. This package owns no screens,
no app identity and no design values. It depends only on `@ride-hailing/api-client` (the generated
transport); native storage is an **optional** peer, never a static import.

## API surface

| Area | Exports | Contract |
| --- | --- | --- |
| Platform/storage | `detectPlatform`, `createStorage`, `getDefaultStorage`, `setDefaultStorage`, `createWebStorage`, `createSecureStorage`, `createMemoryStorage`, `registerSecureStore`, `setSecureStoreLoader` | web → `localStorage`; native → `expo-secure-store`; SSR/unknown → memory. Detection uses `navigator.product === 'ReactNative'` / web globals, with no native import. |
| Session | `createSessionStore`, `parseSession`, `serializeSession`, `SessionTokens`, `SessionError`, `SESSION_STORAGE_KEY` | JSON `{accessToken, refreshToken}` under one namespaced key; malformed values are treated as signed out. `tokenProvider()` is sync for the generated client's `config.token`. |
| API errors | `CoreApiClient`, `createCoreApiClient`, `ApiFailure`, `toApiFailure`, `toErrorEnvelope`, `NETWORK_FAILURE_MESSAGE` | Copies only the public `error.code` / `error.message` from `ApiError`; exception text, causes and stacks never reach the UI. Offline errors get a fixed public fallback. `use()` wraps generated methods; `call()` wraps typed descriptors. |
| Conditional cache | `createSessionConditionalCache`, `buildConditionalCacheKey`, `SessionConditionalCache`, `CoreApiClient.callConditional` | Opt-in conditional GETs scoped per authenticated account + operation + concrete URL/query; in-memory only (no disk persistence). Validated body + ETag are stored from cacheable 200s, bodyless 304 resolves the cached payload with `notModified: true`, `no-store`/errors are never cached, and sign-out/account switch clears entries. A 401 triggers one single-flight refresh (`session.replaceTokens` keeps the same account partition) and retries the same conditional headers/key so a post-retry 304 still resolves. |
| Retry | `isRetryable`, `isRetryableStatus`, `isNetworkFailure`, `retryDelay`, `withRetry`, `DEFAULT_RETRY_OPTIONS` | 5xx/429 (and network `TypeError`) retry; 4xx never does. Delay is injectable for tests. |
| WebSocket | `RideSocketService`, `buildWsUrl`, `browserSocketFactory`, typed `RideEventMap` (`ride.offer`, `ride.updated`, `driver.location`, `pong`), `ConnectionStatus` | `/ws` token in `access_token` query (browsers cannot set upgrade headers), fresh token per reconnect, app-level `ping` heartbeat with missed-pong teardown, exponential reconnect backoff. Events are the hand-written types from `@ride-hailing/api-client`'s `ws.ts`. |

```ts
import { createSessionStore, CoreApiClient, RideSocketService } from '@poc/core';

const session = createSessionStore();
await session.ready;
const api = new CoreApiClient({ baseUrl: 'http://localhost:8080', token: session.tokenProvider() });
const socket = new RideSocketService({
  baseUrl: 'http://localhost:8080',
  tokenProvider: session.tokenProvider(),
});
socket.on('ride.updated', (message) => { /* typed message */ });
socket.connect();
```

For REST use `api.use(() => api.api.getNavigationRoute({...}))` or `api.call(OPERATIONS.someOperation, args)`.
Never stringify a thrown error into UI copy; `api.use()` guarantees an `ApiFailure` with the
API's public message.

### Conditional GET adoption

Pass the session store to `CoreApiClient` (its in-memory conditional cache is created per
account automatically) and call supported per-user GETs through `callConditional`:

```ts
const session = createSessionStore();
await session.ready;
const api = new CoreApiClient({ baseUrl: 'http://localhost:8080', session });
const result = await api.callConditional(OPERATIONS.getRiderMe);
result.data;        // parsed payload (fresh 200 or cached 304 representation)
result.notModified; // true when the server answered 304 and cache was reused
```

Use the same call for paginated/detail reads (`getRidesHistory` with `{ query: { cursor, limit } }`,
`getRidesByIdReceipt` with `{ path: { id } }`): keys include the concrete URL/query and ride id,
so pages/rides never collide and entries never cross users. Callers that already own auth refresh
can pass `refreshSession`, or reuse `createSessionConditionalCache` / `buildConditionalCacheKey`
with `ApiClientBase.callConditional`. Never use conditional caching for `no-store` routes
(`GET /rides/current`, auth, geo/ETA/realtime/state).

## Native storage wiring

The web dependency graph contains no native module: `createSecureStorage()` resolves
`expo-secure-store` through a **variable** dynamic import and only after
`detectPlatform()` returns `native`. Metro apps that prefer a static import can inject the module
at boot instead:

```ts
import * as SecureStore from 'expo-secure-store';
import { registerSecureStore } from '@poc/core';

registerSecureStore(SecureStore);
```

`expo-secure-store` is an optional peer dependency, so web-only installs do not need it.

## Honesty invariants

- 4xx is caller-fixable and is never retried; 5xx is an outage and is retryable.
- Route errors never become a client-synthesized polyline in shared code (see `@poc/mapkit`).
- `eta_seconds === 300` remains the API's unknown-ETA sentinel; use the api-client's `hasKnownEta`
  before rendering any ETA.

## Verification

```bash
npm test -w @poc/core        # vitest, once workspace deps are installed
```
