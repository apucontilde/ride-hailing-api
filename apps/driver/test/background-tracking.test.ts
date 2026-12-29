import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import {
  BACKGROUND_LOCATION_TASK,
  BACKGROUND_STATE_KEY,
  FOREGROUND_NOTIFICATION_BODY,
  FOREGROUND_NOTIFICATION_TITLE,
  armBackgroundState,
  backgroundNoticeFor,
  backgroundStateToPublishState,
  completeBackgroundPublishFailure,
  completeBackgroundPublishSuccess,
  disarmBackgroundState,
  initialBackgroundState,
  isActionableBackgroundNotice,
  onlineWaitingMessage,
  parseBackgroundState,
  planBackgroundPublish,
  publishStateToBackgroundState,
  serializeBackgroundState,
  unsupportedBackgroundPermissions,
  type BackgroundTrackingPermissions,
} from '../src/core/backgroundTracking';
import {
  LOCATION_HEARTBEAT_MS,
  LOCATION_PUBLISH_MIN_INTERVAL_MS,
  MAX_PENDING_LOCATION_FIXES,
  LocationPublishController,
  completePublishFailure,
  completePublishSuccess,
  initialPublishState,
  isPublishableFix,
  recordFix,
  requestPublish,
} from '@poc/core';

const ANDROID_GRANTED: BackgroundTrackingPermissions = {
  platform: 'android',
  supported: true,
  foregroundLocation: 'granted',
  backgroundLocation: 'granted',
  notifications: 'granted',
};

const FIX = { lat: 40.713, lng: -74.006 };
const NEXT_FIX = { lat: 40.714, lng: -74.007 };

describe('background permissions and notice copy', () => {
  it('shows no notice while offline or when every Android permission is granted', () => {
    expect(backgroundNoticeFor({ permissions: ANDROID_GRANTED, online: false })).toEqual({
      kind: 'none',
      title: '',
      message: '',
    });
    expect(backgroundNoticeFor({ permissions: ANDROID_GRANTED, online: true })).toEqual({
      kind: 'none',
      title: '',
      message: '',
    });
    expect(isActionableBackgroundNotice(backgroundNoticeFor({ permissions: ANDROID_GRANTED, online: true })))
      .toBe(false);
  });

  it('reports web/iOS as unsupported honestly without an action', () => {
    for (const platform of ['web', 'ios'] as const) {
      const notice = backgroundNoticeFor({
        permissions: unsupportedBackgroundPermissions(platform),
        online: true,
      });
      expect(notice.kind).toBe('unsupported');
      expect(notice.message).toContain('Android only');
      expect(notice.action).toBeUndefined();
      expect(isActionableBackgroundNotice(notice)).toBe(false);
    }
  });

  it('explains the first-run background-location need with a settings deep-link', () => {
    const notice = backgroundNoticeFor({
      permissions: { ...ANDROID_GRANTED, backgroundLocation: 'denied' },
      online: true,
    });
    expect(notice.kind).toBe('background-location-denied');
    expect(notice.title).toBe('Keep tracking in the background');
    expect(notice.message).toMatch(/all the time/i);
    expect(notice.message).toMatch(/only while you are online/i);
    expect(notice.actionLabel).toBe('Open settings');
    expect(notice.action).toBe('settings');
    expect(isActionableBackgroundNotice(notice)).toBe(true);
  });

  it('prioritizes location denied, then notifications denied, and offers retry on error', () => {
    const locationDenied = backgroundNoticeFor({
      permissions: {
        ...ANDROID_GRANTED,
        foregroundLocation: 'denied',
        backgroundLocation: 'denied',
        notifications: 'denied',
      },
      online: true,
    });
    expect(locationDenied.kind).toBe('location-denied');
    expect(locationDenied.action).toBe('settings');

    const notificationsDenied = backgroundNoticeFor({
      permissions: { ...ANDROID_GRANTED, notifications: 'denied' },
      online: true,
    });
    expect(notificationsDenied.kind).toBe('notifications-denied');
    expect(notificationsDenied.actionLabel).toBe('Open settings');
    expect(notificationsDenied.action).toBe('settings');

    const failure = backgroundNoticeFor({
      permissions: ANDROID_GRANTED,
      online: true,
      error: true,
    });
    expect(failure.kind).toBe('error');
    expect(failure.actionLabel).toBe('Try again');
    expect(failure.action).toBe('retry');
    expect(failure.message).toMatch(/while the app is open/i);
  });

  it('keeps the existing web waiting copy and updates it only when background tracking runs', () => {
    expect(onlineWaitingMessage(false)).toBe(
      'Keep the app open. Accept or pass explicitly when an offer arrives.',
    );
    expect(onlineWaitingMessage(true)).toMatch(/background the app/i);
  });
});

