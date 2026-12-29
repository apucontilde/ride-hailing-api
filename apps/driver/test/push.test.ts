import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiFailure, createMemoryStorage, createSessionStore } from '@poc/core';
import { driverApi } from '../src/api/client';
import {
  PUSH_REGISTRATION_FAILED_MESSAGE,
  pushNotificationCopy,
  pushNotificationIsError,
  registerPushDevice,
  unregisterPushDevice,
  type PushDeviceApi,
  type PushRegistrationState,
  type PushTokenAcquisition,
  type PushTokenAdapter,
} from '../src/services/pushCore';
import {
  activateDriverPush,
  createPushRegistrationController,
  refreshDriverPushOnForeground,
  signOutPushAndClearSession,
} from '../src/services/pushLifecycle';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (cause: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function acquired(platform: 'ios' | 'android', token: string): PushTokenAcquisition {
  return { status: 'acquired', platform, token };
}

function deviceApi(overrides: Partial<PushDeviceApi> = {}) {
  const registerDevice = vi.fn().mockResolvedValue({});
  const unregisterDevice = vi.fn().mockResolvedValue(undefined);
  return { registerDevice, unregisterDevice, ...overrides };
}

const ORIGINAL_FETCH = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = ORIGINAL_FETCH;
  vi.restoreAllMocks();
});

describe('driver push device registration gating', () => {
  it('registers only a real acquired token and trims it', async () => {
    const register = vi.fn().mockResolvedValue({});
    const adapter: PushTokenAdapter = {
      acquireToken: async () => acquired('android', '  fcm-real-token  '),
    };

    const result = await registerPushDevice(adapter, { registerDevice: register });

    expect(register).toHaveBeenCalledWith('android', 'fcm-real-token');
    expect(result).toEqual({
      status: 'registered',
      platform: 'android',
      token: 'fcm-real-token',
    });
  });

  it('never calls the API for unsupported, denied, failed, or throwing adapters', async () => {
    const register = vi.fn().mockResolvedValue({});
    const cases: ReadonlyArray<readonly [PushTokenAdapter, string]> = [
      [{ acquireToken: async () => ({ status: 'unsupported' }) }, 'unsupported'],
      [{ acquireToken: async () => ({ status: 'denied' }) }, 'denied'],
      [{ acquireToken: async () => ({ status: 'failed' }) }, 'failed'],
      [{ acquireToken: async () => { throw new Error('native unavailable'); } }, 'failed'],
    ];

    for (const [adapter, expected] of cases) {
      const result = await registerPushDevice(adapter, { registerDevice: register });
      expect(result.status).toBe(expected);
    }
    expect(register).not.toHaveBeenCalled();
  });

  it('rejects an empty token instead of fabricating one', async () => {
    const register = vi.fn().mockResolvedValue({});
    const result = await registerPushDevice(
      { acquireToken: async () => acquired('ios', '   ') },
      { registerDevice: register },
    );

    expect(register).not.toHaveBeenCalled();
    expect(result).toEqual({ status: 'failed', message: PUSH_REGISTRATION_FAILED_MESSAGE });
  });

  it('surfaces an API failure as an explicit non-blocking state with the public message verbatim', async () => {
    const register = vi.fn().mockRejectedValue(
      new ApiFailure({
        status: 500,
        code: 'INTERNAL',
        message: 'Device could not be stored',
        retryable: true,
      }),
    );
    const result = await registerPushDevice(
      { acquireToken: async () => acquired('ios', 'apns-token') },
      { registerDevice: register },
    );

    expect(result).toEqual({ status: 'failed', message: 'Device could not be stored' });
    expect(pushNotificationCopy(result)).toBe('Device could not be stored');
    expect(pushNotificationIsError(result)).toBe(true);
  });

  it('unregisters best-effort without throwing when the API fails', async () => {
    const unregister = vi.fn().mockResolvedValue(undefined);
    expect(await unregisterPushDevice({ unregisterDevice: unregister }, 'device-token')).toBe(true);
    expect(unregister).toHaveBeenCalledWith('device-token');

    const failing = vi.fn().mockRejectedValue(new Error('offline'));
    expect(await unregisterPushDevice({ unregisterDevice: failing }, 'device-token')).toBe(false);
    expect(await unregisterPushDevice({ unregisterDevice: failing }, undefined)).toBe(false);
    expect(failing).toHaveBeenCalledTimes(1);
  });

  it('produces honest UI copy for permission and status states', () => {
    expect(pushNotificationCopy({ status: 'idle' })).toBeUndefined();
    expect(pushNotificationCopy({ status: 'denied' })).toContain('Notifications are off');
    expect(pushNotificationCopy({ status: 'unsupported' })).toContain('not available');
    expect(pushNotificationCopy({ status: 'registered', platform: 'ios', token: 't' }))
      .toContain('Trip notifications are on');
    expect(pushNotificationIsError({ status: 'denied' })).toBe(true);
    expect(pushNotificationIsError({ status: 'unsupported' })).toBe(false);
    expect(pushNotificationIsError({ status: 'failed', message: 'x' })).toBe(true);
  });
});

