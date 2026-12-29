import { describe, expect, it } from 'vitest';
import {
  ApiFailure,
  CoreApiClient,
  createMemoryStorage,
  createSessionConditionalCache,
  createSessionStore,
  toApiFailure,
} from '../src/index.js';
import {
  ConditionalResponseError,
  HandlerRiderProfileResponseSchema,
  createMemoryConditionalCache,
  defineOperation,
  type OperationDescriptor,
} from '@ride-hailing/api-client';

function jwt(payload: Record<string, unknown>): string {
  const encode = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode(payload)}.signature`;
}

const tokenA1 = jwt({ sub: 'user-a', role: 'rider', jti: 'a1' });
const tokenA2 = jwt({ sub: 'user-a', role: 'rider', jti: 'a2' });
const tokenB1 = jwt({ sub: 'user-b', role: 'rider', jti: 'b1' });

interface FetchCall {
  readonly url: string;
  readonly method: string;
  readonly authorization: string | null;
  readonly ifNoneMatch: string | null;
  readonly body: unknown;
}

function fakeFetch(
  handler: (call: FetchCall) => Response | Promise<Response>,
): typeof fetch & { readonly calls: FetchCall[] } {
  const calls: FetchCall[] = [];
  const fn = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string'
      ? input
      : input instanceof URL
        ? input.toString()
        : input.url;
    const headers = new Headers(init?.headers);
    const rawBody = init?.body;
    const call: FetchCall = {
      url,
      method: init?.method ?? 'GET',
      authorization: headers.get('Authorization'),
      ifNoneMatch: headers.get('If-None-Match'),
      body: typeof rawBody === 'string' ? JSON.parse(rawBody) as unknown : undefined,
    };
    calls.push(call);
    return handler(call);
  }) as typeof fetch & { readonly calls: FetchCall[] };
  Object.assign(fn, { calls });
  return fn;
}

function jsonResponse(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

function notModified(headers: Record<string, string> = {}): Response {
  return new Response(null, { status: 304, headers });
}

const profileOperation = defineOperation({
  id: 'getRiderMe',
  specOperationId: 'getRider-me',
  method: 'GET',
  path: '/api/v1/rider/me',
  successStatuses: [200],
  errorStatuses: [401, 404],
  auth: true,
  response: HandlerRiderProfileResponseSchema,
});

const historyOperation: OperationDescriptor<unknown> = defineOperation({
  id: 'getRidesHistory',
  specOperationId: 'getRides-history',
  method: 'GET',
  path: '/api/v1/rides/history',
  successStatuses: [200],
  errorStatuses: [401, 422, 500],
  auth: true,
  response: HandlerRiderProfileResponseSchema,
});

describe('session conditional cache', () => {
  it('keys by account + operation + concrete URL/query and clears on sign-out/account switch', async () => {
    const session = createSessionStore(createMemoryStorage());
    const cache = createSessionConditionalCache({ session });
    await session.save({ accessToken: tokenA1, refreshToken: 'refresh-a' });

    expect(cache.scope()).toBe('user:user-a');
    const key = cache.keyFor('getRidesHistory', 'http://api.test/api/v1/rides/history?cursor=a&limit=10');
    expect(key).toBe(JSON.stringify([
      'user:user-a',
      'getRidesHistory',
      'http://api.test/api/v1/rides/history?cursor=a&limit=10',
    ]));
    cache.set(key!, { etag: '"a1"', data: { owner: 'a' } });
    expect(cache.size).toBe(1);
    expect(cache.get(key!)).toMatchObject({ etag: '"a1"' });

    // Rotating tokens for the same account keeps the partition and cached data.
    await session.replaceTokens?.({ accessToken: tokenA2, refreshToken: 'refresh-a2' });
    expect(cache.scope()).toBe('user:user-a');
    expect(cache.size).toBe(1);

    // Switching accounts clears the store and partitions new keys.
    await session.save({ accessToken: tokenB1, refreshToken: 'refresh-b' });
    expect(cache.scope()).toBe('user:user-b');
    expect(cache.size).toBe(0);
    expect(cache.get(key!)).toBeUndefined();
    expect(cache.keyFor('getRidesHistory', 'http://api.test/api/v1/rides/history?cursor=a&limit=10'))
      .not.toBe(key);

    cache.set(cache.keyFor('getRidesHistory', 'url-b')!, { etag: '"b1"', data: { owner: 'b' } });
    expect(cache.size).toBe(1);
    await session.clear();
    expect(cache.scope()).toBeNull();
    expect(cache.size).toBe(0);
    expect(cache.keyFor('getRidesHistory', 'url-b')).toBeNull();
    cache.dispose();
  });

  it('maps malformed conditional cache failures to a retryable public failure', () => {
    const failure = toApiFailure(new ConditionalResponseError());
    expect(failure).toBeInstanceOf(ApiFailure);
    expect(failure).toMatchObject({ status: 500, code: 'INTERNAL', retryable: true });
  });
});

describe('CoreApiClient conditional requests', () => {
  it('attaches If-None-Match per session and maps 304 to the cached parsed payload', async () => {
    const session = createSessionStore(createMemoryStorage());
    await session.save({ accessToken: tokenA1, refreshToken: 'refresh-a1' });
    const cache = createMemoryConditionalCache();
    const fetchFn = fakeFetch((call) => {
      expect(call.authorization).toBe(`Bearer ${tokenA1}`);
      if (call.ifNoneMatch === '"a1"') {
        return notModified({ ETag: '"a1"', 'Cache-Control': 'private, no-cache' });
      }
      expect(call.ifNoneMatch).toBeNull();
      return jsonResponse(200, { rider: { id: 'rider-a' }, version: 1 }, {
        ETag: '"a1"',
        'Cache-Control': 'private, no-cache',
      });
    });
    const client = new CoreApiClient({
      baseUrl: 'http://api.test',
      session,
      conditionalCache: cache,
      fetch: fetchFn as unknown as typeof fetch,
    });

    const first = await client.callConditional(profileOperation);
    expect(first).toMatchObject({
      data: { rider: { id: 'rider-a' }, version: 1 },
      notModified: false,
      status: 200,
      etag: '"a1"',
    });
    const second = await client.callConditional(profileOperation);
    expect(second).toMatchObject({
      data: { rider: { id: 'rider-a' }, version: 1 },
      notModified: true,
      status: 304,
      etag: '"a1"',
    });
    expect(fetchFn.calls).toHaveLength(2);
    expect(fetchFn.calls[1]?.ifNoneMatch).toBe('"a1"');
  });

  it('isolates cached payloads per user and never revalidates after sign-out or account switch', async () => {
    const session = createSessionStore(createMemoryStorage());
    await session.save({ accessToken: tokenA1, refreshToken: 'refresh-a1' });
    const cache = createSessionConditionalCache({ session });
    const fetchFn = fakeFetch((call) => {
      if (call.authorization === `Bearer ${tokenA1}`) {
        if (call.ifNoneMatch === '"a1"') {
          return notModified({ ETag: '"a1"', 'Cache-Control': 'private, no-cache' });
        }
        return jsonResponse(200, { owner: 'a' }, { ETag: '"a1"', 'Cache-Control': 'private, no-cache' });
      }
      if (call.authorization === `Bearer ${tokenB1}`) {
        expect(call.ifNoneMatch).toBeNull();
        return jsonResponse(200, { owner: 'b' }, { ETag: '"b1"', 'Cache-Control': 'private, no-cache' });
      }
      return jsonResponse(401, { error: { code: 'UNAUTHORIZED', message: 'missing token' } });
    });
    const client = new CoreApiClient({
      baseUrl: 'http://api.test',
      session,
      conditionalCache: cache,
      fetch: fetchFn as unknown as typeof fetch,
    });

    expect((await client.callConditional(profileOperation)).data).toEqual({ owner: 'a' });
    const revalidated = await client.callConditional(profileOperation);
    expect(revalidated).toMatchObject({ data: { owner: 'a' }, notModified: true });
    expect(cache.size).toBe(1);

    // Signing out clears retained payloads immediately.
    await session.clear();
    expect(cache.size).toBe(0);

    await session.save({ accessToken: tokenB1, refreshToken: 'refresh-b1' });
    const secondUser = await client.callConditional(profileOperation);
    expect(secondUser).toMatchObject({ data: { owner: 'b' }, notModified: false, etag: '"b1"' });
    expect(fetchFn.calls.at(-1)?.ifNoneMatch).toBeNull();
    expect(fetchFn.calls.at(-1)?.authorization).toBe(`Bearer ${tokenB1}`);

    // Switching back to user A cannot see user B's cached data via a stale key.
    await session.save({ accessToken: tokenA1, refreshToken: 'refresh-a1' });
    expect(cache.size).toBe(0);
    const backToA = await client.callConditional(profileOperation);
    expect(backToA).toMatchObject({ data: { owner: 'a' }, notModified: false });
    expect(fetchFn.calls.at(-1)?.ifNoneMatch).toBeNull();
  });

  it('re-runs the same conditional request after a 401 refresh and resolves a post-retry 304', async () => {
    const session = createSessionStore(createMemoryStorage());
    await session.save({ accessToken: tokenA1, refreshToken: 'refresh-1' });
    let authStep = 0;
    const fetchFn = fakeFetch((call) => {
      if (call.url.endsWith('/api/v1/auth/refresh')) {
        expect(call.method).toBe('POST');
        expect(call.body).toEqual({ refresh_token: 'refresh-1' });
        return jsonResponse(200, {
          access_token: tokenA2,
          refresh_token: 'refresh-2',
        });
      }
      authStep += 1;
      if (authStep === 1) {
        expect(call.ifNoneMatch).toBeNull();
        return jsonResponse(200, { rider: { id: 'rider-a' }, version: 1 }, {
          ETag: '"a1"',
          'Cache-Control': 'private, no-cache',
        });
      }
      if (authStep === 2) {
        expect(call.authorization).toBe(`Bearer ${tokenA1}`);
        expect(call.ifNoneMatch).toBe('"a1"');
        return jsonResponse(401, { error: { code: 'UNAUTHORIZED', message: 'token expired' } });
      }
      expect(call.authorization).toBe(`Bearer ${tokenA2}`);
      expect(call.ifNoneMatch).toBe('"a1"');
      return notModified({ ETag: '"a1"', 'Cache-Control': 'private, no-cache' });
    });
    const client = new CoreApiClient({
      baseUrl: 'http://api.test',
      session,
      fetch: fetchFn as unknown as typeof fetch,
    });

    await client.callConditional(profileOperation);
    const result = await client.callConditional(profileOperation);
    expect(result).toMatchObject({
      data: { rider: { id: 'rider-a' }, version: 1 },
      notModified: true,
      status: 304,
      etag: '"a1"',
    });
    expect(fetchFn.calls.map((call) => `${call.method} ${new URL(call.url).pathname}`)).toEqual([
      'GET /api/v1/rider/me',
      'GET /api/v1/rider/me',
      'POST /api/v1/auth/refresh',
      'GET /api/v1/rider/me',
    ]);
    expect(session.current()).toEqual({ accessToken: tokenA2, refreshToken: 'refresh-2' });
  });

  it('clears the session and cache when the 401 refresh fails, surfacing the original auth failure', async () => {
    const session = createSessionStore(createMemoryStorage());
    await session.save({ accessToken: tokenA1, refreshToken: 'refresh-1' });
    const cache = createSessionConditionalCache({ session });
    let meCalls = 0;
    const fetchFn = fakeFetch((call) => {
      if (call.url.endsWith('/api/v1/auth/refresh')) {
        return jsonResponse(401, { error: { code: 'UNAUTHORIZED', message: 'invalid refresh token' } });
      }
      meCalls += 1;
      if (meCalls === 1) {
        return jsonResponse(200, {}, { ETag: '"a1"', 'Cache-Control': 'private, no-cache' });
      }
      return jsonResponse(401, { error: { code: 'UNAUTHORIZED', message: 'token expired' } });
    });
    const client = new CoreApiClient({
      baseUrl: 'http://api.test',
      session,
      conditionalCache: cache,
      fetch: fetchFn as unknown as typeof fetch,
    });

    await client.callConditional(profileOperation);
    expect(cache.size).toBe(1);
    await expect(client.callConditional(profileOperation)).rejects.toMatchObject({
      status: 401,
      code: 'UNAUTHORIZED',
      message: 'token expired',
    });
    expect(session.current()).toBeNull();
    expect(cache.size).toBe(0);
  });

  it('keys pagination/query variants separately and only revalidates the matching page', async () => {
    const session = createSessionStore(createMemoryStorage());
    await session.save({ accessToken: tokenA1, refreshToken: 'refresh-a1' });
    const fetchFn = fakeFetch((call) => {
      const url = new URL(call.url);
      const cursor = url.searchParams.get('cursor');
      if (call.ifNoneMatch === `"page-${cursor}"`) {
        return notModified({ ETag: `"page-${cursor}"`, 'Cache-Control': 'private, no-cache' });
      }
      expect(call.ifNoneMatch).toBeNull();
      return jsonResponse(200, { page: cursor }, {
        ETag: `"page-${cursor}"`,
        'Cache-Control': 'private, no-cache',
      });
    });
    const client = new CoreApiClient({
      baseUrl: 'http://api.test',
      session,
      fetch: fetchFn as unknown as typeof fetch,
    });

    const pageA = await client.callConditional(historyOperation, { query: { cursor: 'a', limit: 10 } });
    const pageB = await client.callConditional(historyOperation, { query: { cursor: 'b', limit: 10 } });
    expect(pageA).toMatchObject({ data: { page: 'a' }, notModified: false });
    expect(pageB).toMatchObject({ data: { page: 'b' }, notModified: false });
    expect(fetchFn.calls[1]?.ifNoneMatch).toBeNull();

    const pageAAgain = await client.callConditional(historyOperation, { query: { cursor: 'a', limit: 10 } });
    expect(pageAAgain).toMatchObject({ data: { page: 'a' }, notModified: true, status: 304 });
    expect(fetchFn.calls[2]?.ifNoneMatch).toBe('"page-a"');
    expect(new URL(fetchFn.calls[2]!.url).searchParams.get('cursor')).toBe('a');
  });

  it('supports a custom single-flight refresh hook for wrappers that own auth', async () => {
    const session = createSessionStore(createMemoryStorage());
    await session.save({ accessToken: tokenA1, refreshToken: 'refresh-a1' });
    let meCalls = 0;
    let refreshCalls = 0;
    const fetchFn = fakeFetch(() => {
      meCalls += 1;
      if (meCalls === 1) {
        return jsonResponse(200, { owner: 'a' }, { ETag: '"a1"', 'Cache-Control': 'private, no-cache' });
      }
      if (meCalls === 2) {
        return jsonResponse(401, { error: { code: 'UNAUTHORIZED', message: 'token expired' } });
      }
      return notModified({ ETag: '"a1"', 'Cache-Control': 'private, no-cache' });
    });
    const client = new CoreApiClient({
      baseUrl: 'http://api.test',
      session,
      refreshSession: async () => {
        refreshCalls += 1;
        await session.replaceTokens?.({ accessToken: tokenA2, refreshToken: 'refresh-a2' });
        return true;
      },
      fetch: fetchFn as unknown as typeof fetch,
    });

    await client.callConditional(profileOperation);
    const result = await client.callConditional(profileOperation);
    expect(result).toMatchObject({ data: { owner: 'a' }, notModified: true, status: 304 });
    expect(refreshCalls).toBe(1);
    expect(fetchFn.calls.at(-1)?.authorization).toBe(`Bearer ${tokenA2}`);
    expect(fetchFn.calls.at(-1)?.ifNoneMatch).toBe('"a1"');
  });

  it('single-flights concurrent 401s through a custom refresh hook', async () => {
    const session = createSessionStore(createMemoryStorage());
    await session.save({ accessToken: tokenA1, refreshToken: 'refresh-a1' });
    let refreshCalls = 0;
    let retried = false;
    const fetchFn = fakeFetch((call) => {
      if (!retried) {
        return jsonResponse(401, { error: { code: 'UNAUTHORIZED', message: 'token expired' } });
      }
      return jsonResponse(200, { owner: 'a' }, {
        ETag: `"${call.authorization}"`,
        'Cache-Control': 'private, no-cache',
      });
    });
    const client = new CoreApiClient({
      baseUrl: 'http://api.test',
      session,
      refreshSession: async () => {
        refreshCalls += 1;
        await new Promise((resolve) => setTimeout(resolve, 10));
        retried = true;
        await session.replaceTokens?.({ accessToken: tokenA2, refreshToken: 'refresh-a2' });
        return true;
      },
      fetch: fetchFn as unknown as typeof fetch,
    });

    const [first, second] = await Promise.all([
      client.callConditional(profileOperation),
      client.callConditional(profileOperation),
    ]);
    expect(refreshCalls).toBe(1);
    expect(first.data).toEqual({ owner: 'a' });
    expect(second.data).toEqual({ owner: 'a' });
    expect(fetchFn.calls.filter((call) => call.authorization === `Bearer ${tokenA2}`)).toHaveLength(2);
  });

  it('does not resurrect or clear a session that switched during an in-flight refresh', async () => {
    const session = createSessionStore(createMemoryStorage());
    await session.save({ accessToken: tokenA1, refreshToken: 'refresh-a1' });
    let releaseRefresh!: (response: Response) => void;
    const fetchFn = fakeFetch((call) => {
      if (call.url.endsWith('/api/v1/auth/refresh')) {
        return new Promise<Response>((resolve) => {
          releaseRefresh = resolve;
        });
      }
      return jsonResponse(401, { error: { code: 'UNAUTHORIZED', message: 'token expired' } });
    });
    const client = new CoreApiClient({
      baseUrl: 'http://api.test',
      session,
      fetch: fetchFn as unknown as typeof fetch,
    });

    const pendingCall = client.call(profileOperation).catch((error) => error);
    for (let attempt = 0; attempt < 5 && !releaseRefresh; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    expect(releaseRefresh).toBeTypeOf('function');
    await session.save({ accessToken: tokenB1, refreshToken: 'refresh-b1' });
    releaseRefresh(jsonResponse(200, {
      access_token: tokenA2,
      refresh_token: 'refresh-a2',
    }));
    await pendingCall;

    expect(session.current()).toEqual({ accessToken: tokenB1, refreshToken: 'refresh-b1' });
  });
});
