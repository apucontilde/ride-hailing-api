import {
  MAX_PENDING_LOCATION_FIXES,
  completePublishFailure,
  completePublishSuccess,
  initialPublishState,
  isPublishableFix,
  normalizeFix,
  recordFix,
  requestPublish,
  type LocationPublishState,
  type PublishRequest,
  type PublishRequestOptions,
} from '@poc/core';
import type { PositionFix } from './model';

export const BACKGROUND_LOCATION_TASK = 'ride-hailing-driver-background-location';
export const BACKGROUND_STATE_KEY = 'poc.driver.background.v1';

export const FOREGROUND_NOTIFICATION_TITLE = 'Ride Hailing Driver';
export const FOREGROUND_NOTIFICATION_BODY =
  'You are online. Your location is shared with dispatch until you go offline.';

export interface BackgroundTrackingState {
  readonly armed: boolean;
  readonly lastFix?: PositionFix;
  readonly lastAttemptAtMs?: number;
  readonly lastPublishedAtMs?: number;
  readonly lastPublishedFix?: PositionFix;
  readonly pending: readonly PositionFix[];
}

export function initialBackgroundState(): BackgroundTrackingState {
  return { armed: false, pending: [] };
}

function parseFix(value: unknown): PositionFix | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  if (typeof record.lat !== 'number' || typeof record.lng !== 'number') return undefined;
  const fix: PositionFix = {
    lat: record.lat,
    lng: record.lng,
    ...(typeof record.accuracy === 'number' ? { accuracy: record.accuracy } : {}),
    ...(typeof record.heading === 'number' ? { heading: record.heading } : {}),
    ...(typeof record.speed === 'number' ? { speed: record.speed } : {}),
    ...(typeof record.timestamp === 'number' ? { timestamp: record.timestamp } : {}),
  };
  return isPublishableFix(fix) ? normalizeFix(fix) : undefined;
}

/** Persisted state is untrusted JSON: malformed or out-of-range values fail closed. */
export function parseBackgroundState(raw: string | null | undefined): BackgroundTrackingState {
  if (!raw) return initialBackgroundState();
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return initialBackgroundState();
    }
    const record = parsed as Record<string, unknown>;
    if (record.armed !== true) return initialBackgroundState();
    const lastFix = parseFix(record.lastFix);
    const lastAttemptAtMs = typeof record.lastAttemptAtMs === 'number' && Number.isFinite(record.lastAttemptAtMs)
      ? record.lastAttemptAtMs
      : undefined;
    const lastPublishedAtMs = typeof record.lastPublishedAtMs === 'number' && Number.isFinite(record.lastPublishedAtMs)
      ? record.lastPublishedAtMs
      : undefined;
    const lastPublishedFix = parseFix(record.lastPublishedFix);
    const pending = Array.isArray(record.pending)
      ? record.pending.map(parseFix).filter((fix): fix is PositionFix => fix !== undefined).slice(-MAX_PENDING_LOCATION_FIXES)
      : [];
    return {
      armed: true,
      pending,
      ...(lastFix === undefined ? {} : { lastFix }),
      ...(lastAttemptAtMs === undefined ? {} : { lastAttemptAtMs }),
      ...(lastPublishedAtMs === undefined ? {} : { lastPublishedAtMs }),
      ...(lastPublishedFix === undefined ? {} : { lastPublishedFix }),
    };
  } catch {
    return initialBackgroundState();
  }
}

export function serializeBackgroundState(state: BackgroundTrackingState): string {
  const payload = {
    armed: state.armed,
    ...(state.lastFix === undefined ? {} : { lastFix: state.lastFix }),
    ...(state.lastAttemptAtMs === undefined ? {} : { lastAttemptAtMs: state.lastAttemptAtMs }),
    ...(state.lastPublishedAtMs === undefined ? {} : { lastPublishedAtMs: state.lastPublishedAtMs }),
    ...(state.lastPublishedFix === undefined ? {} : { lastPublishedFix: state.lastPublishedFix }),
    pending: state.pending,
  };
  return JSON.stringify(payload);
}

