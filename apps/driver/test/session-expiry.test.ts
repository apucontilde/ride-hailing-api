import { describe, expect, it } from 'vitest';
import { createMemoryStorage, createSessionStore } from '@poc/core';
import { driverApi, session } from '../src/api/client';

interface FetchCall {
  readonly url: string;
  readonly method: string;
  readonly authorization: string | null;
  readonly body: unknown;
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function stubDriverFetch(
  handler: (call: FetchCall) => Response | Promise<Response>,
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
    calls.push({
      url,
      method: init?.method ?? 'GET',
      authorization: headers.get('Authorization'),
      body: typeof rawBody === 'string' ? JSON.parse(rawBody) as unknown : undefined,
    });
    return handler(calls[calls.length - 1]!);
  }) as typeof fetch;
  return { calls };
}

describe('driver session expiry handling', () => {
  it('refreshes once on 401, retries with the rotated token, and keeps the session', async () => {
    await session.save({ accessToken: 'old-access', refreshToken: 'old-refresh' });
    let refreshCalls = 0;
    let meCalls = 0;
    const { calls } = stubDriverFetch((call) => {
      if (call.url.endsWith('/api/v1/auth/refresh')) {
        refreshCalls += 1;
        return jsonResponse(200, { access_token: 'new-access', refresh_token: 'new-refresh' });
      }
      if (call.url.endsWith('/api/v1/driver/me')) {
        meCalls += 1;
        if (call.authorization === 'Bearer new-access') {
          return jsonResponse(200, { driver: { first_name: 'Ada', version: 1 } });
        }
        return jsonResponse(401, { error: { code: 'UNAUTHORIZED', message: 'token expired' } });
      }
      throw new Error(`unexpected ${call.url}`);
    });

    const profile = await driverApi.getDriverMe();

    expect(profile).toMatchObject({ driver: { first_name: 'Ada' } });
    expect(refreshCalls).toBe(1);
    expect(meCalls).toBe(2);
    expect(calls.map((call) => call.url)).toEqual([
      expect.stringContaining('/api/v1/driver/me'),
      expect.stringContaining('/api/v1/auth/refresh'),
      expect.stringContaining('/api/v1/driver/me'),
    ]);
    expect(session.current()).toEqual({ accessToken: 'new-access', refreshToken: 'new-refresh' });
  });

  it('clears the session when refresh fails so the app returns to login', async () => {
    await session.save({ accessToken: 'old-access', refreshToken: 'old-refresh' });
    const { calls } = stubDriverFetch((call) => {
      if (call.url.endsWith('/api/v1/auth/refresh')) {
        return jsonResponse(401, { error: { code: 'UNAUTHORIZED', message: 'invalid refresh token' } });
      }
      return jsonResponse(401, { error: { code: 'UNAUTHORIZED', message: 'token expired' } });
    });

    await expect(driverApi.getDriverMe()).rejects.toMatchObject({
      status: 401,
      code: 'UNAUTHORIZED',
    });
    expect(calls.filter((call) => call.url.includes('/auth/refresh'))).toHaveLength(1);
    expect(session.current()).toBeNull();
  });

  it('clears the session when the retried request is still unauthorized', async () => {
    await session.save({ accessToken: 'old-access', refreshToken: 'old-refresh' });
    const { calls } = stubDriverFetch((call) => {
      if (call.url.endsWith('/api/v1/auth/refresh')) {
        return jsonResponse(200, { access_token: 'new-access', refresh_token: 'new-refresh' });
      }
      return jsonResponse(401, { error: { code: 'UNAUTHORIZED', message: 'token expired' } });
    });

    await expect(driverApi.getDriverMe()).rejects.toMatchObject({
      status: 401,
      code: 'UNAUTHORIZED',
    });
    expect(calls.filter((call) => call.url.includes('/auth/refresh'))).toHaveLength(1);
    expect(session.current()).toBeNull();
  });

  it('does not refresh or clear on invalid login credentials (auth=false)', async () => {
    await session.clear();
    const { calls } = stubDriverFetch(() =>
      jsonResponse(401, { error: { code: 'UNAUTHORIZED', message: 'Invalid email or password.' } }),
    );

    await expect(driverApi.login('driver@example.com', 'wrong')).rejects.toMatchObject({
      status: 401,
      code: 'UNAUTHORIZED',
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).not.toContain('/auth/refresh');
  });

  it('suspends refresh during explicit sign-out teardown', async () => {
    await session.save({ accessToken: 'old-access', refreshToken: 'old-refresh' });
    const { calls } = stubDriverFetch((call) => {
      if (call.url.includes('/device-tokens/')) {
        return jsonResponse(401, { error: { code: 'UNAUTHORIZED', message: 'token expired' } });
      }
      return jsonResponse(200, { access_token: 'rotated', refresh_token: 'rotated-refresh' });
    });

    await driverApi.withoutRefresh(async () => {
      await expect(driverApi.unregisterDevice('device-token')).rejects.toMatchObject({ status: 401 });
    });

    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toContain('/device-tokens/device-token');
    expect(session.current()).toEqual({ accessToken: 'old-access', refreshToken: 'old-refresh' });
  });

  it('notifies session subscribers when the session is cleared', async () => {
    const store = createSessionStore(createMemoryStorage());
    await store.save({ accessToken: 'old-access', refreshToken: 'old-refresh' });
    let transitions = 0;
    const off = store.subscribe?.(() => {
      if (store.current() === null) transitions += 1;
    });
    await store.clear();
    off?.();
    expect(transitions).toBe(1);
  });
});
