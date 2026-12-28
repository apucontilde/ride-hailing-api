import { describe, expect, it } from 'vitest';
import { createMemoryStorage, createSessionStore } from '@poc/core';
import type {
  CallArgs,
  OperationDescriptor,
} from '@ride-hailing/api-client';
import { resetTokenFromResponse } from '../src/features/auth/resetToken';
import { RiderApi } from '../src/services/api';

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

function fakeFetch(
  handler: (call: FetchCall) => Response | Promise<Response>,
): typeof fetch & { readonly calls: FetchCall[] } {
  const calls: FetchCall[] = [];
  const fn = (async (...args: Parameters<typeof fetch>): Promise<Response> => {
    const [input, init] = args;
    const url = typeof input === 'string'
      ? input
      : input instanceof URL
        ? input.toString()
        : input.url;
    const headers = new Headers(init?.headers);
    const rawBody = init?.body;
    const body = typeof rawBody === 'string' ? JSON.parse(rawBody) as unknown : undefined;
    const call: FetchCall = {
      url,
      method: init?.method ?? 'GET',
      authorization: headers.get('Authorization'),
      body,
    };
    calls.push(call);
    return handler(call);
  }) as typeof fetch & { calls: FetchCall[] };
  Object.assign(fn, { calls });
  return fn;
}

describe('forgot-password reset token mapping', () => {
  it('returns a reset token only when the response actually carries one', () => {
    expect(resetTokenFromResponse({ message: 'ok', reset_token: 'reset-123' })).toBe('reset-123');
    expect(resetTokenFromResponse({ message: 'ok', reset_token: '  reset-123  ' })).toBe('reset-123');
    expect(resetTokenFromResponse({ message: 'ok' })).toBeUndefined();
    expect(resetTokenFromResponse({ reset_token: '' })).toBeUndefined();
    expect(resetTokenFromResponse({ reset_token: '   ' })).toBeUndefined();
    expect(resetTokenFromResponse({ reset_token: 42 })).toBeUndefined();
    expect(resetTokenFromResponse(null)).toBeUndefined();
    expect(resetTokenFromResponse('reset-123')).toBeUndefined();
  });
});

describe('rider account API facade', () => {
  it('routes account operations through the generated descriptors', async () => {
    class RecordingApi extends RiderApi {
      readonly calls: Array<{ id: string; args: CallArgs }> = [];
      override async call<T>(operation: OperationDescriptor<T>, args: CallArgs = {}): Promise<T> {
        this.calls.push({ id: operation.id, args });
        return {} as T;
      }
    }
    const api = new RecordingApi();

    await api.register('rider@example.com', '+15550100', 'SecurePass1');
    await api.forgotPassword('rider@example.com');
    await api.resetPassword('reset-token', 'NewPass1');
    await api.refresh('refresh-token');
    await api.logout('refresh-token');

    expect(api.calls.map((call) => call.id)).toEqual([
      'postAuthRegister',
      'postAuthForgotPassword',
      'postAuthResetPassword',
      'postAuthRefresh',
      'postAuthLogout',
    ]);
    expect(api.calls[0]?.args.body).toEqual({
      email: 'rider@example.com',
      phone: '+15550100',
      password: 'SecurePass1',
    });
    expect(api.calls[1]?.args.body).toEqual({ email: 'rider@example.com' });
    expect(api.calls[2]?.args.body).toEqual({
      token: 'reset-token',
      new_password: 'NewPass1',
    });
    expect(api.calls[3]?.args.body).toEqual({ refresh_token: 'refresh-token' });
    expect(api.calls[4]?.args.body).toEqual({ refresh_token: 'refresh-token' });
  });
});