describe('background persisted state', () => {
  it('round-trips armed state, last fix, attempt clock, and pending fixes', () => {
    const armed = armBackgroundState(initialBackgroundState(), FIX);
    const state = {
      ...armed,
      lastAttemptAtMs: 1_000,
      pending: [NEXT_FIX],
    };
    expect(parseBackgroundState(serializeBackgroundState(state))).toEqual(state);
  });

  it('fails closed on malformed, invalid, out-of-range, or offline JSON', () => {
    expect(parseBackgroundState(null)).toEqual(initialBackgroundState());
    expect(parseBackgroundState('')).toEqual(initialBackgroundState());
    expect(parseBackgroundState('{')).toEqual(initialBackgroundState());
    expect(parseBackgroundState('[]')).toEqual(initialBackgroundState());
    expect(parseBackgroundState(JSON.stringify({ armed: false, lastFix: FIX, pending: [FIX] })))
      .toEqual(initialBackgroundState());
    expect(parseBackgroundState(JSON.stringify({
      armed: true,
      lastFix: { lat: 91, lng: 0 },
      pending: [{ lat: Number.NaN, lng: 1 }, FIX],
      lastAttemptAtMs: 'yesterday',
    }))).toEqual({ armed: true, pending: [FIX] });
  });

  it('clears pending and remembered locations when disarmed', () => {
    const armed = {
      ...armBackgroundState(initialBackgroundState(), FIX),
      lastAttemptAtMs: 5_000,
      pending: [NEXT_FIX],
    };
    expect(disarmBackgroundState()).toEqual({ armed: false, pending: [] });
    expect(armed.armed).toBe(true);
  });

  it('converts between background and publish state without inventing fixes', () => {
    const state = {
      ...armBackgroundState(initialBackgroundState(), FIX),
      lastAttemptAtMs: 2_000,
      pending: [NEXT_FIX],
    };
    const publish = backgroundStateToPublishState(state);
    expect(publish).toMatchObject({
      lastFix: FIX,
      pending: [NEXT_FIX],
      lastAttemptAtMs: 2_000,
      inFlight: false,
    });
    expect(publishStateToBackgroundState(publish, true)).toEqual(state);
  });
});

