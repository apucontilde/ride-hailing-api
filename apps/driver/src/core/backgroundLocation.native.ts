import { Linking, Platform } from 'react-native';
import * as Location from 'expo-location';
import * as Notifications from 'expo-notifications';
import * as TaskManager from 'expo-task-manager';
import { getDefaultStorage } from '@poc/core';
import { driverApi, session } from '../api/client';
import type { PositionFix } from './model';
import { asRecord } from './model';
import {
  BACKGROUND_LOCATION_TASK,
  BACKGROUND_STATE_KEY,
  FOREGROUND_NOTIFICATION_BODY,
  FOREGROUND_NOTIFICATION_TITLE,
  armBackgroundState,
  completeBackgroundPublishFailure,
  completeBackgroundPublishSuccess,
  disarmBackgroundState,
  initialBackgroundState,
  parseBackgroundState,
  planBackgroundPublish,
  serializeBackgroundState,
  unsupportedBackgroundPermissions,
  type BackgroundArmOptions,
  type BackgroundArmResult,
  type BackgroundLocationBackend,
  type BackgroundTrackingPermissions,
  type BackgroundTrackingPlatform,
  type BackgroundTrackingState,
  type TrackingPermissionState,
} from './backgroundTracking';

const storage = getDefaultStorage();

async function readState(): Promise<BackgroundTrackingState> {
  try {
    return parseBackgroundState(await storage.getItem(BACKGROUND_STATE_KEY));
  } catch {
    return initialBackgroundState();
  }
}

let writeQueue: Promise<void> = Promise.resolve();

function writeState(state: BackgroundTrackingState): Promise<void> {
  const serialized = serializeBackgroundState(state);
  writeQueue = writeQueue.then(async () => {
    try {
      await storage.setItem(BACKGROUND_STATE_KEY, serialized);
    } catch {
      // Best-effort persistence; the next foreground/background cycle retries.
    }
  });
  return writeQueue;
}

async function stopUpdatesSafely(): Promise<void> {
  try {
    await Location.stopLocationUpdatesAsync(BACKGROUND_LOCATION_TASK);
  } catch {
    // Task was not registered; nothing to stop.
  }
}

/**
 * Record a foreground publish attempt against the shared background throttle
 * clock so the native task does not send a second fix inside the 5 s window.
 */
export async function noteForegroundPublish(nowMs: number = Date.now()): Promise<void> {
  if (platformName() !== 'android') return;
  const state = await readState();
  if (!state.armed) return;
  await writeState({ ...state, lastAttemptAtMs: nowMs });
}

function platformName(): BackgroundTrackingPlatform {
  return Platform.OS === 'android' ? 'android' : Platform.OS === 'ios' ? 'ios' : 'web';
}

function permissionState(response: { granted?: boolean } | undefined): TrackingPermissionState {
  if (!response) return 'unavailable';
  return response.granted === true ? 'granted' : 'denied';
}

function fixFromTaskLocation(value: unknown): PositionFix | undefined {
  const record = asRecord(value);
  const coords = asRecord(record?.coords);
  const lat = coords?.latitude;
  const lng = coords?.longitude;
  if (typeof lat !== 'number' || typeof lng !== 'number') return undefined;
  const accuracy = typeof coords?.accuracy === 'number' && Number.isFinite(coords.accuracy)
    ? coords.accuracy
    : undefined;
  const heading = typeof coords?.heading === 'number' && Number.isFinite(coords.heading)
    ? coords.heading
    : undefined;
  const speed = typeof coords?.speed === 'number' && Number.isFinite(coords.speed)
    ? coords.speed
    : undefined;
  const timestamp = typeof record?.timestamp === 'number' && Number.isFinite(record.timestamp)
    ? record.timestamp
    : undefined;
  return {
    lat,
    lng,
    ...(accuracy === undefined ? {} : { accuracy }),
    ...(heading === undefined ? {} : { heading }),
    ...(speed === undefined ? {} : { speed }),
    ...(timestamp === undefined ? {} : { timestamp }),
  };
}

function latestTaskFix(data: unknown): PositionFix | undefined {
  const record = asRecord(data);
  const locations = Array.isArray(record?.locations) ? record.locations : [];
  let latest: PositionFix | undefined;
  for (const value of locations) {
    const fix = fixFromTaskLocation(value);
    if (fix) latest = fix;
  }
  return latest;
}

async function permissionsSafe(): Promise<BackgroundTrackingPermissions> {
  const platform = platformName();
  if (platform !== 'android') return unsupportedBackgroundPermissions(platform);
  let supported = false;
  try {
    supported = await TaskManager.isAvailableAsync();
  } catch {
    supported = false;
  }
  if (!supported) return unsupportedBackgroundPermissions('android');

  const [foreground, background, notifications] = await Promise.all([
    Location.getForegroundPermissionsAsync().catch(() => undefined),
    Location.getBackgroundPermissionsAsync().catch(() => undefined),
    Notifications.getPermissionsAsync().catch(() => undefined),
  ]);
  return {
    platform: 'android',
    supported: true,
    foregroundLocation: permissionState(foreground),
    backgroundLocation: permissionState(background),
    notifications: permissionState(notifications),
  };
}

