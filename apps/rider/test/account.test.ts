import { describe, expect, it } from 'vitest';
import { createMemoryStorage, createSessionStore } from '@poc/core';
import type {
  CallArgs,
  OperationDescriptor,
} from '@ride-hailing/api-client';
import { resetTokenFromResponse } from '../src/features/auth/resetToken';
import { parseSocialProviders, socialProviderLabel } from '../src/features/auth/social';
import { verificationSuccessMessage } from '../src/features/profile/verification';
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
    await api.verifyEmail('123456');
    await api.verifyPhone('654321');
    await api.socialLogin('google', 'provider-token');

    expect(api.calls.map((call) => call.id)).toEqual([
      'postAuthRegister',
      'postAuthForgotPassword',
      'postAuthResetPassword',
      'postAuthRefresh',
      'postAuthLogout',
      'postAuthVerifyEmail',
      'postAuthVerifyPhone',
      'postAuthSocial',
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
    expect(api.calls[5]?.args.body).toEqual({ code: '123456' });
    expect(api.calls[6]?.args.body).toEqual({ code: '654321' });
    expect(api.calls[7]?.args.body).toEqual({
      provider: 'google',
      token: 'provider-token',
    });
  });
});

describe('social provider availability config', () => {
  it('parses only explicitly configured providers with normalized names', () => {
    expect(parseSocialProviders(undefined)).toEqual([]);
    expect(parseSocialProviders('')).toEqual([]);
    expect(parseSocialProviders('  ,  ')).toEqual([]);
    expect(parseSocialProviders(' Google, apple-id , google, , DEV ')).toEqual([
      'google',
      'apple-id',
      'dev',
    ]);
  });

  it('labels configured providers without inventing unconfigured ones', () => {
    expect(socialProviderLabel('google')).toBe('Google');
    expect(socialProviderLabel('apple-id')).toBe('Apple');
    expect(socialProviderLabel('dev')).toBe('Dev');
    expect(socialProviderLabel('custom')).toBe('Custom');
    expect(socialProviderLabel(' ')).toBe('');
  });
});

