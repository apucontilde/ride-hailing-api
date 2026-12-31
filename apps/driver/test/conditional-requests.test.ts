import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ApiFailure } from '@poc/core';
import { OPERATIONS } from '@ride-hailing/api-client';
import { conditionalCache, driverApi, session } from '../src/api/client';

function jwt(sub: string): string {
  const encode = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({ sub })}.signature`;
}

const TOKEN_A = jwt('driver-a');
const TOKEN_B = jwt('driver-b');
const TOKEN_A_ROTATED = jwt('driver-a');

interface FetchCall {
  readonly url: string;
  readonly method: string;
  readonly authorization: string | null;
  readonly ifNoneMatch: string | null;
  readonly idempotencyKey: string | null;
  readonly body: unknown;
}

function stubFetch(
  handler: (call: FetchCall) => Response,
): { readonly calls: FetchCall[] } {
  const calls: FetchCall[] = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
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
      idempotencyKey: headers.get('Idempotency-Key'),
      body: typeof rawBody === 'string' ? JSON.parse(rawBody) as unknown : undefined,
    };
    calls.push(call);
    return handler(call);
  }) as typeof fetch;
  return { calls };
}

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

function notModified(headers: Record<string, string> = {}): Response {
  return new Response(null, { status: 304, headers });
}

function cacheHeaders(etag: string): Record<string, string> {
  return { ETag: etag, 'Cache-Control': 'private, no-cache' };
}

const ORIGINAL_FETCH = globalThis.fetch;

beforeEach(async () => {
  conditionalCache.clear();
  await session.clear();
});

afterEach(async () => {
  globalThis.fetch = ORIGINAL_FETCH;
  conditionalCache.clear();
  await session.clear();
});

describe('driver conditional GET facade', () => {
  it('stores the first 200 ETag and maps a 304 refresh to the validated cached profile/earnings', async () => {
    await session.save({ accessToken: TOKEN_A, refreshToken: 'refresh-a' });
    const { calls } = stubFetch((call) => {
      if (call.url.endsWith('/api/v1/driver/me')) {
        if (call.ifNoneMatch === '"profile-1"') {
          return notModified(cacheHeaders('"profile-1"'));
        }
        return json(200, { driver: { first_name: 'Ada', version: 1 } }, cacheHeaders('"profile-1"'));
      }
      if (call.url.endsWith('/api/v1/driver/me/earnings')) {
        if (call.ifNoneMatch === '"earnings-1"') {
          return notModified(cacheHeaders('"earnings-1"'));
        }
        return json(200, {
          earnings: {
            available_cents: 4500,
            pending_cents: 0,
            cash_pending_cents: 0,
            cash_confirmed_cents: 0,
            cash_total_cents: 0,
            withdrawn_cents: 3000,
            lifetime_cents: 10000,
            currency: 'USD',
            month_total_cents: 8100,
            month_trips: 3,
            completed_trips: 4,
            months: [],
          },
        }, cacheHeaders('"earnings-1"'));
      }
      throw new Error(`unexpected ${call.url}`);
    });

    const firstProfile = await driverApi.getDriverMeConditional();
    expect(firstProfile).toMatchObject({
      data: { driver: { first_name: 'Ada', version: 1 } },
      notModified: false,
      status: 200,
      etag: '"profile-1"',
    });
    const secondProfile = await driverApi.getDriverMeConditional();
    expect(secondProfile).toMatchObject({
      data: { driver: { first_name: 'Ada', version: 1 } },
      notModified: true,
      status: 304,
      etag: '"profile-1"',
    });
    expect(calls.map((call) => call.ifNoneMatch)).toEqual([null, '"profile-1"']);

    // Legacy data-only method shares the same validator/cache entry.
    expect(await driverApi.getDriverMe()).toEqual({ driver: { first_name: 'Ada', version: 1 } });
    expect(calls[2]?.ifNoneMatch).toBe('"profile-1"');

    const firstEarnings = await driverApi.getEarningsConditional();
    expect(firstEarnings).toMatchObject({
      data: { earnings: { available_cents: 4500 } },
      notModified: false,
    });
    const secondEarnings = await driverApi.getEarningsConditional();
    expect(secondEarnings).toMatchObject({
      data: { earnings: { available_cents: 4500 } },
      notModified: true,
      status: 304,
    });
    expect(calls[4]?.ifNoneMatch).toBe('"earnings-1"');
  });

  it('replaces cached data when a changed 200 arrives with a new ETag', async () => {
    await session.save({ accessToken: TOKEN_A, refreshToken: 'refresh-a' });
    const { calls } = stubFetch((call) => {
      if (call.url.endsWith('/api/v1/driver/me')) {
        if (call.ifNoneMatch === '"v1"') {
          return json(200, { driver: { first_name: 'Changed', version: 2 } }, cacheHeaders('"v2"'));
        }
        if (call.ifNoneMatch === '"v2"') return notModified(cacheHeaders('"v2"'));
        return json(200, { driver: { first_name: 'Initial', version: 1 } }, cacheHeaders('"v1"'));
      }
      throw new Error(`unexpected ${call.url}`);
    });

    await driverApi.getDriverMeConditional();
    const changed = await driverApi.getDriverMeConditional();
    expect(changed).toMatchObject({
      data: { driver: { first_name: 'Changed', version: 2 } },
      notModified: false,
      etag: '"v2"',
    });
    const revalidated = await driverApi.getDriverMeConditional();
    expect(revalidated).toMatchObject({
      data: { driver: { first_name: 'Changed', version: 2 } },
      notModified: true,
    });
    expect(calls.map((call) => call.ifNoneMatch)).toEqual([null, '"v1"', '"v2"']);
  });

  it('keys history pages by cursor/limit and receipt/ride detail by ride id without cache mix-ups', async () => {
    await session.save({ accessToken: TOKEN_A, refreshToken: 'refresh-a' });
    const { calls } = stubFetch((call) => {
      const url = new URL(call.url);
      if (url.pathname === '/api/v1/driver/rides/history') {
        const cursor = url.searchParams.get('cursor') ?? 'first';
        const limit = url.searchParams.get('limit');
        const etag = `"page-${cursor}-${limit}"`;
        if (call.ifNoneMatch === etag) return notModified(cacheHeaders(etag));
        return json(200, {
          rides: [{ id: `ride-${cursor}`, status: 'completed' }],
          stops: {},
          has_more: cursor === 'first',
          ...(cursor === 'first' ? { next_cursor: 'next-cursor' } : {}),
        }, cacheHeaders(etag));
      }
      if (url.pathname.startsWith('/api/v1/driver/rides/')) {
        const id = url.pathname.split('/').at(-1);
        const etag = `"detail-${id}"`;
        if (call.ifNoneMatch === etag) return notModified(cacheHeaders(etag));
        return json(200, { ride: { id, status: 'completed' } }, cacheHeaders(etag));
      }
      if (url.pathname.endsWith('/receipt')) {
        const id = url.pathname.split('/').at(-2);
        const etag = `"receipt-${id}"`;
        if (call.ifNoneMatch === etag) return notModified(cacheHeaders(etag));
        const total = id === 'ride-1' ? 1000 : 2000;
        return json(200, {
          receipt: {
            breakdown: {
              base_fare_minor: total,
              currency: 'USD',
              discount_minor: 0,
              distance_fare_minor: 0,
              fees_minor: 0,
              grand_total_minor: total,
              lines: [],
              minor_unit_exponent: 2,
              subtotal_minor: total,
              tax_added_minor: 0,
              tax_included_minor: 0,
              tax_minor: 0,
              time_fare_minor: 0,
              tip_minor: 0,
              total_minor: total,
            },
          },
        }, cacheHeaders(etag));
      }
      throw new Error(`unexpected ${call.url}`);
    });

    const firstPage = await driverApi.getDriverHistoryConditional({ limit: 20 });
    expect(firstPage.notModified).toBe(false);
    expect(firstPage.data.rides?.map((ride) => ride.id)).toEqual(['ride-first']);
    const secondPage = await driverApi.getDriverHistoryConditional({ limit: 20 });
    expect(secondPage.notModified).toBe(true);

    const next = await driverApi.getDriverHistoryConditional({ cursor: 'next-cursor', limit: 20 });
    expect(next.notModified).toBe(false);
    expect(next.data.rides?.map((ride) => ride.id)).toEqual(['ride-next-cursor']);
    const nextAgain = await driverApi.getDriverHistoryConditional({ cursor: 'next-cursor', limit: 20 });
    expect(nextAgain.notModified).toBe(true);
    expect(calls.filter((call) => call.url.includes('/history')).map((call) => call.ifNoneMatch))
      .toEqual([null, '"page-first-20"', null, '"page-next-cursor-20"']);

    const detail = await driverApi.getRideByIdConditional('ride-1');
    expect(detail.data.ride?.id).toBe('ride-1');
    const detailAgain = await driverApi.getRideByIdConditional('ride-1');
    expect(detailAgain).toMatchObject({ notModified: true, data: { ride: { id: 'ride-1' } } });

    const receipt1 = await driverApi.getReceiptConditional('ride-1');
    const receipt2 = await driverApi.getReceiptConditional('ride-2');
    expect(receipt1.data.receipt?.breakdown?.grand_total_minor).toBe(1000);
    expect(receipt2.data.receipt?.breakdown?.grand_total_minor).toBe(2000);
    const receipt1Again = await driverApi.getReceiptConditional('ride-1');
    expect(receipt1Again).toMatchObject({ notModified: true });
    expect(receipt1Again.data.receipt?.breakdown?.grand_total_minor).toBe(1000);
  });

  it('clears validators on sign-out, isolates users, keeps same-account token rotation, and never crosses cache entries', async () => {
    const { calls } = stubFetch((call) => {
      if (!call.url.endsWith('/api/v1/driver/me')) throw new Error(`unexpected ${call.url}`);
      if (call.authorization === `Bearer ${TOKEN_A}` || call.authorization === `Bearer ${TOKEN_A_ROTATED}`) {
        if (call.ifNoneMatch === '"profile-a"') return notModified(cacheHeaders('"profile-a"'));
        return json(200, { driver: { first_name: 'A', version: 1 } }, cacheHeaders('"profile-a"'));
      }
      if (call.authorization === `Bearer ${TOKEN_B}`) {
        expect(call.ifNoneMatch).toBeNull();
        return json(200, { driver: { first_name: 'B', version: 1 } }, cacheHeaders('"profile-b"'));
      }
      return json(401, { error: { code: 'UNAUTHORIZED', message: 'missing token' } });
    });

    await session.save({ accessToken: TOKEN_A, refreshToken: 'refresh-a' });
    expect((await driverApi.getDriverMeConditional()).notModified).toBe(false);
    expect(conditionalCache.size).toBe(1);

    // Same account token rotation keeps the partition/validators.
    await session.replaceTokens?.({ accessToken: TOKEN_A_ROTATED, refreshToken: 'refresh-a2' });
    expect(conditionalCache.size).toBe(1);
    expect((await driverApi.getDriverMeConditional()).notModified).toBe(true);
    expect(calls.at(-1)?.ifNoneMatch).toBe('"profile-a"');

    // Signing out clears cache immediately; another user never sends A's validator.
    await session.clear();
    expect(conditionalCache.size).toBe(0);
    await session.save({ accessToken: TOKEN_B, refreshToken: 'refresh-b' });
    const userB = await driverApi.getDriverMeConditional();
    expect(userB).toMatchObject({ data: { driver: { first_name: 'B' } }, notModified: false });
    expect(conditionalCache.size).toBe(1);

    // Direct account switch also clears before any request.
    await session.save({ accessToken: TOKEN_A, refreshToken: 'refresh-a' });
    expect(conditionalCache.size).toBe(0);
    expect((await driverApi.getDriverMeConditional()).notModified).toBe(false);
    expect(calls.at(-1)?.ifNoneMatch).toBeNull();
  });

  it('never sends validators or caches no-store routes, and errors remain retryable', async () => {
    await session.save({ accessToken: TOKEN_A, refreshToken: 'refresh-a' });
    let profileAttempts = 0;
    const from = { lat: 9.93, lng: -84.08 };
    const to = { lat: 9.94, lng: -84.07 };
    const { calls } = stubFetch((call) => {
      const url = new URL(call.url);
      if (url.pathname === '/api/v1/driver/rides/current') {
        expect(call.ifNoneMatch).toBeNull();
        return json(200, { ride: null }, { 'Cache-Control': 'no-store' });
      }
      if (url.pathname === '/api/v1/geo/eta') {
        expect(call.ifNoneMatch).toBeNull();
        return json(200, { eta_seconds: 120 }, { 'Cache-Control': 'no-store' });
      }
      if (url.pathname === '/api/v1/navigation/route') {
        expect(call.ifNoneMatch).toBeNull();
        return json(200, {
          polyline: [from, to],
          total_distance_m: 1000,
          total_duration_s: 90,
          total_ascent_m: 0,
          total_descent_m: 0,
          elevation_aware: false,
          is_estimate: true,
          snapped_waypoints: [
            { raw_lat: from.lat, raw_lng: from.lng },
            { raw_lat: to.lat, raw_lng: to.lng },
          ],
        }, { 'Cache-Control': 'no-store' });
      }
      if (url.pathname === '/api/v1/version') {
        expect(call.ifNoneMatch).toBeNull();
        return json(200, { version: '1.0.0' });
      }
      if (url.pathname === '/api/v1/geo/driver/location') {
        expect(call.ifNoneMatch).toBeNull();
        return json(200, { status: 'ok' });
      }
      if (url.pathname === '/api/v1/driver/me') {
        profileAttempts += 1;
        if (profileAttempts === 1) {
          expect(call.ifNoneMatch).toBeNull();
          return json(500, { error: { code: 'INTERNAL', message: 'profile temporarily unavailable' } });
        }
        expect(call.ifNoneMatch).toBeNull();
        return json(200, { driver: { first_name: 'Recovered', version: 1 } }, cacheHeaders('"recovered"'));
      }
      throw new Error(`unexpected ${call.url}`);
    });

    await driverApi.getCurrentRide();
    await driverApi.getCurrentRide();
    await driverApi.getEta(from, to);
    await driverApi.getRoute(from, to);
    await driverApi.getVersion();
    await driverApi.publishLocation({ lat: 9.93, lng: -84.08 });
    expect(conditionalCache.size).toBe(0);
    expect(calls.every((call) => call.ifNoneMatch === null)).toBe(true);

    const failure = await driverApi.getDriverMeConditional().catch((cause: unknown) => cause);
    expect(failure).toBeInstanceOf(ApiFailure);
    expect(failure).toMatchObject({
      status: 500,
      code: 'INTERNAL',
      message: 'profile temporarily unavailable',
      retryable: true,
    });
    expect(conditionalCache.size).toBe(0);

    const recovered = await driverApi.getDriverMeConditional();
    expect(recovered).toMatchObject({
      data: { driver: { first_name: 'Recovered', version: 1 } },
      notModified: false,
      etag: '"recovered"',
    });
    expect(conditionalCache.size).toBe(1);
  });

  it('keeps payment confirmation off the conditional cache and validates the key before network', async () => {
    await session.save({ accessToken: TOKEN_A, refreshToken: 'refresh-a' });
    const { calls } = stubFetch(() => json(200, {
      ride: {
        id: 'ride-1',
        status: 'completed',
        payment_status: 'paid',
        payment_method_type: 'cash',
        version: 2,
      },
      stops: [],
    }));
    await expect(driverApi.confirmPaymentReceived('ride-1', '   ')).rejects.toThrow(/Idempotency-Key/);
    expect(calls).toHaveLength(0);
    expect(conditionalCache.size).toBe(0);

    // When the generated operation is present, confirmation is a plain POST
    // with the explicit key/optional version and never sends If-None-Match.
    const generated = OPERATIONS as unknown as Record<string, unknown>;
    if (generated.postDriverRidesByIdPaymentReceived) {
      await driverApi.confirmPaymentReceived('ride-1', ' key-1 ', 4);
      expect(calls).toHaveLength(1);
      expect(calls[0]).toMatchObject({
        method: 'POST',
        ifNoneMatch: null,
        idempotencyKey: 'key-1',
        body: { expected_version: 4 },
      });
      expect(calls[0]?.url).toContain('/api/v1/driver/rides/ride-1/payment/received');
      expect(conditionalCache.size).toBe(0);
    }
  });

  it('payment confirmation posts once and never auto-retries a 5xx failure', async () => {
    await session.save({ accessToken: TOKEN_A, refreshToken: 'refresh-a' });
    const { calls } = stubFetch(() =>
      json(500, { error: { code: 'INTERNAL', message: 'confirm failed' } }));
    await expect(driverApi.confirmPaymentReceived('ride-1', 'key-1')).rejects.toMatchObject({
      status: 500,
      message: 'confirm failed',
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      method: 'POST',
      ifNoneMatch: null,
      idempotencyKey: 'key-1',
    });
    expect(conditionalCache.size).toBe(0);
  });

  it('does not turn a 304 with no cached body into invented data', async () => {
    await session.save({ accessToken: TOKEN_A, refreshToken: 'refresh-a' });
    let attempts = 0;
    stubFetch(() => {
      attempts += 1;
      if (attempts === 1) return notModified(cacheHeaders('"ghost"'));
      return json(200, { driver: { first_name: 'Real', version: 1 } }, cacheHeaders('"real"'));
    });

    const result = await driverApi.getDriverMeConditional();
    expect(result).toMatchObject({
      data: { driver: { first_name: 'Real', version: 1 } },
      notModified: false,
      etag: '"real"',
    });
    expect(attempts).toBe(2);
  });
});