describe('location publish contract', () => {
  it('rejects non-finite and out-of-range fixes', () => {
    expect(isPublishableFix(FIX)).toBe(true);
    expect(isPublishableFix({ lat: 40.713, lng: -74.006, heading: 90, speed: 0 })).toBe(true);
    expect(isPublishableFix(undefined)).toBe(false);
    expect(isPublishableFix({ lat: Number.NaN, lng: 1 })).toBe(false);
    expect(isPublishableFix({ lat: 91, lng: 1 })).toBe(false);
    expect(isPublishableFix({ lat: 1, lng: -181 })).toBe(false);
    expect(isPublishableFix({ lat: 1, lng: 1, heading: Number.NaN })).toBe(false);
  });

  it('throttles to >=5 s, skips offline/in-flight, and allows an explicit force', () => {
    let state = recordFix(initialPublishState(), FIX);
    expect(requestPublish(state, 1_000, { online: false })).toMatchObject({
      kind: 'skip',
      reason: 'offline',
    });
    expect(requestPublish(initialPublishState(), 1_000)).toMatchObject({
      kind: 'skip',
      reason: 'no-fix',
    });

    const first = requestPublish(state, 1_000);
    expect(first.kind).toBe('send');
    if (first.kind !== 'send') return;
    expect(first.fixes).toEqual([FIX]);
    expect(first.batch).toBe(false);
    state = completePublishSuccess(first.state, first.fixes);

    expect(requestPublish(state, 1_000 + LOCATION_PUBLISH_MIN_INTERVAL_MS - 1)).toMatchObject({
      kind: 'skip',
      reason: 'throttled',
    });
    expect(requestPublish(state, 1_000 + LOCATION_PUBLISH_MIN_INTERVAL_MS)).toMatchObject({
      kind: 'skip',
      reason: 'stationary',
    });
    expect(requestPublish(recordFix(state, NEXT_FIX), 1_000 + LOCATION_PUBLISH_MIN_INTERVAL_MS))
      .toMatchObject({ kind: 'send' });
    expect(requestPublish(state, 1_000 + LOCATION_HEARTBEAT_MS)).toMatchObject({ kind: 'send' });
    expect(requestPublish(state, 1_001, { force: true })).toMatchObject({ kind: 'send' });

    const inFlight = requestPublish(state, 10_000, { force: true });
    expect(inFlight.kind).toBe('send');
    if (inFlight.kind === 'send') {
      expect(requestPublish(inFlight.state, 20_000, { force: true })).toMatchObject({
        kind: 'skip',
        reason: 'in-flight',
      });
    }
  });

  it('buffers failed fixes and flushes them as one batch on recovery, bounded', () => {
    let state = recordFix(initialPublishState(), FIX);
    const first = requestPublish(state, 1_000);
    expect(first.kind).toBe('send');
    if (first.kind !== 'send') return;
    state = completePublishFailure(first.state, first.fixes);
    expect(state.pending).toEqual([FIX]);
    expect(state.inFlight).toBe(false);

    state = recordFix(state, NEXT_FIX);
    const recovery = requestPublish(state, 6_000);
    expect(recovery.kind).toBe('send');
    if (recovery.kind !== 'send') return;
    expect(recovery.fixes).toEqual([FIX, NEXT_FIX]);
    expect(recovery.batch).toBe(true);

    let many = state;
    for (let index = 0; index < MAX_PENDING_LOCATION_FIXES + 5; index += 1) {
      many = recordFix(many, { lat: 40 + index / 10_000, lng: -74 });
    }
    const overflow = requestPublish(many, 60_000, { force: true });
    expect(overflow.kind).toBe('send');
    if (overflow.kind === 'send') {
      expect(overflow.fixes.length).toBeLessThanOrEqual(MAX_PENDING_LOCATION_FIXES);
      expect(overflow.fixes[overflow.fixes.length - 1]).toEqual(many.lastFix);
    }
  });

  it('controller publishes, batches failures, republishes on resume, and ignores stale resets', async () => {
    const publish = vi.fn().mockResolvedValue(undefined);
    const publishBatch = vi.fn().mockResolvedValue(undefined);
    let clock = 1_000;
    const controller = new LocationPublishController(
      { publish, publishBatch },
      { now: () => clock },
    );

    expect(await controller.publish(FIX, { online: true })).toBe(true);
    expect(publish).toHaveBeenCalledTimes(1);
    expect(controller.lastFix()).toEqual(FIX);

    clock = 2_000;
    expect(await controller.publish(NEXT_FIX, { online: true })).toBe(false);
    expect(publish).toHaveBeenCalledTimes(1);
    expect(controller.lastFix()).toEqual(NEXT_FIX);

    publish.mockRejectedValueOnce(new Error('offline'));
    expect(await controller.republish({ online: true })).toBe(false);
    expect(controller.current().pending).toEqual([NEXT_FIX]);

    clock = 10_000;
    expect(await controller.publish(FIX, { online: true })).toBe(true);
    expect(publishBatch).toHaveBeenCalledWith([NEXT_FIX, FIX]);

    publish.mockClear();
    const pendingPublish = controller.republish({ online: true });
    controller.reset();
    expect(await pendingPublish).toBe(false);
    expect(controller.current()).toEqual(initialPublishState());
    expect(await controller.publish(FIX, { online: false })).toBe(false);
    expect(controller.current()).toEqual(initialPublishState());
    expect(publish).toHaveBeenCalledTimes(1);
    expect(publish).toHaveBeenCalledWith(FIX);
  });

  it('never publishes disarmed background state and clears pending on success', () => {
    const disarmed = planBackgroundPublish(initialBackgroundState(), FIX, 1_000);
    expect(disarmed.request).toMatchObject({ kind: 'skip', reason: 'offline' });
    expect(disarmed.state).toEqual(initialBackgroundState());

    const armed = armBackgroundState(initialBackgroundState(), FIX);
    const first = planBackgroundPublish(armed, FIX, 1_000);
    expect(first.request.kind).toBe('send');
    if (first.request.kind !== 'send') return;
    expect(first.state).toMatchObject({ armed: true, lastFix: FIX });
    expect(first.state.pending).toEqual([]);

    const failed = completeBackgroundPublishFailure(first.state, first.request.fixes);
    expect(failed.pending).toEqual([FIX]);
    const recovered = planBackgroundPublish(failed, NEXT_FIX, 6_000);
    expect(recovered.request).toMatchObject({ kind: 'send', batch: true });
    if (recovered.request.kind !== 'send') return;
    expect(recovered.request.fixes).toEqual([FIX, NEXT_FIX]);

    const succeeded = completeBackgroundPublishSuccess(recovered.state, recovered.request.fixes);
    expect(succeeded).toMatchObject({ armed: true, lastFix: NEXT_FIX, pending: [] });
  });
});

