import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  ApiClientBase,
  ApiError,
  ConditionalResponseError,
  createMemoryConditionalCache,
  defineOperation,
  type ConditionalCacheEntry,
} from '../src/client.js';

interface FetchCall {
  readonly url: string;
  readonly method: string;
  readonly headers: Headers;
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
    const call: FetchCall = {
      url,
      method: init?.method ?? 'GET',
      headers: new Headers(init?.headers),
    };
    calls.push(call);
    return handler(call);
  }) as typeof fetch & { readonly calls: FetchCall[] };
  Object.assign(fn, { calls });
  return fn;
}

const ProfileSchema = z.object({
  id: z.string(),
  version: z.number(),
});

const profileOperation = defineOperation({
  id: 'getRiderMe',
  specOperationId: 'getRider-me',
  method: 'GET',
  path: '/api/v1/rider/me',
  successStatuses: [200],
  errorStatuses: [401, 500],
  auth: true,
  response: ProfileSchema,
});

const makeOperation = defineOperation({
  id: 'postRiderMe',
  specOperationId: 'postRider-me',
  method: 'POST',
  path: '/api/v1/rider/me',
  successStatuses: [200],
  errorStatuses: [422],
  auth: true,
  response: ProfileSchema,
});

function jsonResponse(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

function notModified(headers: Record<string, string> = {}): Response {
  return new Response(null, { status: 304, headers });
}

describe('conditional GET transport', () => {
  it('stores a validated 200 response and maps a later bodyless 304 to the cached payload', async () => {
    const store = createMemoryConditionalCache();
    const fetchFn = fakeFetch((call) => {
      if (call.headers.get('If-None-Match') === '"v1"') {
        expect(call.url).toBe('http://api.test/api/v1/rider/me');
        return notModified({ ETag: '"v1"', 'Cache-Control': 'private, no-cache' });
      }
      expect(call.headers.has('If-None-Match')).toBe(false);
      return jsonResponse(200, { id: 'rider-1', version: 1 }, {
        ETag: '"v1"',
        'Cache-Control': 'private, no-cache',
      });
    });
    const client = new ApiClientBase({
      baseUrl: 'http://api.test',
      token: 'jwt',
      fetch: fetchFn as unknown as typeof fetch,
    });

    const first = await client.callConditional(profileOperation, {
      conditional: { store, key: 'profile' },
    });
    expect(first).toMatchObject({
      data: { id: 'rider-1', version: 1 },
      notModified: false,
      status: 200,
      etag: '"v1"',
      cacheControl: 'private, no-cache',
    });
    expect(store.get('profile')).toMatchObject({
      etag: '"v1"',
      data: { id: 'rider-1', version: 1 },
    });

    const second = await client.callConditional(profileOperation, {
      conditional: { store, key: 'profile' },
    });
    expect(second).toMatchObject({
      data: { id: 'rider-1', version: 1 },
      notModified: true,
      status: 304,
      etag: '"v1"',
      cacheControl: 'private, no-cache',
    });
    expect(fetchFn.calls).toHaveLength(2);
    expect(fetchFn.calls[1]?.headers.get('If-None-Match')).toBe('"v1"');
    expect(fetchFn.calls[1]?.headers.get('Authorization')).toBe('Bearer jwt');
  });

  it('returns just the parsed data from call() when conditional is opted in', async () => {
    const store = createMemoryConditionalCache();
    const fetchFn = fakeFetch((call) => {
      if (call.headers.get('If-None-Match') === '"v1"') return notModified({ ETag: '"v1"' });
      return jsonResponse(200, { id: 'rider-1', version: 1 }, { ETag: '"v1"', 'Cache-Control': 'no-cache' });
    });
    const client = new ApiClientBase({
      baseUrl: 'http://api.test',
      token: 'jwt',
      fetch: fetchFn as unknown as typeof fetch,
    });

    const first = await client.call(profileOperation, { conditional: { store, key: 'profile' } });
    expect(first).toEqual({ id: 'rider-1', version: 1 });
    const second = await client.call(profileOperation, { conditional: { store, key: 'profile' } });
    expect(second).toEqual({ id: 'rider-1', version: 1 });
    expect(fetchFn.calls[1]?.headers.get('If-None-Match')).toBe('"v1"');
  });

  it('replaces the cache when a changed representation arrives with a new ETag', async () => {
    const store = createMemoryConditionalCache();
    const fetchFn = fakeFetch((call) => {
      if (call.headers.get('If-None-Match') === '"v1"') {
        return jsonResponse(200, { id: 'rider-1', version: 2 }, { ETag: '"v2"', 'Cache-Control': 'private, no-cache' });
      }
      if (call.headers.get('If-None-Match') === '"v2"') {
        return notModified({ ETag: '"v2"', 'Cache-Control': 'private, no-cache' });
      }
      return jsonResponse(200, { id: 'rider-1', version: 1 }, { ETag: '"v1"', 'Cache-Control': 'private, no-cache' });
    });
    const client = new ApiClientBase({
      baseUrl: 'http://api.test',
      token: 'jwt',
      fetch: fetchFn as unknown as typeof fetch,
    });

    await client.callConditional(profileOperation, { conditional: { store, key: 'profile' } });
    const changed = await client.callConditional(profileOperation, { conditional: { store, key: 'profile' } });
    expect(changed).toMatchObject({ data: { id: 'rider-1', version: 2 }, notModified: false, etag: '"v2"' });
    expect(store.get('profile')).toMatchObject({ etag: '"v2"', data: { id: 'rider-1', version: 2 } });

    const revalidated = await client.callConditional(profileOperation, { conditional: { store, key: 'profile' } });
    expect(revalidated).toMatchObject({ data: { id: 'rider-1', version: 2 }, notModified: true, status: 304 });
    expect(fetchFn.calls[2]?.headers.get('If-None-Match')).toBe('"v2"');
  });

  it('updates the stored validator from a 304 response when it carries a new ETag', async () => {
    const store = createMemoryConditionalCache();
    const fetchFn = fakeFetch((call) => {
      if (call.headers.get('If-None-Match') === '"v1"') {
        return notModified({ ETag: '"v1-revalidated"', 'Cache-Control': 'private, no-cache' });
      }
      return jsonResponse(200, { id: 'rider-1', version: 1 }, { ETag: '"v1"', 'Cache-Control': 'private, no-cache' });
    });
    const client = new ApiClientBase({
      baseUrl: 'http://api.test',
      token: 'jwt',
      fetch: fetchFn as unknown as typeof fetch,
    });

    await client.callConditional(profileOperation, { conditional: { store, key: 'profile' } });
    const result = await client.callConditional(profileOperation, { conditional: { store, key: 'profile' } });
    expect(result).toMatchObject({ data: { id: 'rider-1', version: 1 }, notModified: true, etag: '"v1-revalidated"' });
    expect(store.get('profile')?.etag).toBe('"v1-revalidated"');
  });

  it('never caches no-store responses and treats errors as uncacheable without clobbering a valid entry', async () => {
    const store = createMemoryConditionalCache();
    let step = 0;
    const fetchFn = fakeFetch(() => {
      step += 1;
      if (step === 1) {
        return jsonResponse(200, { id: 'rider-1', version: 1 }, { ETag: '"v1"', 'Cache-Control': 'private, no-cache' });
      }
      if (step === 2) {
        return jsonResponse(200, { id: 'rider-1', version: 2 }, { ETag: '"v2"', 'Cache-Control': 'no-store' });
      }
      if (step === 3) {
        return jsonResponse(500, { error: { code: 'INTERNAL', message: 'boom' } }, { ETag: '"err"' });
      }
      if (step === 4) {
        return jsonResponse(200, { id: 'rider-1', version: 3 }, { ETag: '"v3"', 'Cache-Control': 'private, no-cache' });
      }
      return notModified({ ETag: '"v3"', 'Cache-Control': 'private, no-cache' });
    });
    const client = new ApiClientBase({
      baseUrl: 'http://api.test',
      token: 'jwt',
      fetch: fetchFn as unknown as typeof fetch,
    });

    await client.callConditional(profileOperation, { conditional: { store, key: 'profile' } });
    expect(store.get('profile')?.etag).toBe('"v1"');

    // A 200 with no-store replaces the representation but must not remain cached.
    const noStore = await client.callConditional(profileOperation, { conditional: { store, key: 'profile' } });
    expect(noStore).toMatchObject({ data: { id: 'rider-1', version: 2 }, notModified: false });
    expect(store.get('profile')).toBeUndefined();

    // A server error never caches; the next call has no validator to send.
    await expect(client.callConditional(profileOperation, { conditional: { store, key: 'profile' } }))
      .rejects.toMatchObject({ status: 500, code: 'INTERNAL', message: 'boom' });
    expect(fetchFn.calls[2]?.headers.has('If-None-Match')).toBe(false);
    expect(store.get('profile')).toBeUndefined();

    // A cacheable 200 is stored again, and an error afterwards preserves it.
    await client.callConditional(profileOperation, { conditional: { store, key: 'profile' } });
    expect(store.get('profile')?.etag).toBe('"v3"');
    // Make the next reservation come from the cached path; a 304 still resolves.
    const final = await client.callConditional(profileOperation, { conditional: { store, key: 'profile' } });
    expect(final).toMatchObject({ data: { id: 'rider-1', version: 3 }, notModified: true });
  });

  it('preserves an existing entry when an error response arrives with a validator header', async () => {
    const store = createMemoryConditionalCache();
    let step = 0;
    const fetchFn = fakeFetch(() => {
      step += 1;
      if (step === 1) {
        return jsonResponse(200, { id: 'rider-1', version: 1 }, { ETag: '"v1"', 'Cache-Control': 'private, no-cache' });
      }
      if (step === 2) {
        return jsonResponse(401, { error: { code: 'UNAUTHORIZED', message: 'expired' } }, { ETag: '"err"' });
      }
      return notModified({ ETag: '"v1"', 'Cache-Control': 'private, no-cache' });
    });
    const client = new ApiClientBase({
      baseUrl: 'http://api.test',
      token: 'jwt',
      fetch: fetchFn as unknown as typeof fetch,
    });

    await client.callConditional(profileOperation, { conditional: { store, key: 'profile' } });
    await expect(client.callConditional(profileOperation, { conditional: { store, key: 'profile' } }))
      .rejects.toBeInstanceOf(ApiError);
    expect(store.get('profile')).toMatchObject({ etag: '"v1"', data: { id: 'rider-1', version: 1 } });

    const third = await client.callConditional(profileOperation, { conditional: { store, key: 'profile' } });
    expect(third).toMatchObject({ data: { id: 'rider-1', version: 1 }, notModified: true, status: 304 });
    expect(fetchFn.calls[2]?.headers.get('If-None-Match')).toBe('"v1"');
  });

  it('does not cache payloads that fail response validation', async () => {
    const store = createMemoryConditionalCache();
    const fetchFn = fakeFetch(() => jsonResponse(200, { id: 'rider-1', version: 'bad' }, {
      ETag: '"v1"',
      'Cache-Control': 'private, no-cache',
    }));
    const client = new ApiClientBase({
      baseUrl: 'http://api.test',
      token: 'jwt',
      fetch: fetchFn as unknown as typeof fetch,
    });

    await expect(client.callConditional(profileOperation, { conditional: { store, key: 'profile' } }))
      .rejects.toThrow();
    expect(store.get('profile')).toBeUndefined();
  });

  it('fails closed when 304 arrives without any cached representation even after one unconditional retry', async () => {
    const store = createMemoryConditionalCache();
    const fetchFn = fakeFetch(() => notModified({ ETag: '"ghost"', 'Cache-Control': 'private, no-cache' }));
    const client = new ApiClientBase({
      baseUrl: 'http://api.test',
      token: 'jwt',
      fetch: fetchFn as unknown as typeof fetch,
    });

    await expect(client.callConditional(profileOperation, { conditional: { store, key: 'profile' } }))
      .rejects.toBeInstanceOf(ConditionalResponseError);
    expect(fetchFn.calls).toHaveLength(2);
    expect(fetchFn.calls[0]?.headers.has('If-None-Match')).toBe(false);
    expect(fetchFn.calls[1]?.headers.has('If-None-Match')).toBe(false);
    expect(store.get('profile')).toBeUndefined();
  });

  it('falls back to a normal 200 when a cache misses server-side 304 unexpectedly', async () => {
    const store = createMemoryConditionalCache();
    let step = 0;
    const fetchFn = fakeFetch(() => {
      step += 1;
      if (step === 1) return notModified();
      return jsonResponse(200, { id: 'rider-1', version: 9 }, { ETag: '"v9"', 'Cache-Control': 'private, no-cache' });
    });
    const client = new ApiClientBase({
      baseUrl: 'http://api.test',
      token: 'jwt',
      fetch: fetchFn as unknown as typeof fetch,
    });

    const result = await client.callConditional(profileOperation, { conditional: { store, key: 'profile' } });
    expect(result).toMatchObject({ data: { id: 'rider-1', version: 9 }, notModified: false, status: 200, etag: '"v9"' });
    expect(fetchFn.calls).toHaveLength(2);
    expect(fetchFn.calls[1]?.headers.has('If-None-Match')).toBe(false);
    expect(store.get('profile')?.etag).toBe('"v9"');
  });

  it('rejects malformed cached payloads before sending a validator and falls closed if 304 persists', async () => {
    const store = createMemoryConditionalCache();
    const malformed: ConditionalCacheEntry = { etag: '"v1"', data: { id: 'rider-1', version: 'not-a-number' } };
    store.set('profile', malformed);
    const fetchFn = fakeFetch(() => notModified());
    const client = new ApiClientBase({
      baseUrl: 'http://api.test',
      token: 'jwt',
      fetch: fetchFn as unknown as typeof fetch,
    });

    await expect(client.callConditional(profileOperation, { conditional: { store, key: 'profile' } }))
      .rejects.toBeInstanceOf(ConditionalResponseError);
    // The malformed entry is discarded and no validator is sent.
    expect(fetchFn.calls[0]?.headers.has('If-None-Match')).toBe(false);
    expect(store.get('profile')).toBeUndefined();
  });

  it('derives per-query cache keys from the concrete resolved URL', async () => {
    const store = createMemoryConditionalCache();
    const keys: string[] = [];
    const urls: string[] = [];
    const fetchFn = fakeFetch((call) => jsonResponse(200, { id: call.url, version: 1 }, {
      ETag: `"${call.url}"`,
      'Cache-Control': 'private, no-cache',
    }));
    const client = new ApiClientBase({
      baseUrl: 'http://api.test',
      token: 'jwt',
      fetch: fetchFn as unknown as typeof fetch,
    });
    const key = (context: { operationId: string; specOperationId: string; method: string; url: string }) => {
      urls.push(context.url);
      const derived = `${context.operationId}|${context.url}`;
      keys.push(derived);
      return derived;
    };

    await client.callConditional(profileOperation, {
      query: { cursor: 'page-a', limit: 10 },
      conditional: { store, key },
    });
    await client.callConditional(profileOperation, {
      query: { cursor: 'page-b', limit: 10 },
      conditional: { store, key },
    });
    expect(urls).toEqual([
      'http://api.test/api/v1/rider/me?cursor=page-a&limit=10',
      'http://api.test/api/v1/rider/me?cursor=page-b&limit=10',
    ]);
    expect(keys).toEqual([
      `getRiderMe|${urls[0]}`,
      `getRiderMe|${urls[1]}`,
    ]);
    expect(fetchFn.calls[1]?.headers.has('If-None-Match')).toBe(false);
    expect(store.get(keys[0]!)).toBeDefined();
    expect(store.get(keys[1]!)).toBeDefined();

    // A third call for page-a revalidates its own entry only.
    const revalidated = await client.callConditional(profileOperation, {
      query: { cursor: 'page-a', limit: 10 },
      conditional: { store, key },
    });
    expect(revalidated.notModified).toBe(false);
    expect(fetchFn.calls[2]?.headers.get('If-None-Match')).toBe(`"${urls[0]}"`);
  });

  it('rejects conditional caching on non-GET operations without fetching', async () => {
    const store = createMemoryConditionalCache();
    const fetchFn = vi.fn(async () => jsonResponse(200, { id: 'rider-1', version: 1 }));
    const client = new ApiClientBase({
      baseUrl: 'http://api.test',
      token: 'jwt',
      fetch: fetchFn as unknown as typeof fetch,
    });

    await expect(client.callConditional(makeOperation, { conditional: { store, key: 'mutation' } }))
      .rejects.toBeInstanceOf(TypeError);
    await expect(client.call(makeOperation, { conditional: { store, key: 'mutation' } }))
      .rejects.toBeInstanceOf(TypeError);
    expect(fetchFn).not.toHaveBeenCalled();
  });
});