describe('driver push lifecycle controller', () => {
  it('transitions idle -> registering -> registered and stores only the real token', async () => {
    const pending = deferred<PushTokenAcquisition>();
    const states: PushRegistrationState[] = [];
    const registerDevice = vi.fn().mockResolvedValue({});
    const controller = createPushRegistrationController({
      adapter: { acquireToken: () => pending.promise },
      api: { registerDevice, unregisterDevice: vi.fn() },
      onStateChange: (state) => states.push(state),
    });

    expect(controller.getState()).toEqual({ status: 'idle' });
    expect(controller.getToken()).toBeUndefined();

    const registration = controller.register();
    expect(controller.getState()).toEqual({ status: 'registering' });
    pending.resolve(acquired('android', 'fcm-token'));
    await expect(registration).resolves.toEqual({
      status: 'registered',
      platform: 'android',
      token: 'fcm-token',
    });
    expect(controller.getState()).toEqual({
      status: 'registered',
      platform: 'android',
      token: 'fcm-token',
    });
    expect(controller.getToken()).toBe('fcm-token');
    expect(registerDevice).toHaveBeenCalledWith('android', 'fcm-token');
    expect(states).toEqual([
      { status: 'registering' },
      { status: 'registered', platform: 'android', token: 'fcm-token' },
    ]);
  });

  it('deduplicates concurrent registration calls (no duplicate in-flight requests)', async () => {
    const pending = deferred<PushTokenAcquisition>();
    const acquireToken = vi.fn(() => pending.promise);
    const registerDevice = vi.fn().mockResolvedValue({});
    const controller = createPushRegistrationController({
      adapter: { acquireToken },
      api: { registerDevice, unregisterDevice: vi.fn() },
    });

    const first = controller.register();
    const second = controller.register();
    expect(second).toBe(first);
    expect(acquireToken).toHaveBeenCalledTimes(1);
    pending.resolve(acquired('android', 'fcm-token'));
    expect(await Promise.all([first, second])).toEqual([
      { status: 'registered', platform: 'android', token: 'fcm-token' },
      { status: 'registered', platform: 'android', token: 'fcm-token' },
    ]);
    expect(registerDevice).toHaveBeenCalledTimes(1);
  });

  it('activates after login/restore, clears local state on account switch, and never blends accounts', async () => {
    const tokens = new Map<string, string>();
    const acquireToken = vi.fn(async () => acquired('android', tokens.get('current') ?? ''));
    const registerDevice = vi.fn().mockResolvedValue({});
    const controller = createPushRegistrationController({
      adapter: { acquireToken },
      api: { registerDevice, unregisterDevice: vi.fn() },
    });

    tokens.set('current', 'token-a');
    await expect(activateDriverPush(controller, 'user:a')).resolves.toMatchObject({
      status: 'registered',
      token: 'token-a',
    });
    expect(controller.getToken()).toBe('token-a');

    // Account switch drops the old local token before any new registration.
    controller.setAccount('user:b');
    expect(controller.getToken()).toBeUndefined();
    expect(controller.getState()).toEqual({ status: 'idle' });
    tokens.set('current', 'token-b');
    await expect(activateDriverPush(controller, 'user:b')).resolves.toMatchObject({
      status: 'registered',
      token: 'token-b',
    });
    expect(controller.getToken()).toBe('token-b');
    expect(registerDevice).toHaveBeenLastCalledWith('android', 'token-b');
  });

  it('ignores late registration results after reset/account switch/sign-out and never fabricates a token', async () => {
    const pending = deferred<PushTokenAcquisition>();
    const registerDevice = vi.fn().mockResolvedValue({});
    const unregisterDevice = vi.fn().mockResolvedValue(undefined);
    const controller = createPushRegistrationController({
      adapter: { acquireToken: () => pending.promise },
      api: { registerDevice, unregisterDevice },
    });

    const first = controller.register();
    controller.setAccount('user:b');
    expect(controller.getState()).toEqual({ status: 'idle' });
    expect(controller.getToken()).toBeUndefined();
    pending.resolve(acquired('android', 'late-token'));
    await expect(first).resolves.toEqual({ status: 'idle' });
    expect(registerDevice).not.toHaveBeenCalled();
    expect(controller.getToken()).toBeUndefined();
    expect(controller.getState()).toEqual({ status: 'idle' });

    const emptyController = createPushRegistrationController({
      adapter: { acquireToken: async () => acquired('ios', '  ') },
      api: { registerDevice, unregisterDevice },
    });
    await expect(emptyController.register()).resolves.toEqual({
      status: 'failed',
      message: PUSH_REGISTRATION_FAILED_MESSAGE,
    });
    expect(emptyController.getToken()).toBeUndefined();
  });

  it('foreground refresh retries failed states, re-registers known tokens idempotently, and skips denied/unsupported', async () => {
    const acquireToken = vi.fn()
      .mockResolvedValueOnce({ status: 'failed' })
      .mockResolvedValueOnce(acquired('android', 'fcm-token'))
      .mockResolvedValueOnce(acquired('android', 'fcm-token'));
    const registerDevice = vi.fn().mockResolvedValue({});
    const controller = createPushRegistrationController({
      adapter: { acquireToken },
      api: { registerDevice, unregisterDevice: vi.fn() },
    });

    expect((await activateDriverPush(controller, 'user:a')).status).toBe('failed');
    expect((await refreshDriverPushOnForeground(controller)).status).toBe('registered');
    expect(registerDevice).toHaveBeenCalledTimes(1);

    // Foreground revalidates a known token idempotently (handles provider token rotation).
    await refreshDriverPushOnForeground(controller);
    expect(registerDevice).toHaveBeenCalledTimes(2);
    expect(registerDevice).toHaveBeenLastCalledWith('android', 'fcm-token');

    for (const hidden of [{ status: 'denied' } as const, { status: 'unsupported' } as const]) {
      const acquire = vi.fn().mockResolvedValue(hidden);
      const api = deviceApi();
      const hiddenController = createPushRegistrationController({
        adapter: { acquireToken: acquire },
        api,
      });
      await hiddenController.register();
      expect(hiddenController.getState()).toEqual(hidden);
      await refreshDriverPushOnForeground(hiddenController);
      expect(acquire).toHaveBeenCalledTimes(1);
      expect(api.registerDevice).not.toHaveBeenCalled();
    }
  });

  it('sign-out clears local state and best-effort unregisters a known real token even when the API fails', async () => {
    const api = deviceApi();
    const controller = createPushRegistrationController({
      adapter: { acquireToken: async () => acquired('android', 'fcm-token') },
      api,
    });
    await controller.register();
    await expect(controller.signOut()).resolves.toEqual({ hadToken: true, unregistered: true });
    expect(api.unregisterDevice).toHaveBeenCalledWith('fcm-token');
    expect(controller.getToken()).toBeUndefined();
    expect(controller.getState()).toEqual({ status: 'idle' });

    const failingController = createPushRegistrationController({
      adapter: { acquireToken: async () => acquired('android', 'fcm-token') },
      api: {
        registerDevice: vi.fn().mockResolvedValue({}),
        unregisterDevice: vi.fn().mockRejectedValue(new Error('offline')),
      },
    });
    await failingController.register();
    await expect(failingController.signOut()).resolves.toEqual({ hadToken: true, unregistered: false });
    expect(failingController.getToken()).toBeUndefined();
    expect(failingController.getState()).toEqual({ status: 'idle' });

    const noTokenApi = deviceApi();
    const noTokenController = createPushRegistrationController({
      adapter: { acquireToken: async () => ({ status: 'unsupported' }) },
      api: noTokenApi,
    });
    await noTokenController.register();
    await expect(noTokenController.signOut()).resolves.toEqual({ hadToken: false, unregistered: false });
    expect(noTokenApi.unregisterDevice).not.toHaveBeenCalled();
  });

  it('sign-out cleanup still clears the local session when unregister fails or registration is in flight', async () => {
    const session = createSessionStore(createMemoryStorage());
    await session.save({ accessToken: 'access-token', refreshToken: 'refresh-token' });
    const unregisterDevice = vi.fn().mockRejectedValue(new Error('network down'));
    const controller = createPushRegistrationController({
      adapter: { acquireToken: async () => acquired('ios', 'apns-token') },
      api: { registerDevice: vi.fn().mockResolvedValue({}), unregisterDevice },
    });
    await controller.register();

    const outcome = await signOutPushAndClearSession(controller, () => session.clear());
    expect(outcome).toEqual({ hadToken: true, unregistered: false });
    expect(unregisterDevice).toHaveBeenCalledWith('apns-token');
    expect(session.current()).toBeNull();
    expect(controller.getState()).toEqual({ status: 'idle' });
    expect(controller.getToken()).toBeUndefined();

    const pending = deferred<PushTokenAcquisition>();
    const inFlightController = createPushRegistrationController({
      adapter: { acquireToken: () => pending.promise },
      api: { registerDevice: vi.fn().mockResolvedValue({}), unregisterDevice: vi.fn() },
    });
    const registration = inFlightController.register();
    const inFlightOutcome = await signOutPushAndClearSession(
      inFlightController,
      async () => { await Promise.resolve(); },
    );
    expect(inFlightOutcome).toEqual({ hadToken: false, unregistered: false });
    pending.resolve(acquired('android', 'late-token'));
    await expect(registration).resolves.toEqual({ status: 'idle' });
    expect(inFlightController.getToken()).toBeUndefined();
  });

  it('sign-out racing an in-flight register POST best-effort unregisters the acquired token', async () => {
    const postStarted = deferred<void>();
    const postResult = deferred<unknown>();
    const unregisterDevice = vi.fn().mockResolvedValue(undefined);
    const controller = createPushRegistrationController({
      adapter: { acquireToken: async () => acquired('android', 'racing-token') },
      api: {
        registerDevice: vi.fn(() => {
          postStarted.resolve();
          return postResult.promise;
        }),
        unregisterDevice,
      },
    });

    const registration = controller.register();
    await postStarted.promise;
    const outcome = await controller.signOut();
    expect(outcome).toEqual({ hadToken: true, unregistered: true });
    expect(unregisterDevice).toHaveBeenCalledWith('racing-token');
    postResult.resolve({});
    await expect(registration).resolves.toEqual({ status: 'idle' });
    expect(unregisterDevice).toHaveBeenCalledWith('racing-token');
    expect(controller.getToken()).toBeUndefined();
  });

  it('registration failures resolve as failed state without blocking/throwing into app flows', async () => {
    const controller = createPushRegistrationController({
      adapter: { acquireToken: async () => { throw new Error('native failure'); } },
      api: { registerDevice: vi.fn(), unregisterDevice: vi.fn() },
    });
    await expect(activateDriverPush(controller, 'user:a')).resolves.toEqual({
      status: 'failed',
      message: PUSH_REGISTRATION_FAILED_MESSAGE,
    });
    // The caller can continue online/location/ride work; registration never rejects.
    expect(controller.getState()).toEqual({
      status: 'failed',
      message: PUSH_REGISTRATION_FAILED_MESSAGE,
    });
  });
});

