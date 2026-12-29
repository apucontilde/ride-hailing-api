import { describe, expect, it } from 'vitest';
import { createMemoryStorage, createSessionStore } from '@poc/core';
import { RiderApi } from '../src/services/api';

interface FetchCall {
  readonly url: string;
  readonly method: string;
  readonly authorization: string | null;
  readonly ifNoneMatch: string | null;
  readonly body: unknown;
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

const CACHE_HEADERS = { ETag: '"profile-v1"', 'Cache-Control': 'private, no-cache' };

async function signedInSession(token = 'user-a-token') {
  const session = createSessionStore(createMemoryStorage());
  await session.save({ accessToken: token, refreshToken: 'refresh-a' });
  return session;
}

describe('rider conditional GET adoption', () => {
  it('revalidates the rider profile with If-None-Match and keeps the cached body on 304', async () => {
    const session = await signedInSession();
    let version = 1;
    const fetchMock = fakeFetch((call) => {
      expect(call.url).toMatch(/\/api\/v1\/rider\/me$/);
      if (call.ifNoneMatch === '"profile-v1"' && version === 1) {
        return notModified(CACHE_HEADERS);
      }
      if (call.ifNoneMatch === '"profile-v2"') {
        return notModified({ ETag: '"profile-v2"', 'Cache-Control': 'private, no-cache' });
      }
      expect([null, '"profile-v1"']).toContain(call.ifNoneMatch);
      return jsonResponse(
        200,
        {
          user: { email: `rider${version}@example.com`, role: 'rider' },
          rider: { first_name: 'Alex', last_name: 'Rivera', version },
        },
        { ETag: `"profile-v${version}"`, 'Cache-Control': 'private, no-cache' },
      );
    });
    const api = new RiderApi({ session, fetch: fetchMock });

    const first = await api.meResult();
    expect(first).toMatchObject({
      notModified: false,
      status: 200,
      etag: '"profile-v1"',
      data: { rider: { first_name: 'Alex', version: 1 } },
    });
    const second = await api.meResult();
    expect(second).toMatchObject({
      notModified: true,
      status: 304,
      etag: '"profile-v1"',
      data: { rider: { first_name: 'Alex', version: 1 } },
    });
    expect(fetchMock.calls[1]?.ifNoneMatch).toBe('"profile-v1"');

    // A changed server representation returns a new ETag and replaces the cache.
    version = 2;
    const third = await api.meResult();
    expect(third).toMatchObject({
      notModified: false,
      status: 200,
      etag: '"profile-v2"',
      data: { user: { email: 'rider2@example.com' }, rider: { version: 2 } },
    });
    const fourth = await api.meResult();
    expect(fourth).toMatchObject({ notModified: true, status: 304, etag: '"profile-v2"' });
    expect(fetchMock.calls[3]?.ifNoneMatch).toBe('"profile-v2"');
    expect(await api.me()).toEqual({ user: { email: 'rider2@example.com', role: 'rider' }, rider: expect.objectContaining({ version: 2 }) });
  });

  it('keys history and ratings pages by concrete cursor/limit query without mixing pages', async () => {
    const session = await signedInSession();
    const fetchMock = fakeFetch((call) => {
      const url = new URL(call.url);
      if (url.pathname.endsWith('/api/v1/rides/history')) {
        const cursor = url.searchParams.get('cursor') ?? 'first';
        const limit = url.searchParams.get('limit');
        const etag = `"${cursor}-${limit}"`;
        if (call.ifNoneMatch === etag) {
          return notModified({ ETag: etag, 'Cache-Control': 'private, no-cache' });
        }
        expect(call.ifNoneMatch).toBeNull();
        return jsonResponse(
          200,
          {
            rides: [{ id: cursor === 'first' ? 'ride-1' : 'ride-2', status: 'completed' }],
            has_more: cursor === 'first',
            ...(cursor === 'first' ? { next_cursor: 'opaque+cursor/2' } : {}),
            stops: {},
          },
          { ETag: etag, 'Cache-Control': 'private, no-cache' },
        );
      }
      if (url.pathname.endsWith('/api/v1/rider/ratings')) {
        const etag = `"ratings-${url.searchParams.get('limit') ?? ''}"`;
        if (call.ifNoneMatch === etag) {
          return notModified({ ETag: etag, 'Cache-Control': 'private, no-cache' });
        }
        return jsonResponse(
          200,
          { ratings: [], has_more: false },
          { ETag: etag, 'Cache-Control': 'private, no-cache' },
        );
      }
      return jsonResponse(404, { error: { code: 'NOT_FOUND', message: 'unexpected' } });
    });
    const api = new RiderApi({ session, fetch: fetchMock });

    const page1 = await api.rideHistoryResult({ limit: 20 });
    expect(page1.data.next_cursor).toBe('opaque+cursor/2');
    const page2 = await api.rideHistoryResult({ cursor: 'opaque+cursor/2', limit: 20 });
    expect(page2.data.rides?.[0]?.id).toBe('ride-2');
    expect(fetchMock.calls[1]?.ifNoneMatch).toBeNull();

    const page1Again = await api.rideHistoryResult({ limit: 20 });
    expect(page1Again).toMatchObject({
      notModified: true,
      status: 304,
      data: { rides: [{ id: 'ride-1' }], next_cursor: 'opaque+cursor/2', has_more: true },
    });
    expect(fetchMock.calls[2]?.ifNoneMatch).toBe('"first-20"');
    expect(new URL(fetchMock.calls[2]!.url).searchParams.get('cursor')).toBeNull();

    const ratingsFirst = await api.ratingsResult({ limit: 10 });
    expect(ratingsFirst.notModified).toBe(false);
    const ratingsSecond = await api.ratingsResult({ limit: 10 });
    expect(ratingsSecond.notModified).toBe(true);
  });

  it('caches receipts per ride id and never mixes another rider or signed-out session', async () => {
    const session = createSessionStore(createMemoryStorage());
    await session.save({ accessToken: 'token-a', refreshToken: 'refresh-a' });
    const fetchMock = fakeFetch((call) => {
      const url = new URL(call.url);
      const receiptId = url.pathname.includes('/receipt')
        ? url.pathname.split('/')[4]
        : '';
      const etag = `"${call.authorization?.includes('token-a') ? 'a' : 'b'}-${receiptId}"`;
      if (call.ifNoneMatch === etag) {
        return notModified({ ETag: etag, 'Cache-Control': 'private, no-cache' });
      }
      expect(call.ifNoneMatch).toBeNull();
      return jsonResponse(
        200,
        {
          receipt: {
            region_id: receiptId,
            currency: 'USD',
            breakdown: {
              currency: 'USD',
              minor_unit_exponent: 2,
              base_fare_minor: call.authorization?.includes('token-a') ? 100 : 200,
              distance_fare_minor: 0,
              time_fare_minor: 0,
              subtotal_minor: 100,
              tax_minor: 0,
              tax_added_minor: 0,
              tax_included_minor: 0,
              fees_minor: 0,
              discount_minor: 0,
              total_minor: 100,
              tip_minor: 0,
              grand_total_minor: 100,
              lines: [],
            },
          },
        },
        { ETag: etag, 'Cache-Control': 'private, no-cache' },
      );
    });
    const api = new RiderApi({ session, fetch: fetchMock });

    const aReceipt = await api.receiptResult('ride-1');
    expect(aReceipt.notModified).toBe(false);
    expect(aReceipt.data.receipt?.breakdown?.base_fare_minor).toBe(100);
    const aReceiptAgain = await api.receiptResult('ride-1');
    expect(aReceiptAgain).toMatchObject({ notModified: true, status: 304 });
    expect(aReceiptAgain.data.receipt?.breakdown?.base_fare_minor).toBe(100);

    // Different ride id is a different key (no reuse of ride-1's validator).
    const otherRide = await api.receiptResult('ride-2');
    expect(otherRide.notModified).toBe(false);
    expect(fetchMock.calls[2]?.ifNoneMatch).toBeNull();

    // Account switch clears the cache; no stale If-None-Match reaches user B.
    await session.save({ accessToken: 'token-b', refreshToken: 'refresh-b' });
    const bReceipt = await api.receiptResult('ride-1');
    expect(bReceipt.notModified).toBe(false);
    expect(bReceipt.data.receipt?.breakdown?.base_fare_minor).toBe(200);
    expect(fetchMock.calls[3]?.ifNoneMatch).toBeNull();

    // Sign-out clears retained payloads; signing back in must fetch fresh data.
    await session.clear();
    await session.save({ accessToken: 'token-a', refreshToken: 'refresh-a' });
    const freshA = await api.receiptResult('ride-1');
    expect(freshA.notModified).toBe(false);
    expect(fetchMock.calls[4]?.ifNoneMatch).toBeNull();
  });

  it('preserves conditional headers/key across a 401 refresh retry and resolves a post-retry 304', async () => {
    const session = await signedInSession('old-access');
    let meCalls = 0;
    const fetchMock = fakeFetch((call) => {
      if (call.url.endsWith('/api/v1/auth/refresh')) {
        return jsonResponse(200, { access_token: 'new-access', refresh_token: 'new-refresh' });
      }
      if (call.url.endsWith('/api/v1/rider/me')) {
        meCalls += 1;
        if (meCalls === 1) {
          expect(call.ifNoneMatch).toBeNull();
          return jsonResponse(
            200,
            { user: { email: 'rider@example.com', role: 'rider' } },
            CACHE_HEADERS,
          );
        }
        if (meCalls === 2) {
          expect(call.authorization).toBe('Bearer old-access');
          expect(call.ifNoneMatch).toBe('"profile-v1"');
          return jsonResponse(401, { error: { code: 'UNAUTHORIZED', message: 'token expired' } });
        }
        expect(call.authorization).toBe('Bearer new-access');
        expect(call.ifNoneMatch).toBe('"profile-v1"');
        return notModified(CACHE_HEADERS);
      }
      return jsonResponse(404, { error: { code: 'NOT_FOUND', message: 'unexpected' } });
    });
    const api = new RiderApi({ session, fetch: fetchMock });

    const first = await api.meResult();
    expect(first.notModified).toBe(false);
    const second = await api.meResult();
    expect(second).toMatchObject({
      notModified: true,
      status: 304,
      data: { user: { email: 'rider@example.com', role: 'rider' } },
    });
    expect(fetchMock.calls.map((call) => `${call.method} ${new URL(call.url).pathname}`)).toEqual([
      'GET /api/v1/rider/me',
      'GET /api/v1/rider/me',
      'POST /api/v1/auth/refresh',
      'GET /api/v1/rider/me',
    ]);
  });

  it('never caches no-store or error responses and fails closed on an uncached 304', async () => {
    const session = await signedInSession();
    let profileCalls = 0;
    const fetchMock = fakeFetch((call) => {
      if (call.url.endsWith('/api/v1/rider/me')) {
        profileCalls += 1;
        if (profileCalls === 1) {
          // Even with an ETag, no-store must not be retained.
          return jsonResponse(
            200,
            { user: { email: 'rider@example.com', role: 'rider' } },
            { ETag: '"no-store-etag"', 'Cache-Control': 'private, no-store' },
          );
        }
        if (profileCalls === 2) {
          expect(call.ifNoneMatch).toBeNull();
          return jsonResponse(500, { error: { code: 'INTERNAL', message: 'outage' } });
        }
        expect(call.ifNoneMatch).toBeNull();
        return notModified({ ETag: '"never-cached"' });
      }
      return jsonResponse(404, { error: { code: 'NOT_FOUND', message: 'unexpected' } });
    });
    const api = new RiderApi({ session, fetch: fetchMock });

    await api.meResult();
    await expect(api.meResult()).rejects.toMatchObject({ status: 500, code: 'INTERNAL' });
    // No cache exists, so a 304 triggers one unconditional retry; the mock
    // answers 304 again and the client fails closed without inventing data.
    await expect(api.meResult()).rejects.toMatchObject({
      status: 500,
      code: 'INTERNAL',
      retryable: true,
      message: 'The cached response is unavailable. Please try again.',
    });
    expect(fetchMock.calls.filter((call) => call.url.endsWith('/api/v1/rider/me'))).toHaveLength(4);
    expect(fetchMock.calls.at(-2)?.ifNoneMatch).toBeNull();
  });

  it('does not replay under a different account or overwrite a session switched during refresh', async () => {
    const session = await signedInSession('user-a-token');
    let releaseRefresh!: (response: Response) => void;
    const fetchMock = fakeFetch((call) => {
      if (call.url.endsWith('/api/v1/auth/refresh')) {
        return new Promise<Response>((resolve) => {
          releaseRefresh = resolve;
        });
      }
      return jsonResponse(401, { error: { code: 'UNAUTHORIZED', message: 'token expired' } });
    });
    const api = new RiderApi({ session, fetch: fetchMock });
    const pending = api.meResult().catch((error) => error);
    for (let attempt = 0; attempt < 5 && !releaseRefresh; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    expect(releaseRefresh).toBeTypeOf('function');
    await session.save({ accessToken: 'user-b-token', refreshToken: 'refresh-b' });
    releaseRefresh(jsonResponse(200, {
      access_token: 'user-a-token-new',
      refresh_token: 'refresh-a-new',
    }));
    await pending;
    expect(session.current()).toEqual({
      accessToken: 'user-b-token',
      refreshToken: 'refresh-b',
    });
    // The original request was never replayed under the new account.
    expect(fetchMock.calls.filter((call) => call.url.endsWith('/api/v1/rider/me'))).toHaveLength(1);
  });

  it('does not apply conditional caching to no-store realtime routes such as /rides/current', async () => {
    const session = await signedInSession();
    const fetchMock = fakeFetch((call) => {
      expect(call.url).toMatch(/\/api\/v1\/rides\/current$/);
      expect(call.ifNoneMatch).toBeNull();
      return jsonResponse(
        200,
        { ride: null, stops: [] },
        { ETag: '"current-v1"', 'Cache-Control': 'private, no-cache' },
      );
    });
    const api = new RiderApi({ session, fetch: fetchMock });

    await api.currentRide();
    await api.currentRide();
    expect(fetchMock.calls.every((call) => call.ifNoneMatch === null)).toBe(true);
  });
});