describe('rider API refresh rotation', () => {
  it('shares one refresh across concurrent 401s and retries with the rotated pair', async () => {
    const session = createSessionStore(createMemoryStorage());
    await session.save({ accessToken: 'old-access', refreshToken: 'old-refresh' });
    let refreshCalls = 0;
    let meCalls = 0;

    const fetchMock = fakeFetch(async (call) => {
      if (call.url.endsWith('/api/v1/auth/refresh')) {
        refreshCalls += 1;
        expect(call.method).toBe('POST');
        expect(call.body).toEqual({ refresh_token: 'old-refresh' });
        await new Promise((resolve) => setTimeout(resolve, 10));
        return jsonResponse(200, {
          access_token: 'new-access',
          refresh_token: 'new-refresh',
        });
      }
      if (call.url.endsWith('/api/v1/rider/me')) {
        meCalls += 1;
        if (call.authorization === 'Bearer new-access') {
          return jsonResponse(200, { user: { id: 'u1', role: 'rider' } });
        }
        return jsonResponse(401, {
          error: { code: 'UNAUTHORIZED', message: 'token expired' },
        });
      }
      return jsonResponse(404, { error: { code: 'NOT_FOUND', message: 'unexpected' } });
    });

    const api = new RiderApi({ session, fetch: fetchMock });
    const [first, second] = await Promise.all([api.me(), api.me()]);

    expect(first.user?.role).toBe('rider');
    expect(second.user?.role).toBe('rider');
    expect(refreshCalls).toBe(1);
    expect(meCalls).toBe(4);
    expect(session.current()).toEqual({
      accessToken: 'new-access',
      refreshToken: 'new-refresh',
    });
  });

  it('retries only once when the refreshed request is still unauthorized', async () => {
    const session = createSessionStore(createMemoryStorage());
    await session.save({ accessToken: 'old-access', refreshToken: 'old-refresh' });
    let refreshCalls = 0;
    let meCalls = 0;

    const fetchMock = fakeFetch((call) => {
      if (call.url.endsWith('/api/v1/auth/refresh')) {
        refreshCalls += 1;
        return jsonResponse(200, {
          access_token: 'new-access',
          refresh_token: 'new-refresh',
        });
      }
      if (call.url.endsWith('/api/v1/rider/me')) {
        meCalls += 1;
        return jsonResponse(401, {
          error: { code: 'UNAUTHORIZED', message: 'token expired' },
        });
      }
      return jsonResponse(404, { error: { code: 'NOT_FOUND', message: 'unexpected' } });
    });

    const api = new RiderApi({ session, fetch: fetchMock });
    await expect(api.me()).rejects.toMatchObject({ status: 401, code: 'UNAUTHORIZED' });
    expect(refreshCalls).toBe(1);
    expect(meCalls).toBe(2);
  });

  it('clears the session when refresh fails and does not loop', async () => {
    const session = createSessionStore(createMemoryStorage());
    await session.save({ accessToken: 'old-access', refreshToken: 'old-refresh' });
    let refreshCalls = 0;

    const fetchMock = fakeFetch((call) => {
      if (call.url.endsWith('/api/v1/auth/refresh')) {
        refreshCalls += 1;
        return jsonResponse(401, {
          error: { code: 'UNAUTHORIZED', message: 'invalid refresh token' },
        });
      }
      return jsonResponse(401, {
        error: { code: 'UNAUTHORIZED', message: 'token expired' },
      });
    });

    const api = new RiderApi({ session, fetch: fetchMock });
    await expect(api.me()).rejects.toMatchObject({ status: 401, code: 'UNAUTHORIZED' });
    expect(refreshCalls).toBe(1);
    expect(session.current()).toBeNull();
  });

  it('clears the session when refresh returns no rotated tokens', async () => {
    const session = createSessionStore(createMemoryStorage());
    await session.save({ accessToken: 'old-access', refreshToken: 'old-refresh' });
    let refreshCalls = 0;

    const fetchMock = fakeFetch((call) => {
      if (call.url.endsWith('/api/v1/auth/refresh')) {
        refreshCalls += 1;
        return jsonResponse(200, { message: 'missing tokens' });
      }
      return jsonResponse(401, {
        error: { code: 'UNAUTHORIZED', message: 'token expired' },
      });
    });

    const api = new RiderApi({ session, fetch: fetchMock });
    await expect(api.me()).rejects.toMatchObject({ status: 401, code: 'UNAUTHORIZED' });
    expect(refreshCalls).toBe(1);
    expect(session.current()).toBeNull();
  });

  it('never refreshes the refresh call itself', async () => {
    const session = createSessionStore(createMemoryStorage());
    await session.save({ accessToken: 'old-access', refreshToken: 'old-refresh' });
    const fetchMock = fakeFetch(() => jsonResponse(401, {
      error: { code: 'UNAUTHORIZED', message: 'invalid refresh token' },
    }));

    const api = new RiderApi({ session, fetch: fetchMock });
    await expect(api.refresh('old-refresh')).rejects.toMatchObject({
      status: 401,
      code: 'UNAUTHORIZED',
    });
    expect(fetchMock.calls).toHaveLength(1);
    expect(fetchMock.calls[0]?.url).toContain('/api/v1/auth/refresh');
  });
});