export function armBackgroundState(
  state: BackgroundTrackingState = initialBackgroundState(),
  lastFix?: PositionFix,
): BackgroundTrackingState {
  const normalized = isPublishableFix(lastFix) ? normalizeFix(lastFix) : state.lastFix;
  return {
    armed: true,
    pending: state.pending,
    ...(normalized === undefined ? {} : { lastFix: normalized }),
    ...(state.lastAttemptAtMs === undefined ? {} : { lastAttemptAtMs: state.lastAttemptAtMs }),
    ...(state.lastPublishedAtMs === undefined ? {} : { lastPublishedAtMs: state.lastPublishedAtMs }),
    ...(state.lastPublishedFix === undefined ? {} : { lastPublishedFix: state.lastPublishedFix }),
  };
}

/** Stopping the service also drops pending/remembered locations (offline privacy). */
export function disarmBackgroundState(): BackgroundTrackingState {
  return initialBackgroundState();
}

export function backgroundStateToPublishState(state: BackgroundTrackingState): LocationPublishState {
  return {
    ...initialPublishState(),
    pending: state.pending,
    ...(state.lastFix === undefined ? {} : { lastFix: state.lastFix }),
    ...(state.lastAttemptAtMs === undefined ? {} : { lastAttemptAtMs: state.lastAttemptAtMs }),
    ...(state.lastPublishedAtMs === undefined ? {} : { lastPublishedAtMs: state.lastPublishedAtMs }),
    ...(state.lastPublishedFix === undefined ? {} : { lastPublishedFix: state.lastPublishedFix }),
  };
}

export function publishStateToBackgroundState(
  state: LocationPublishState,
  armed: boolean,
): BackgroundTrackingState {
  return {
    armed,
    pending: state.pending,
    ...(state.lastFix === undefined ? {} : { lastFix: state.lastFix }),
    ...(state.lastAttemptAtMs === undefined ? {} : { lastAttemptAtMs: state.lastAttemptAtMs }),
    ...(state.lastPublishedAtMs === undefined ? {} : { lastPublishedAtMs: state.lastPublishedAtMs }),
    ...(state.lastPublishedFix === undefined ? {} : { lastPublishedFix: state.lastPublishedFix }),
  };
}

export interface BackgroundPublishPlan {
  readonly state: BackgroundTrackingState;
  readonly request: PublishRequest;
}

/** Include a new fix in the persisted state and plan the throttled/batched send. */
export function planBackgroundPublish(
  state: BackgroundTrackingState,
  fix: PositionFix | undefined,
  nowMs: number,
  options: PublishRequestOptions = {},
): BackgroundPublishPlan {
  if (!state.armed) {
    const offline = backgroundStateToPublishState(state);
    return { state, request: { kind: 'skip', state: offline, reason: 'offline' } };
  }
  let publishState = backgroundStateToPublishState(state);
  if (fix !== undefined && isPublishableFix(fix)) publishState = recordFix(publishState, fix);
  const request = requestPublish(publishState, nowMs, {
    ...options,
    online: state.armed && options.online !== false,
  });
  return {
    request,
    state: publishStateToBackgroundState(request.state, state.armed),
  };
}

export function completeBackgroundPublishSuccess(
  state: BackgroundTrackingState,
  submittedFixes: readonly PositionFix[],
): BackgroundTrackingState {
  return publishStateToBackgroundState(
    completePublishSuccess(backgroundStateToPublishState(state), submittedFixes),
    state.armed,
  );
}

export function completeBackgroundPublishFailure(
  state: BackgroundTrackingState,
  attemptedFixes: readonly PositionFix[],
): BackgroundTrackingState {
  return publishStateToBackgroundState(
    completePublishFailure(backgroundStateToPublishState(state), attemptedFixes),
    state.armed,
  );
}

export type BackgroundTrackingPlatform = 'android' | 'ios' | 'web';
export type TrackingPermissionState = 'granted' | 'denied' | 'unavailable';

