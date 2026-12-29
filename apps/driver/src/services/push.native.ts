import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';
import type { PushPlatform, PushTokenAcquisition, PushTokenAdapter } from './pushCore';

function nativePlatform(): PushPlatform | undefined {
  return Platform.OS === 'ios' || Platform.OS === 'android' ? Platform.OS : undefined;
}

function permissionGranted(status: Notifications.NotificationPermissionsStatus): boolean {
  return status.granted
    || status.ios?.status === Notifications.IosAuthorizationStatus.PROVISIONAL;
}

/**
 * Driver native token acquisition via expo-notifications. The token is the
 * real APNs or FCM device token for this install; any unavailable provider or
 * failure is explicit and never replaced with a fabricated value. This is
 * separate from the Android foreground-service location notification.
 */
export const pushAdapter: PushTokenAdapter = {
  async acquireToken(): Promise<PushTokenAcquisition> {
    const platform = nativePlatform();
    if (!platform) return { status: 'unsupported' };

    try {
      let permission = await Notifications.getPermissionsAsync();
      if (!permissionGranted(permission)) {
        if (permission.canAskAgain === false) return { status: 'denied' };
        permission = await Notifications.requestPermissionsAsync();
      }
      if (!permissionGranted(permission)) return { status: 'denied' };

      const deviceToken = await Notifications.getDevicePushTokenAsync();
      if (deviceToken.type !== platform || typeof deviceToken.data !== 'string') {
        return { status: 'failed' };
      }
      const token = deviceToken.data.trim();
      if (token.length === 0) return { status: 'failed' };
      return { status: 'acquired', platform, token };
    } catch {
      return { status: 'failed' };
    }
  },
};
