import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiFailure } from '@poc/core';
import { driverApi } from '../src/api/client';
import { createAttemptGuard } from '../src/core/attemptGuard';
import { applyRideVersion, parseRideResponse } from '../src/core/model';
import { shouldApplyDriverRestoreSnapshot } from '../src/core/stage';
import {
  isStaleDriverProfileConflict,
  isStaleDriverStatusConflict,
  profileFrom,
} from '../src/core/profile';
import { isRideStatusConflict } from '../src/core/stage';
import { toggleDriverOnline, shouldRunBackgroundTracking } from '../src/features/online/onlineFlow';
import { loadDriverProfile, saveDriverProfile } from '../src/features/profile/profileFlow';
import { submitRideStatusTransition } from '../src/features/trip/rideStatusFlow';

function failure(status: number, code: string, message: string): ApiFailure {
  return new ApiFailure({ status, code, message, retryable: false });
}

const STALE_MESSAGE = 'driver profile was modified; refresh and retry';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (cause: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('driver conflict classification', () => {
  it('classifies only the documented stale driver profile/status 409 as a stale version', () => {
    const stale = failure(409, 'CONFLICT', STALE_MESSAGE);
    expect(isStaleDriverProfileConflict(stale)).toBe(true);
    expect(isStaleDriverStatusConflict(stale)).toBe(true);
    expect(isStaleDriverProfileConflict(failure(409, 'CONFLICT', '  Driver profile was modified; refresh and retry ')))
      .toBe(true);

    const rideConflict = failure(409, 'CONFLICT', 'ride state changed, please retry');
    expect(isStaleDriverProfileConflict(rideConflict)).toBe(false);
    expect(isStaleDriverStatusConflict(rideConflict)).toBe(false);
    expect(isStaleDriverProfileConflict(failure(409, 'IDEMPOTENCY_KEY_REUSED', STALE_MESSAGE))).toBe(false);
    expect(isStaleDriverProfileConflict(failure(400, 'BAD_REQUEST', STALE_MESSAGE))).toBe(false);
    expect(isStaleDriverProfileConflict(new Error('offline'))).toBe(false);
  });

  it('classifies ride status 400/409 as ride conflicts, not stale versions', () => {
    expect(isRideStatusConflict(failure(400, 'BAD_REQUEST', 'invalid status transition'))).toBe(true);
    expect(isRideStatusConflict(failure(409, 'CONFLICT', 'ride state changed, please retry'))).toBe(true);
    expect(isRideStatusConflict(failure(409, 'CONFLICT', STALE_MESSAGE))).toBe(true);
    expect(isRideStatusConflict(failure(500, 'INTERNAL', 'failed to update ride status'))).toBe(false);
    expect(isStaleDriverProfileConflict(failure(409, 'CONFLICT', 'ride state changed, please retry'))).toBe(false);
  });

  it('guards double submits with a synchronous single-flight attempt guard', () => {
    const guard = createAttemptGuard();
    expect(guard.begin()).toBe(true);
    expect(guard.begin()).toBe(false);
    guard.end();
    expect(guard.begin()).toBe(true);
    guard.end();
  });
});

describe('driver optimistic concurrency API facade', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  function captureFetch() {
    const calls: Array<{ url: string; method: string; body: unknown; headers: Headers }> = [];
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      calls.push({
        url,
        method: init?.method ?? 'GET',
        body: typeof init?.body === 'string' ? JSON.parse(init.body) as unknown : undefined,
        headers: new Headers(init?.headers),
      });
      return new Response(JSON.stringify({ driver: { status: 'online', version: 4 } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;
    return calls;
  }

  it('sends expected_version in the driver profile and status bodies only when provided', async () => {
    const calls = captureFetch();
    await driverApi.updateDriverProfile({ first_name: 'Ada', last_name: 'Lovelace' }, 3);
    await driverApi.setOnline('online', 3);
    await driverApi.setOnline('offline');

    expect(calls[0]?.url).toContain('/api/v1/driver/me');
    expect(calls[0]?.method).toBe('PUT');
    expect(calls[0]?.body).toEqual({
      first_name: 'Ada',
      last_name: 'Lovelace',
      expected_version: 3,
    });
    expect(calls[0]?.url).not.toContain('expected_version=');

    expect(calls[1]?.url).toContain('/api/v1/driver/me/status');
    expect(calls[1]?.method).toBe('PUT');
    expect(calls[1]?.body).toEqual({ status: 'online', expected_version: 3 });

    expect(calls[2]?.body).toEqual({ status: 'offline' });
  });

  it('never sends expected_version to the ride status endpoint', async () => {
    let captured: { url: string; method: string; body: unknown; key: string | null } | undefined;
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const headers = new Headers(init?.headers);
      captured = {
        url,
        method: init?.method ?? 'GET',
        body: typeof init?.body === 'string' ? JSON.parse(init.body) as unknown : undefined,
        key: headers.get('Idempotency-Key'),
      };
      return new Response(JSON.stringify({ ride: { id: 'ride-1', status: 'in_progress', version: 5 } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    await driverApi.setRideStatus('ride-1', 'in_progress');
    expect(captured?.url).toContain('/api/v1/driver/rides/ride-1/status');
    expect(captured?.url).not.toContain('expected_version');
    expect(captured?.method).toBe('PUT');
    expect(captured?.body).toEqual({ status: 'in_progress' });
    expect(captured?.key).toBeTruthy();
  });
});

describe('driver profile save/refresh flow', () => {
  it('sends the last server version and applies the returned profile version on success', async () => {
    const updateDriverProfile = vi.fn().mockResolvedValue({
      driver: { first_name: 'Ada', last_name: 'Lovelace', version: 5 },
    });
    const outcome = await saveDriverProfile({
      updateDriverProfile,
      isCurrent: () => true,
    }, { name: 'Ada Lovelace', photoUrl: 'https://example.com/a.png', expectedVersion: 4 });

    expect(outcome.kind).toBe('saved');
    expect(updateDriverProfile).toHaveBeenCalledTimes(1);
    expect(updateDriverProfile).toHaveBeenCalledWith({
      first_name: 'Ada',
      last_name: 'Lovelace',
      photo_url: 'https://example.com/a.png',
      expected_version: 4,
    }, 4);
    if (outcome.kind === 'saved') {
      expect(profileFrom(outcome.response).version).toBe(5);
    }
  });

  it('surfaces a stale 409 message verbatim without auto-retrying, then refreshes only on request', async () => {
    const updateDriverProfile = vi.fn().mockRejectedValue(failure(409, 'CONFLICT', STALE_MESSAGE));
    const outcome = await saveDriverProfile({
      updateDriverProfile,
      isCurrent: () => true,
    }, { name: 'Draft Name', expectedVersion: 4 });

    expect(outcome).toEqual({ kind: 'stale', message: STALE_MESSAGE });
    expect(updateDriverProfile).toHaveBeenCalledTimes(1);

    const getDriverMe = vi.fn().mockResolvedValue({
      driver: { first_name: 'Server', last_name: 'Name', version: 6 },
    });
    const refreshed = await loadDriverProfile({ getDriverMe, isCurrent: () => true });
    expect(getDriverMe).toHaveBeenCalledTimes(1);
    expect(updateDriverProfile).toHaveBeenCalledTimes(1);
    expect(refreshed.kind).toBe('loaded');
    if (refreshed.kind === 'loaded') {
      expect(profileFrom(refreshed.response).version).toBe(6);
    }
  });

  it('does not misclassify a contextual 409 as stale and ignores late responses', async () => {
    const contextual = await saveDriverProfile({
      updateDriverProfile: vi.fn().mockRejectedValue(failure(409, 'CONFLICT', 'ride state changed, please retry')),
      isCurrent: () => true,
    }, { name: 'Draft', expectedVersion: 1 });
    expect(contextual).toEqual({ kind: 'error', message: 'ride state changed, please retry' });

    let current = true;
    const pendingSave = deferred<unknown>();
    const lateSave = saveDriverProfile({
      updateDriverProfile: () => pendingSave.promise,
      isCurrent: () => current,
    }, { name: 'Draft', expectedVersion: 1 });
    current = false;
    pendingSave.resolve({ driver: { version: 2 } });
    await expect(lateSave).resolves.toEqual({ kind: 'ignored' });

    let loadCurrent = true;
    const pendingLoad = deferred<unknown>();
    const lateLoad = loadDriverProfile({
      getDriverMe: () => pendingLoad.promise,
      isCurrent: () => loadCurrent,
    });
    loadCurrent = false;
    pendingLoad.resolve({ driver: { version: 7 } });
    await expect(lateLoad).resolves.toEqual({ kind: 'ignored' });
  });
});

describe('driver online/offline status convergence', () => {
  it('sends expected_version and converges to the authoritative returned status/version', async () => {
    const setOnline = vi.fn().mockResolvedValue({
      driver: { status: 'online', version: 4 },
    });
    const getDriverMe = vi.fn();
    const outcome = await toggleDriverOnline({ setOnline, getDriverMe }, { online: false, version: 3 });

    expect(setOnline).toHaveBeenCalledWith('online', 3);
    expect(getDriverMe).not.toHaveBeenCalled();
    expect(outcome).toEqual({ kind: 'confirmed', online: true, version: 4 });
  });

  it('on a stale go-online 409 stays offline, refreshes authoritative state, shows the message, and never loops', async () => {
    const setOnline = vi.fn().mockRejectedValue(failure(409, 'CONFLICT', STALE_MESSAGE));
    const getDriverMe = vi.fn().mockResolvedValue({ driver: { status: 'offline', version: 9 } });

    const outcome = await toggleDriverOnline({ setOnline, getDriverMe }, { online: false, version: 3 });
    expect(outcome).toEqual({
      kind: 'stale',
      online: false,
      version: 9,
      message: STALE_MESSAGE,
    });
    expect(setOnline).toHaveBeenCalledTimes(1);
    expect(setOnline).toHaveBeenCalledWith('online', 3);
    expect(getDriverMe).toHaveBeenCalledTimes(1);
    // Background tracking is never armed for the rejected target state.
    expect(shouldRunBackgroundTracking(true, outcome.kind === 'ignored' ? true : outcome.online)).toBe(false);

    // Explicit user retry after refresh uses the new version and target.
    setOnline.mockResolvedValueOnce({ driver: { status: 'online', version: 10 } });
    expect((await toggleDriverOnline({ setOnline, getDriverMe }, { online: false, version: 9 })).kind)
      .toBe('confirmed');
    expect(setOnline).toHaveBeenLastCalledWith('online', 9);
  });

  it('on a stale go-offline 409 converges online to the authoritative status', async () => {
    const setOnline = vi.fn().mockRejectedValue(failure(409, 'CONFLICT', STALE_MESSAGE));
    const getDriverMe = vi.fn().mockResolvedValue({ driver: { status: 'online', version: 5 } });

    const outcome = await toggleDriverOnline({ setOnline, getDriverMe }, { online: true, version: 4 });
    expect(outcome).toEqual({
      kind: 'stale',
      online: true,
      version: 5,
      message: STALE_MESSAGE,
    });
    expect(setOnline).toHaveBeenCalledWith('offline', 4);
    expect(setOnline).toHaveBeenCalledTimes(1);
  });

  it('keeps the current state when refresh fails or the conflict is contextual, and ignores late responses', async () => {
    const refreshFailed = await toggleDriverOnline({
      setOnline: vi.fn().mockRejectedValue(failure(409, 'CONFLICT', STALE_MESSAGE)),
      getDriverMe: vi.fn().mockRejectedValue(new Error('offline')),
    }, { online: false, version: 2 });
    expect(refreshFailed).toEqual({
      kind: 'stale',
      online: false,
      version: 2,
      message: STALE_MESSAGE,
    });

    const getDriverMe = vi.fn();
    const contextual = await toggleDriverOnline({
      setOnline: vi.fn().mockRejectedValue(failure(409, 'CONFLICT', 'ride state changed, please retry')),
      getDriverMe,
    }, { online: true, version: 2 });
    expect(contextual).toEqual({
      kind: 'error',
      online: true,
      version: 2,
      message: 'ride state changed, please retry',
    });
    expect(getDriverMe).not.toHaveBeenCalled();

    let current = true;
    const pending = deferred<unknown>();
    const late = toggleDriverOnline({
      setOnline: () => pending.promise,
      getDriverMe,
      isCurrent: () => current,
    }, { online: false, version: 1 });
    current = false;
    pending.resolve({ driver: { status: 'online', version: 2 } });
    await expect(late).resolves.toEqual({ kind: 'ignored' });
  });
});

describe('driver ride status conflict convergence', () => {
  const RIDE_RESPONSE = {
    ride: {
      id: 'ride-1',
      status: 'in_progress',
      version: 6,
      pickup_lat: 1,
      pickup_lng: 2,
    },
    stops: [],
  };

  it('applies the confirmed ride status and version from the PUT response', async () => {
    const setRideStatus = vi.fn().mockResolvedValue(RIDE_RESPONSE);
    const getCurrentRide = vi.fn();
    const result = await submitRideStatusTransition({
      setRideStatus,
      getCurrentRide,
    }, { rideId: 'ride-1', status: 'in_progress', isCurrent: () => true });

    expect(setRideStatus).toHaveBeenCalledWith('ride-1', 'in_progress');
    expect(getCurrentRide).not.toHaveBeenCalled();
    expect(result.kind).toBe('ride');
    if (result.kind === 'ride') {
      expect(result.ride.status).toBe('in_progress');
      expect(result.ride.version).toBe(6);
    }
  });

  it('converges from GET /driver/rides/current on 409 and 400 without optimistic stage jumps', async () => {
    for (const status of [409, 400]) {
      const setRideStatus = vi.fn().mockRejectedValue(failure(
        status,
        status === 409 ? 'CONFLICT' : 'BAD_REQUEST',
        status === 409 ? 'ride state changed, please retry' : 'invalid status transition',
      ));
      const getCurrentRide = vi.fn().mockResolvedValue({
        ride: { id: 'ride-1', status: 'driver_arrived', version: 7 },
        stops: [],
      });
      const result = await submitRideStatusTransition({
        setRideStatus,
        getCurrentRide,
      }, { rideId: 'ride-1', status: 'in_progress', isCurrent: () => true });

      expect(setRideStatus).toHaveBeenCalledTimes(1);
      expect(getCurrentRide).toHaveBeenCalledTimes(1);
      expect(result.kind).toBe('ride');
      if (result.kind === 'ride') {
        expect(result.ride.status).toBe('driver_arrived');
        expect(result.ride.version).toBe(7);
        expect(result.message).toBe(status === 409 ? 'ride state changed, please retry' : 'invalid status transition');
      }
    }
  });

  it('does not converge on a 5xx and preserves the API message', async () => {
    const getCurrentRide = vi.fn();
    const result = await submitRideStatusTransition({
      setRideStatus: vi.fn().mockRejectedValue(failure(500, 'INTERNAL', 'failed to update ride status')),
      getCurrentRide,
    }, { rideId: 'ride-1', status: 'completed', isCurrent: () => true });
    expect(result).toEqual({ kind: 'error', message: 'failed to update ride status' });
    expect(getCurrentRide).not.toHaveBeenCalled();
  });

  it('clears when the server has no current ride but never resurrects an exited ride', async () => {
    const cleared = await submitRideStatusTransition({
      setRideStatus: vi.fn().mockRejectedValue(failure(409, 'CONFLICT', 'ride state changed, please retry')),
      getCurrentRide: vi.fn().mockResolvedValue({ ride: null }),
    }, { rideId: 'ride-1', status: 'completed', isCurrent: () => true });
    expect(cleared).toEqual({ kind: 'cleared', message: 'ride state changed, please retry' });

    let current = true;
    const pendingWrite = deferred<unknown>();
    const late = submitRideStatusTransition({
      setRideStatus: () => pendingWrite.promise,
      getCurrentRide: vi.fn().mockResolvedValue({ ride: { id: 'ride-1', status: 'completed', version: 8 } }),
    }, { rideId: 'ride-1', status: 'completed', isCurrent: () => current });
    current = false; // exited/invalidated generation
    pendingWrite.reject(failure(409, 'CONFLICT', 'ride state changed, please retry'));
    await expect(late).resolves.toEqual({ kind: 'ignored' });
  });
});

describe('ride version parsing and WS updates', () => {
  it('carries additive ride.version through authoritative parse and ignores malformed versions', () => {
    const ride = parseRideResponse({
      ride: { id: 'ride-1', status: 'accepted', version: 3 },
      stops: [],
    });
    expect(ride?.version).toBe(3);
    expect(parseRideResponse({
      ride: { id: 'ride-1', status: 'accepted', version: -1 },
      stops: [],
    })?.version).toBeUndefined();
    expect(parseRideResponse({
      ride: { id: 'ride-1', status: 'accepted', version: '3' },
      stops: [],
    })?.version).toBeUndefined();
  });

  it('applies a WS version only to the matching active ride and never downgrades it', () => {
    const ride = { id: 'ride-1', status: 'accepted', version: 3, stops: [] };
    expect(applyRideVersion(ride, 'ride-1', 4)).toEqual({ ...ride, version: 4 });
    expect(applyRideVersion(ride, 'ride-1', 3)).toBe(ride);
    expect(applyRideVersion(ride, 'ride-1', 2)).toBe(ride);
    expect(applyRideVersion(ride, 'ride-2', 4)).toBe(ride);
    expect(applyRideVersion(ride, 'ride-1', undefined)).toBe(ride);
    expect(applyRideVersion(ride, 'ride-1', -1)).toBe(ride);
    expect(applyRideVersion(null, 'ride-1', 4)).toBeNull();
  });

  it('rejects stale reconnect snapshots that would roll back WS stage/version', () => {
    const current = { id: 'ride-1', status: 'accepted', version: 5, stops: [] };
    const olderVersion = { id: 'ride-1', status: 'in_progress', version: 4, stops: [] };
    const olderStage = { id: 'ride-1', status: 'accepted', version: 6, stops: [] };
    const newer = { id: 'ride-1', status: 'in_progress', version: 6, stops: [] };
    expect(shouldApplyDriverRestoreSnapshot(current, 'in_progress', olderVersion)).toBe(false);
    expect(shouldApplyDriverRestoreSnapshot(current, 'in_progress', olderStage)).toBe(false);
    expect(shouldApplyDriverRestoreSnapshot(current, 'enroute', newer)).toBe(true);
    expect(shouldApplyDriverRestoreSnapshot(current, 'none', newer)).toBe(false);
    expect(shouldApplyDriverRestoreSnapshot(
      { ...current, status: 'cancelled' },
      'none',
      newer,
    )).toBe(false);
    expect(shouldApplyDriverRestoreSnapshot(null, 'none', newer)).toBe(true);
  });
});