describe('verification response mapping', () => {
  it('renders the API confirmation verbatim with a 200-only fallback', () => {
    expect(verificationSuccessMessage({ message: 'email verified' }, 'email'))
      .toBe('email verified');
    expect(verificationSuccessMessage({ message: '  phone verified  ' }, 'phone'))
      .toBe('phone verified');
    expect(verificationSuccessMessage({}, 'phone')).toBe('phone verified');
    expect(verificationSuccessMessage(undefined, 'email')).toBe('email verified');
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
    expect(session.current()).toBeNull();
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

  it('never refreshes a 401 logout or rotates tokens during sign-out teardown', async () => {
    const session = createSessionStore(createMemoryStorage());
    await session.save({ accessToken: 'old-access', refreshToken: 'old-refresh' });
    const fetchMock = fakeFetch((call) => {
      if (call.url.endsWith('/api/v1/auth/logout')) {
        return jsonResponse(401, {
          error: { code: 'UNAUTHORIZED', message: 'token expired' },
        });
      }
      if (call.url.includes('/api/v1/device-tokens/')) {
        return jsonResponse(401, {
          error: { code: 'UNAUTHORIZED', message: 'token expired' },
        });
      }
      return jsonResponse(200, {
        access_token: 'rotated-access',
        refresh_token: 'rotated-refresh',
      });
    });

    const api = new RiderApi({ session, fetch: fetchMock });
    await expect(api.logout('old-refresh')).rejects.toMatchObject({ status: 401 });
    expect(fetchMock.calls).toHaveLength(1);
    expect(fetchMock.calls[0]?.url).toContain('/api/v1/auth/logout');

    await api.withoutRefresh(async () => {
      await expect(api.unregisterDevice('device-token')).rejects.toMatchObject({ status: 401 });
    });
    expect(fetchMock.calls).toHaveLength(2);
    expect(fetchMock.calls[1]?.url).toContain('/api/v1/device-tokens/device-token');
    expect(session.current()).toEqual({
      accessToken: 'old-access',
      refreshToken: 'old-refresh',
    });
  });

  it('preserves verification API errors verbatim and retries once after refresh', async () => {
    const session = createSessionStore(createMemoryStorage());
    await session.save({ accessToken: 'old-access', refreshToken: 'old-refresh' });
    const fetchMock = fakeFetch((call) => {
      if (call.url.endsWith('/api/v1/auth/refresh')) {
        return jsonResponse(200, {
          access_token: 'new-access',
          refresh_token: 'new-refresh',
        });
      }
      if (call.url.endsWith('/api/v1/auth/verify-email')) {
        if (call.authorization === 'Bearer old-access') {
          return jsonResponse(401, {
            error: { code: 'UNAUTHORIZED', message: 'token expired' },
          });
        }
        expect(call.authorization).toBe('Bearer new-access');
        expect(call.body).toEqual({ code: '000000' });
        return jsonResponse(400, {
          error: {
            code: 'BAD_REQUEST',
            message: 'invalid or expired verification code',
          },
        });
      }
      if (call.url.endsWith('/api/v1/auth/verify-phone')) {
        return jsonResponse(400, {
          error: {
            code: 'BAD_REQUEST',
            message: 'invalid or expired verification code',
          },
        });
      }
      return jsonResponse(404, { error: { code: 'NOT_FOUND', message: 'unexpected' } });
    });

    const api = new RiderApi({ session, fetch: fetchMock });
    await expect(api.verifyEmail('000000')).rejects.toMatchObject({
      status: 400,
      code: 'BAD_REQUEST',
      message: 'invalid or expired verification code',
    });
    expect(fetchMock.calls.map((call) => call.url)).toEqual([
      expect.stringContaining('/api/v1/auth/verify-email'),
      expect.stringContaining('/api/v1/auth/refresh'),
      expect.stringContaining('/api/v1/auth/verify-email'),
    ]);
    expect(session.current()).toEqual({
      accessToken: 'new-access',
      refreshToken: 'new-refresh',
    });

    await expect(api.verifyPhone('111111')).rejects.toMatchObject({
      status: 400,
      code: 'BAD_REQUEST',
      message: 'invalid or expired verification code',
    });
  });

  it('preserves social login 401/403/503 messages verbatim with provider and token', async () => {
    const responses: Response[] = [
      jsonResponse(401, { error: { code: 'UNAUTHORIZED', message: 'invalid social token' } }),
      jsonResponse(403, {
        error: { code: 'FORBIDDEN', message: 'social login is only available for riders' },
      }),
      jsonResponse(403, {
        error: { code: 'FORBIDDEN', message: 'social email is not verified' },
      }),
      jsonResponse(503, {
        error: { code: 'INTERNAL', message: 'social login is not configured' },
      }),
    ];
    const fetchMock = fakeFetch((call) => {
      expect(call.url).toContain('/api/v1/auth/social');
      expect(call.method).toBe('POST');
      expect(call.body).toEqual({ provider: 'google', token: 'provider-token' });
      return responses.shift() ?? jsonResponse(500, {
        error: { code: 'INTERNAL', message: 'unexpected' },
      });
    });
    const api = new RiderApi({
      session: createSessionStore(createMemoryStorage()),
      fetch: fetchMock,
    });

    await expect(api.socialLogin('google', 'provider-token')).rejects.toMatchObject({
      status: 401,
      code: 'UNAUTHORIZED',
      message: 'invalid social token',
    });
    await expect(api.socialLogin('google', 'provider-token')).rejects.toMatchObject({
      status: 403,
      code: 'FORBIDDEN',
      message: 'social login is only available for riders',
    });
    await expect(api.socialLogin('google', 'provider-token')).rejects.toMatchObject({
      status: 403,
      code: 'FORBIDDEN',
      message: 'social email is not verified',
    });
    await expect(api.socialLogin('google', 'provider-token')).rejects.toMatchObject({
      status: 503,
      code: 'INTERNAL',
      message: 'social login is not configured',
    });
    expect(fetchMock.calls).toHaveLength(4);
  });
});
