import { describe, expect, it } from 'vitest';
import {
  CoreApiClient,
  createMemoryStorage,
  createSessionStore,
} from '../src/index.js';
import { OPERATIONS } from '@ride-hailing/api-client';

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('CoreApiClient session expiry', () => {
  it('clears the session when a refreshed retry is still 401', async () => {
    const session = createSessionStore(createMemoryStorage());
    await session.save({ accessToken: 'old-access', refreshToken: 'old-refresh' });
    const fetchFn = (async (input: string | URL | Request) => {
      const url = typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
      if (url.endsWith('/api/v1/auth/refresh')) {
        return jsonResponse(200, { access_token: 'new-access', refresh_token: 'new-refresh' });
      }
      return jsonResponse(401, { error: { code: 'UNAUTHORIZED', message: 'token expired' } });
    }) as typeof fetch;

    const client = new CoreApiClient({
      baseUrl: 'http://api.test',
      session,
      fetch: fetchFn,
    });
    await expect(client.call(OPERATIONS.getDriverMe)).rejects.toMatchObject({
      status: 401,
      code: 'UNAUTHORIZED',
    });
    expect(session.current()).toBeNull();
  });

  it('clears the session when refresh fails', async () => {
    const session = createSessionStore(createMemoryStorage());
    await session.save({ accessToken: 'old-access', refreshToken: 'old-refresh' });
    const fetchFn = (async (input: string | URL | Request) => {
      const url = typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
      if (url.endsWith('/api/v1/auth/refresh')) {
        return jsonResponse(401, { error: { code: 'UNAUTHORIZED', message: 'invalid refresh token' } });
      }
      return jsonResponse(401, { error: { code: 'UNAUTHORIZED', message: 'token expired' } });
    }) as typeof fetch;

    const client = new CoreApiClient({
      baseUrl: 'http://api.test',
      session,
      fetch: fetchFn,
    });
    await expect(client.call(OPERATIONS.getDriverMe)).rejects.toMatchObject({
      status: 401,
      code: 'UNAUTHORIZED',
    });
    expect(session.current()).toBeNull();
  });
});