async function handleBackgroundTask(body: { data: unknown; error: unknown }): Promise<void> {
  if (body.error) return;
  try {
    const state = await readState();
    // Privacy invariant: never publish nor keep the service alive while offline.
    if (!state.armed) {
      await stopUpdatesSafely();
      return;
    }
    await session.ready;
    if (!session.accessToken()) {
      await writeState(disarmBackgroundState());
      await stopUpdatesSafely();
      return;
    }

    const fix = latestTaskFix(body.data);
    if (!fix) return;
    const nowMs = Date.now();
    const plan = planBackgroundPublish(state, fix, nowMs, { force: false });
    if (plan.request.kind === 'skip') {
      await writeState(plan.state);
      return;
    }

    let nextState = plan.state;
    try {
      if (plan.request.batch) {
        await driverApi.publishLocationBatch(plan.request.fixes);
      } else {
        const single = plan.request.fixes[0];
        if (!single) return;
        await driverApi.publishLocation(single);
      }
      nextState = completeBackgroundPublishSuccess(nextState, plan.request.fixes);
    } catch {
      // Keep the failed fixes in the bounded pending buffer for the next flush.
      nextState = completeBackgroundPublishFailure(nextState, plan.request.fixes);
    }

    const current = await readState();
    if (!current.armed) {
      await stopUpdatesSafely();
      return;
    }
    await writeState(nextState);
  } catch {
    // Task failures are best-effort; never log coordinates or credentials.
  }
}

if (!TaskManager.isTaskDefined(BACKGROUND_LOCATION_TASK)) {
  TaskManager.defineTask(BACKGROUND_LOCATION_TASK, handleBackgroundTask);
}

let armEpoch = 0;

export async function getPermissions(): Promise<BackgroundTrackingPermissions> {
  return permissionsSafe();
}

export async function getLastFix(): Promise<PositionFix | undefined> {
  const state = await readState();
  return state.armed ? state.lastFix : undefined;
}

export async function arm(options: BackgroundArmOptions = {}): Promise<BackgroundArmResult> {
  const platform = platformName();
  if (platform !== 'android') {
    return { kind: 'unsupported', permissions: unsupportedBackgroundPermissions(platform) };
  }
  const epoch = ++armEpoch;
  let permissions = await permissionsSafe();
  if (!permissions.supported) {
    return { kind: 'unsupported', permissions };
  }

  try {
    if (options.requestPermissions === true && permissions.foregroundLocation === 'granted') {
      const currentNotifications = await Notifications.getPermissionsAsync().catch(() => undefined);
      if (permissionState(currentNotifications) !== 'granted' && currentNotifications?.canAskAgain !== false) {
        await Notifications.requestPermissionsAsync().catch(() => undefined);
      }
      if (epoch !== armEpoch) return { kind: 'foreground-only', permissions: await permissionsSafe() };
    }

    permissions = await permissionsSafe();
    if (permissions.foregroundLocation !== 'granted') {
      await stopUpdatesSafely();
      await writeState(disarmBackgroundState());
      return { kind: 'location-denied', permissions };
    }
    if (permissions.backgroundLocation !== 'granted') {
      await stopUpdatesSafely();
      await writeState(disarmBackgroundState());
      return { kind: 'foreground-only', permissions };
    }

    const stored = await readState();
    const armedState = stored.armed
      ? armBackgroundState(stored, options.lastFix)
      : armBackgroundState(initialBackgroundState(), options.lastFix);
    // The foreground path publishes the immediate fix when going online; start
    // the native task's throttle clock at arm time so it waits a full 5 s.
    const nextState = stored.armed
      ? armedState
      : { ...armedState, lastAttemptAtMs: Date.now() };
    if (epoch !== armEpoch) return { kind: 'foreground-only', permissions: await permissionsSafe() };
    await writeState(nextState);

    if (stored.armed && epoch === armEpoch) {
      const alreadyRunning = await Location.hasStartedLocationUpdatesAsync(BACKGROUND_LOCATION_TASK)
        .catch(() => false);
      if (alreadyRunning) return { kind: 'running', permissions };
    }

    if (epoch !== armEpoch) {
      await stopUpdatesSafely();
      await writeState(disarmBackgroundState());
      return { kind: 'foreground-only', permissions: await permissionsSafe() };
    }

    await Location.startLocationUpdatesAsync(BACKGROUND_LOCATION_TASK, {
      accuracy: Location.Accuracy.High,
      timeInterval: 5_000,
      distanceInterval: 0,
      foregroundService: {
        notificationTitle: FOREGROUND_NOTIFICATION_TITLE,
        notificationBody: FOREGROUND_NOTIFICATION_BODY,
        killServiceOnDestroy: false,
      },
    });
    if (epoch !== armEpoch) {
      await stopUpdatesSafely();
      await writeState(disarmBackgroundState());
      return { kind: 'foreground-only', permissions: await permissionsSafe() };
    }
    return { kind: 'running', permissions };
  } catch {
    await stopUpdatesSafely();
    await writeState(disarmBackgroundState());
    const fallbackPermissions = await permissionsSafe();
    // Preserve the error signal even when the fallback permission read succeeds.
    return { kind: 'error', permissions: fallbackPermissions };
  }
}

export async function disarm(): Promise<void> {
  const epoch = ++armEpoch;
  if (platformName() !== 'android') return;
  if (epoch !== armEpoch) return;
  await writeState(disarmBackgroundState());
  if (epoch !== armEpoch) return;
  await stopUpdatesSafely();
}

export async function openSettings(): Promise<void> {
  if (Platform.OS !== 'android') return;
  try {
    const [foreground, background] = await Promise.all([
      Location.getForegroundPermissionsAsync(),
      Location.getBackgroundPermissionsAsync(),
    ]);
    if (foreground.granted && !background.granted) {
      await Location.requestBackgroundPermissionsAsync();
      return;
    }
  } catch {
    // Fall back to the system app-settings deep-link below.
  }
  try {
    await Linking.openSettings();
  } catch {
    // No settings surface available in this runtime.
  }
}

export const backend: BackgroundLocationBackend = {
  getPermissions,
  getLastFix,
  arm,
  disarm,
  openSettings,
};
