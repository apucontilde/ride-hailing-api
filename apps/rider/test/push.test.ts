import { describe, expect, it, vi } from 'vitest';
import { ApiFailure } from '@poc/core';
import type { CallArgs, OperationDescriptor } from '@ride-hailing/api-client';
import { RiderApi } from '../src/services/api';
import {
  PUSH_REGISTRATION_FAILED_MESSAGE,
  pushNotificationCopy,
  pushNotificationIsError,
  registerPushDevice,
  unregisterPushDevice,
  type PushTokenAdapter,
} from '../src/services/pushCore';

describe('push device registration gating', () => {
  it('registers only a real acquired token and trims it', async () => {
    const register = vi.fn().mockResolvedValue({});
    const adapter: PushTokenAdapter = {
      acquireToken: async () => ({
        status: 'acquired',
        platform: 'android',
        token: '  fcm-real-token  ',
      }),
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
      { acquireToken: async () => ({ status: 'acquired', platform: 'ios', token: '   ' }) },
      { registerDevice: register },
    );

    expect(register).not.toHaveBeenCalled();
    expect(result).toEqual({ status: 'failed', message: PUSH_REGISTRATION_FAILED_MESSAGE });
  });

  it('surfaces an API failure as an explicit non-blocking state', async () => {
    const register = vi.fn().mockRejectedValue(
      new ApiFailure({
        status: 500,
        code: 'INTERNAL',
        message: 'Device could not be stored',
        retryable: true,
      }),
    );
    const result = await registerPushDevice(
      { acquireToken: async () => ({ status: 'acquired', platform: 'ios', token: 'apns-token' }) },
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

  it('produces UI copy for permission and status states', () => {
    expect(pushNotificationCopy({ status: 'idle' })).toBeUndefined();
    expect(pushNotificationCopy({ status: 'denied' })).toContain('Notifications are off');
    expect(pushNotificationCopy({ status: 'unsupported' })).toContain('not available');
    expect(pushNotificationIsError({ status: 'denied' })).toBe(true);
    expect(pushNotificationIsError({ status: 'unsupported' })).toBe(false);
  });
});

describe('rider API device facade', () => {
  it('routes device operations through the generated descriptors', async () => {
    class RecordingApi extends RiderApi {
      readonly calls: Array<{ id: string; args: CallArgs }> = [];
      override async call<T>(operation: OperationDescriptor<T>, args: CallArgs = {}): Promise<T> {
        this.calls.push({ id: operation.id, args });
        return {} as T;
      }
    }
    const api = new RecordingApi();

    await api.registerDevice('ios', 'apns-token');
    await api.unregisterDevice('apns-token');

    expect(api.calls.map((call) => call.id)).toEqual([
      'postDeviceTokens',
      'deleteDeviceTokensById',
    ]);
    expect(api.calls[0]?.args.body).toEqual({ platform: 'ios', token: 'apns-token' });
    expect(api.calls[1]?.args.path).toEqual({ token: 'apns-token' });
  });
});