describe('driver API device facade', () => {
  it('routes device operations through canonical generated /device-tokens operations', async () => {
    const calls: Array<{ url: string; method: string; body: unknown; headers: Headers }> = [];
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
      calls.push({
        url,
        method: init?.method ?? 'GET',
        body: typeof init?.body === 'string' ? JSON.parse(init.body) as unknown : undefined,
        headers: new Headers(init?.headers),
      });
      if ((init?.method ?? 'GET') === 'DELETE') {
        return new Response(null, { status: 204 });
      }
      return new Response(JSON.stringify({
        message: 'device registered',
        device: { token: 'apns-token', platform: 'ios', is_active: true },
      }), { status: 201, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;

    await driverApi.registerDevice('ios', 'apns-token');
    await driverApi.unregisterDevice('apns-token');

    expect(calls[0]?.url).toContain('/api/v1/device-tokens');
    expect(calls[0]?.method).toBe('POST');
    expect(calls[0]?.body).toEqual({ platform: 'ios', token: 'apns-token' });
    expect(calls[0]?.url).not.toContain('/devices');

    expect(calls[1]?.url).toContain('/api/v1/device-tokens/apns-token');
    expect(calls[1]?.method).toBe('DELETE');
    expect(calls[1]?.url).not.toContain('/devices');
  });

  it('renders the canonical API error message verbatim when device registration fails', async () => {
    globalThis.fetch = (async () => new Response(JSON.stringify({
      error: { code: 'VALIDATION_ERROR', message: 'platform must be ios, android, or web' },
    }), {
      status: 422,
      headers: { 'Content-Type': 'application/json' },
    })) as typeof fetch;

    const result = await registerPushDevice(
      { acquireToken: async () => acquired('ios', 'apns-token') },
      driverApi,
    );
    expect(result).toEqual({ status: 'failed', message: 'platform must be ios, android, or web' });
  });
});
