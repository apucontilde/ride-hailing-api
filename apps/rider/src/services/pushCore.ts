import { toApiFailure } from '@poc/core';

export type PushPlatform = 'ios' | 'android' | 'web';

export type PushTokenAcquisition =
  | { readonly status: 'acquired'; readonly platform: PushPlatform; readonly token: string }
  | { readonly status: 'denied' }
  | { readonly status: 'unsupported' }
  | { readonly status: 'failed' };

export interface PushTokenAdapter {
  acquireToken(): Promise<PushTokenAcquisition>;
}

export type PushRegistrationState =
  | { readonly status: 'idle' }
  | { readonly status: 'registering' }
  | { readonly status: 'registered'; readonly platform: PushPlatform; readonly token: string }
  | { readonly status: 'denied' }
  | { readonly status: 'unsupported' }
  | { readonly status: 'failed'; readonly message: string };

export interface PushDeviceApi {
  registerDevice(platform: PushPlatform, token: string): Promise<unknown>;
  unregisterDevice(token: string): Promise<void>;
}

export const PUSH_REGISTRATION_FAILED_MESSAGE =
  'Could not register this device for notifications.';

/**
 * Acquire a real device token, then register it through the generated client.
 * Unsupported platforms and denied permissions never call the API, and an
 * empty token is rejected instead of being fabricated.
 */
export async function registerPushDevice(
  adapter: PushTokenAdapter,
  api: Pick<PushDeviceApi, 'registerDevice'>,
): Promise<PushRegistrationState> {
  let acquisition: PushTokenAcquisition;
  try {
    acquisition = await adapter.acquireToken();
  } catch {
    return { status: 'failed', message: PUSH_REGISTRATION_FAILED_MESSAGE };
  }

  if (acquisition.status === 'unsupported') return { status: 'unsupported' };
  if (acquisition.status === 'denied') return { status: 'denied' };
  if (acquisition.status === 'failed') {
    return { status: 'failed', message: PUSH_REGISTRATION_FAILED_MESSAGE };
  }

  const token = acquisition.token.trim();
  if (token.length === 0) {
    return { status: 'failed', message: PUSH_REGISTRATION_FAILED_MESSAGE };
  }

  try {
    await api.registerDevice(acquisition.platform, token);
    return { status: 'registered', platform: acquisition.platform, token };
  } catch (error) {
    return { status: 'failed', message: toApiFailure(error).message };
  }
}

/**
 * Best-effort unregister used before clearing local session state. A failed
 * request reports false so sign-out can still finish locally.
 */
export async function unregisterPushDevice(
  api: Pick<PushDeviceApi, 'unregisterDevice'>,
  token: string | undefined,
): Promise<boolean> {
  if (!token) return false;
  try {
    await api.unregisterDevice(token);
    return true;
  } catch {
    return false;
  }
}

export function pushNotificationCopy(state: PushRegistrationState): string | undefined {
  switch (state.status) {
    case 'idle':
      return undefined;
    case 'registering':
      return 'Registering for notifications…';
    case 'registered':
      return 'Ride notifications are on.';
    case 'denied':
      return 'Notifications are off. Enable them in system settings to receive ride updates.';
    case 'unsupported':
      return 'Notifications are not available on this platform.';
    case 'failed':
      return state.message;
  }
}

export function pushNotificationIsError(state: PushRegistrationState): boolean {
  return state.status === 'denied' || state.status === 'failed';
}