export interface BackgroundTrackingPermissions {
  readonly platform: BackgroundTrackingPlatform;
  readonly supported: boolean;
  readonly foregroundLocation: TrackingPermissionState;
  readonly backgroundLocation: TrackingPermissionState;
  readonly notifications: TrackingPermissionState;
}

export function unsupportedBackgroundPermissions(
  platform: BackgroundTrackingPlatform,
): BackgroundTrackingPermissions {
  return {
    platform,
    supported: false,
    foregroundLocation: 'unavailable',
    backgroundLocation: 'unavailable',
    notifications: 'unavailable',
  };
}

export type BackgroundArmResultKind =
  | 'running'
  | 'foreground-only'
  | 'location-denied'
  | 'unsupported'
  | 'error';

export interface BackgroundArmResult {
  readonly kind: BackgroundArmResultKind;
  readonly permissions: BackgroundTrackingPermissions;
}

export interface BackgroundArmOptions {
  readonly requestPermissions?: boolean;
  readonly lastFix?: PositionFix;
}

export interface BackgroundLocationBackend {
  getPermissions(): Promise<BackgroundTrackingPermissions>;
  getLastFix(): Promise<PositionFix | undefined>;
  arm(options?: BackgroundArmOptions): Promise<BackgroundArmResult>;
  disarm(): Promise<void>;
  openSettings(): Promise<void>;
}

export type BackgroundNoticeKind =
  | 'none'
  | 'unsupported'
  | 'error'
  | 'location-denied'
  | 'background-location-denied'
  | 'notifications-denied';

export interface BackgroundNotice {
  readonly kind: BackgroundNoticeKind;
  readonly title: string;
  readonly message: string;
  readonly actionLabel?: string;
  readonly action?: 'settings' | 'retry';
}

export interface BackgroundNoticeInput {
  readonly permissions: BackgroundTrackingPermissions;
  readonly online: boolean;
  readonly error?: boolean;
}

/**
 * Honest permission/error copy for the online screen. Unsupported platforms
 * keep their existing foreground-only UI (the Online screen still says "Keep
 * the app open").
 */
export function backgroundNoticeFor(input: BackgroundNoticeInput): BackgroundNotice {
  if (!input.online) return { kind: 'none', title: '', message: '' };
  if (input.error) {
    return {
      kind: 'error',
      title: 'Background tracking unavailable',
      message: 'Location updates continue while the app is open. Try again, or check system settings.',
      actionLabel: 'Try again',
      action: 'retry',
    };
  }
  if (!input.permissions.supported || input.permissions.platform !== 'android') {
    return {
      kind: 'unsupported',
      title: 'Background tracking unavailable',
      message: 'Background tracking is available on Android only. Keep the app open while you are online.',
    };
  }
  if (input.permissions.foregroundLocation !== 'granted') {
    return {
      kind: 'location-denied',
      title: 'Location permission is off',
      message: 'Allow location access so ride offers can reach you while you are online.',
      actionLabel: 'Open settings',
      action: 'settings',
    };
  }
  if (input.permissions.backgroundLocation !== 'granted') {
    return {
      kind: 'background-location-denied',
      title: 'Keep tracking in the background',
      message:
        'Allow location access all the time so ride offers keep reaching you when the app is backgrounded or the screen is locked. Location is shared only while you are online.',
      actionLabel: 'Open settings',
      action: 'settings',
    };
  }
  if (input.permissions.notifications !== 'granted') {
    return {
      kind: 'notifications-denied',
      title: 'Notification permission is off',
      message: 'Allow notifications so Android can show the ongoing location notice while you are online.',
      actionLabel: 'Open settings',
      action: 'settings',
    };
  }
  return { kind: 'none', title: '', message: '' };
}

export function isActionableBackgroundNotice(notice: BackgroundNotice): boolean {
  return notice.kind !== 'none' && notice.kind !== 'unsupported';
}

export function onlineWaitingMessage(backgroundActive: boolean): string {
  return backgroundActive
    ? 'You can background the app or lock the screen. Accept or pass explicitly when an offer arrives.'
    : 'Keep the app open. Accept or pass explicitly when an offer arrives.';
}
