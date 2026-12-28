import type { PositionFix } from './model';
import {
  unsupportedBackgroundPermissions,
  type BackgroundArmOptions,
  type BackgroundArmResult,
  type BackgroundLocationBackend,
  type BackgroundTrackingPermissions,
} from './backgroundTracking';

const permissions = unsupportedBackgroundPermissions('web');

/** Web has no Android foreground service: report unsupported honestly. */
export async function getPermissions(): Promise<BackgroundTrackingPermissions> {
  return permissions;
}

export async function getLastFix(): Promise<PositionFix | undefined> {
  return undefined;
}

export async function arm(options?: BackgroundArmOptions): Promise<BackgroundArmResult> {
  void options;
  return { kind: 'unsupported', permissions };
}

export async function disarm(): Promise<void> {
  // No background service exists on web.
}

export async function openSettings(): Promise<void> {
  // Web has no app-settings deep-link for Android background location.
}

export async function noteForegroundPublish(nowMs?: number): Promise<void> {
  void nowMs;
  // Web has no native background task to throttle.
}

export const backend: BackgroundLocationBackend = {
  getPermissions,
  getLastFix,
  arm,
  disarm,
  openSettings,
};
