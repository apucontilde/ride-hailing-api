import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  notifications: {
    getPermissionsAsync: vi.fn(),
    requestPermissionsAsync: vi.fn(),
    getDevicePushTokenAsync: vi.fn(),
    IosAuthorizationStatus: { PROVISIONAL: 3 },
  },
  platform: { OS: 'android' },
}));

vi.mock('expo-notifications', () => mocks.notifications);
vi.mock('react-native', () => ({ Platform: mocks.platform }));

import { pushAdapter as nativePushAdapter } from '../src/services/push.native';
import { pushAdapter as webPushAdapter } from '../src/services/push.web';

beforeEach(() => {
  mocks.platform.OS = 'android';
  mocks.notifications.getPermissionsAsync.mockReset();
  mocks.notifications.requestPermissionsAsync.mockReset();
  mocks.notifications.getDevicePushTokenAsync.mockReset();
});

describe('driver native push token adapter', () => {
  it('acquires the real device token without re-prompting when permission is granted', async () => {
    mocks.notifications.getPermissionsAsync.mockResolvedValue({ granted: true });
    mocks.notifications.getDevicePushTokenAsync.mockResolvedValue({ type: 'android', data: '  fcm-token  ' });

    await expect(nativePushAdapter.acquireToken()).resolves.toEqual({
      status: 'acquired',
      platform: 'android',
      token: 'fcm-token',
    });
    expect(mocks.notifications.requestPermissionsAsync).not.toHaveBeenCalled();
    expect(mocks.notifications.getDevicePushTokenAsync).toHaveBeenCalledTimes(1);
  });

  it('prompts once when permission can still be asked and supports iOS provisional grants', async () => {
    mocks.platform.OS = 'ios';
    mocks.notifications.getPermissionsAsync.mockResolvedValue({ granted: false, canAskAgain: true });
    mocks.notifications.requestPermissionsAsync.mockResolvedValue({
      granted: false,
      ios: { status: mocks.notifications.IosAuthorizationStatus.PROVISIONAL },
    });
    mocks.notifications.getDevicePushTokenAsync.mockResolvedValue({ type: 'ios', data: 'apns-token' });

    await expect(nativePushAdapter.acquireToken()).resolves.toEqual({
      status: 'acquired',
      platform: 'ios',
      token: 'apns-token',
    });
    expect(mocks.notifications.requestPermissionsAsync).toHaveBeenCalledTimes(1);
  });

  it('reports denied honestly and never acquires a token', async () => {
    mocks.notifications.getPermissionsAsync.mockResolvedValue({ granted: false, canAskAgain: false });
    await expect(nativePushAdapter.acquireToken()).resolves.toEqual({ status: 'denied' });
    expect(mocks.notifications.requestPermissionsAsync).not.toHaveBeenCalled();
    expect(mocks.notifications.getDevicePushTokenAsync).not.toHaveBeenCalled();

    mocks.notifications.getPermissionsAsync.mockResolvedValue({ granted: false, canAskAgain: true });
    mocks.notifications.requestPermissionsAsync.mockResolvedValue({ granted: false, canAskAgain: false });
    await expect(nativePushAdapter.acquireToken()).resolves.toEqual({ status: 'denied' });
    expect(mocks.notifications.getDevicePushTokenAsync).not.toHaveBeenCalled();
  });

  it('fails honestly for unsupported platforms, mismatched/empty tokens, and thrown errors', async () => {
    mocks.platform.OS = 'web';
    await expect(nativePushAdapter.acquireToken()).resolves.toEqual({ status: 'unsupported' });
    expect(mocks.notifications.getPermissionsAsync).not.toHaveBeenCalled();

    mocks.platform.OS = 'android';
    mocks.notifications.getPermissionsAsync.mockResolvedValue({ granted: true });
    mocks.notifications.getDevicePushTokenAsync.mockResolvedValue({ type: 'ios', data: 'wrong-platform' });
    await expect(nativePushAdapter.acquireToken()).resolves.toEqual({ status: 'failed' });

    mocks.notifications.getDevicePushTokenAsync.mockResolvedValue({ type: 'android', data: '   ' });
    await expect(nativePushAdapter.acquireToken()).resolves.toEqual({ status: 'failed' });

    mocks.notifications.getDevicePushTokenAsync.mockRejectedValue(new Error('provider unavailable'));
    await expect(nativePushAdapter.acquireToken()).resolves.toEqual({ status: 'failed' });
  });
});

describe('driver web push adapter', () => {
  it('returns explicit unsupported/no-op without fabricating a token', async () => {
    await expect(webPushAdapter.acquireToken()).resolves.toEqual({ status: 'unsupported' });
  });
});