describe('web background wrapper and Android config', () => {
  it('reports web as unsupported without pretending to run a service', async () => {
    const web = await import('../src/core/backgroundLocation.web');
    expect(await web.getPermissions()).toMatchObject({ platform: 'web', supported: false });
    expect(await web.getLastFix()).toBeUndefined();
    expect(await web.arm()).toMatchObject({ kind: 'unsupported' });
    await expect(web.disarm()).resolves.toBeUndefined();
    await expect(web.openSettings()).resolves.toBeUndefined();
    await expect(web.noteForegroundPublish()).resolves.toBeUndefined();
  });

  it('couples background location and foreground-service permissions in the driver config', () => {
    const appConfig = JSON.parse(readFileSync('apps/driver/app.json', 'utf8')) as {
      expo: {
        plugins: unknown[];
        android?: { package?: string; permissions?: string[] };
      };
    };
    expect(appConfig.expo.android?.package).toBe('com.ridehailing.poc.driver');
    expect(appConfig.expo.android?.permissions).toContain('android.permission.POST_NOTIFICATIONS');
    const locationPlugin = appConfig.expo.plugins.find(
      (plugin) => Array.isArray(plugin) && plugin[0] === 'expo-location',
    );
    expect(locationPlugin).toEqual([
      'expo-location',
      {
        isAndroidBackgroundLocationEnabled: true,
        isAndroidForegroundServiceEnabled: true,
      },
    ]);
    expect(appConfig.expo.plugins).toContain('expo-notifications');
    expect(BACKGROUND_LOCATION_TASK.length).toBeGreaterThan(0);
    expect(BACKGROUND_STATE_KEY.length).toBeGreaterThan(0);
    expect(FOREGROUND_NOTIFICATION_TITLE.length).toBeGreaterThan(0);
    expect(FOREGROUND_NOTIFICATION_BODY).toMatch(/online/i);
  });
});
