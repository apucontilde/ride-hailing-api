import { readFileSync } from 'node:fs';
import { URL as NodeURL, fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import {
  createNearbyDriversController,
  formatNearbyDriversTimer,
  NEARBY_DRIVERS_REFRESH_SECONDS,
  type NearbyDriversState,
} from '../src/features/home/nearbyDrivers';

interface FakeTimer {
  readonly at: number;
  readonly handler: () => void;
}

function createFakeClock(start = 0) {
  let current = start;
  let nextId = 1;
  const timers = new Map<number, FakeTimer>();
  return {
    now: () => current,
    setTimeout: (handler: () => void, delayMs: number): unknown => {
      const id = nextId;
      nextId += 1;
      timers.set(id, { at: current + Math.max(0, delayMs), handler });
      return id;
    },
    clearTimeout: (handle: unknown): void => {
      timers.delete(handle as number);
    },
    advance: (ms: number): void => {
      const target = current + ms;
      for (;;) {
        let earliestId: number | undefined;
        let earliest: FakeTimer | undefined;
        for (const [id, timer] of timers) {
          if (timer.at > target) continue;
          if (
            earliest === undefined
            || timer.at < earliest.at
            || (timer.at === earliest.at && id < (earliestId ?? Number.MAX_SAFE_INTEGER))
          ) {
            earliest = timer;
            earliestId = id;
          }
        }
        if (earliest === undefined || earliestId === undefined) break;
        timers.delete(earliestId);
        current = earliest.at;
        earliest.handler();
      }
      current = target;
    },
    pendingCount: () => timers.size,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (cause: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flush(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

function setup(fetchImpl?: (pickup: { lat: number; lng: number }) => Promise<number | undefined>) {
  const clock = createFakeClock();
  const states: NearbyDriversState[] = [];
  const fetchMock = vi.fn(
    fetchImpl ?? (async () => 2),
  );
  const controller = createNearbyDriversController({
    now: clock.now,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    fetch: fetchMock,
    onState: (state) => states.push(state),
    errorMessage: (cause) => (cause instanceof Error ? cause.message : 'fallback'),
  });
  return { clock, states, fetchMock, controller };
}

const PICKUP = { lat: 40.7128, lng: -74.006 };

describe('nearby drivers timer formatting', () => {
  it('formats zero-padded lowercase seconds and clamps invalid values', () => {
    expect(NEARBY_DRIVERS_REFRESH_SECONDS).toBe(10);
    expect(formatNearbyDriversTimer(10)).toBe('10s');
    expect(formatNearbyDriversTimer(9)).toBe('09s');
    expect(formatNearbyDriversTimer(1)).toBe('01s');
    expect(formatNearbyDriversTimer(0)).toBe('00s');
    expect(formatNearbyDriversTimer(9.9)).toBe('09s');
    expect(formatNearbyDriversTimer(-3)).toBe('00s');
    expect(formatNearbyDriversTimer(11)).toBe('10s');
    expect(formatNearbyDriversTimer(99)).toBe('10s');
    expect(formatNearbyDriversTimer(Number.NaN)).toBe('00s');
    expect(formatNearbyDriversTimer(Number.POSITIVE_INFINITY)).toBe('00s');
    expect(formatNearbyDriversTimer(Number.NEGATIVE_INFINITY)).toBe('00s');
  });
});

describe('nearby drivers refresh/timer controller', () => {
  it('counts down 10s → 00s and auto-refreshes at 00s resetting to 10s', async () => {
    let count = 3;
    const { clock, states, fetchMock, controller } = setup(async () => {
      count += 1;
      return count;
    });
    controller.setPickup(PICKUP);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(controller.getState()).toEqual({
      status: 'loading',
      count: undefined,
      error: undefined,
      refreshInSeconds: 10,
    });
    await flush();
    expect(controller.getState()).toEqual({
      status: 'ready',
      count: 4,
      error: undefined,
      refreshInSeconds: 10,
    });

    for (const expected of [9, 8, 7, 6, 5, 4, 3, 2, 1]) {
      clock.advance(1000);
      expect(controller.getState().refreshInSeconds).toBe(expected);
      expect(formatNearbyDriversTimer(controller.getState().refreshInSeconds))
        .toBe(`${String(expected).padStart(2, '0')}s`);
    }
    expect(fetchMock).toHaveBeenCalledTimes(1);

    clock.advance(1000);
    // Auto tick at 00s supersedes/starts a fetch immediately and resets to 10s.
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(controller.getState()).toMatchObject({
      status: 'loading',
      count: undefined,
      error: undefined,
      refreshInSeconds: 10,
    });
    expect(states.some((state) => state.refreshInSeconds === 0)).toBe(true);
    await flush();
    expect(controller.getState()).toEqual({
      status: 'ready',
      count: 5,
      error: undefined,
      refreshInSeconds: 10,
    });
  });

  it('manual retry fetches immediately, resets to 10s and supersedes stale in-flight responses', async () => {
    const first = deferred<number | undefined>();
    const second = deferred<number | undefined>();
    const requests = [first, second];
    let call = 0;
    const { clock, fetchMock, controller } = setup(() => {
      const request = requests[call];
      call += 1;
      return request ? request.promise : Promise.resolve(0);
    });
    controller.setPickup(PICKUP);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    clock.advance(3000);
    expect(controller.getState().refreshInSeconds).toBe(7);

    controller.retry();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(controller.getState()).toEqual({
      status: 'loading',
      count: undefined,
      error: undefined,
      refreshInSeconds: 10,
    });

    // Older response lands late: must be ignored, never overwrite newer state.
    first.resolve(5);
    await flush();
    expect(controller.getState().status).toBe('loading');
    expect(controller.getState().count).toBeUndefined();

    second.resolve(0);
    await flush();
    expect(controller.getState()).toEqual({
      status: 'ready',
      count: 0,
      error: undefined,
      refreshInSeconds: 10,
    });
  });

  it('an auto tick while a request is in flight supersedes the older response', async () => {
    const first = deferred<number | undefined>();
    const second = deferred<number | undefined>();
    let call = 0;
    const { clock, fetchMock, controller } = setup(() => {
      call += 1;
      return call === 1 ? first.promise : second.promise;
    });
    controller.setPickup(PICKUP);
    clock.advance(10_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(controller.getState()).toMatchObject({ status: 'loading', refreshInSeconds: 10 });

    first.resolve(9);
    await flush();
    expect(controller.getState().status).toBe('loading');
    second.resolve(1);
    await flush();
    expect(controller.getState()).toMatchObject({ status: 'ready', count: 1 });
  });

  it('shows loading on every refresh and keeps malformed/error responses as errors, never zero', async () => {
    const outcomes: Array<() => Promise<number | undefined>> = [
      async () => 2,
      async () => undefined,
      async () => {
        throw new Error('Nearby lookup failed.');
      },
      async () => 0,
    ];
    let index = 0;
    const { fetchMock, controller } = setup(() => {
      const outcome = outcomes[index] ?? (async () => 0);
      index += 1;
      return outcome();
    });
    controller.setPickup(PICKUP);
    await flush();
    expect(controller.getState()).toMatchObject({ status: 'ready', count: 2 });

    controller.retry();
    expect(controller.getState()).toEqual({
      status: 'loading',
      count: undefined,
      error: undefined,
      refreshInSeconds: 10,
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await flush();
    expect(controller.getState()).toEqual({
      status: 'error',
      count: undefined,
      error: 'Nearby drivers unavailable',
      refreshInSeconds: 10,
    });

    controller.retry();
    expect(controller.getState().status).toBe('loading');
    await flush();
    expect(controller.getState()).toEqual({
      status: 'error',
      count: undefined,
      error: 'Nearby lookup failed.',
      refreshInSeconds: 10,
    });

    controller.retry();
    await flush();
    expect(controller.getState()).toMatchObject({ status: 'ready', count: 0 });
  });

  it('label-only pickup object changes do not refetch/reset; coordinate changes do', async () => {
    const { clock, fetchMock, controller } = setup(async () => 2);
    controller.setPickup({ lat: 1, lng: 2, label: 'Old label' });
    await flush();
    clock.advance(4000);
    expect(controller.getState().refreshInSeconds).toBe(6);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    controller.setPickup({ lat: 1, lng: 2, label: 'Renamed label' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(controller.getState().refreshInSeconds).toBe(6);
    clock.advance(1000);
    expect(controller.getState().refreshInSeconds).toBe(5);

    controller.setPickup({ lat: 2, lng: 2, label: 'Moved' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(controller.getState()).toEqual({
      status: 'loading',
      count: undefined,
      error: undefined,
      refreshInSeconds: 10,
    });
  });

  it('null pickup, stop/unmount and idle retry clear timers and ignore late responses', async () => {
    const pending = deferred<number | undefined>();
    const { clock, fetchMock, controller } = setup(() => pending.promise);
    controller.retry();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(controller.getState()).toEqual({
      status: 'idle',
      count: undefined,
      error: undefined,
      refreshInSeconds: 0,
    });

    controller.setPickup(PICKUP);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(clock.pendingCount()).toBeGreaterThan(0);
    controller.setPickup(null);
    expect(controller.getState()).toEqual({
      status: 'idle',
      count: undefined,
      error: undefined,
      refreshInSeconds: 0,
    });
    clock.advance(30_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    pending.resolve(4);
    await flush();
    expect(controller.getState().status).toBe('idle');

    const second = deferred<number | undefined>();
    const secondFetch = vi.fn(() => second.promise);
    const clock2 = createFakeClock();
    const states: NearbyDriversState[] = [];
    const controller2 = createNearbyDriversController({
      now: clock2.now,
      setTimeout: clock2.setTimeout,
      clearTimeout: clock2.clearTimeout,
      fetch: secondFetch,
      onState: (state) => states.push(state),
    });
    controller2.setPickup(PICKUP);
    controller2.stop();
    second.resolve(3);
    await flush();
    expect(controller2.getState().status).toBe('idle');
    clock2.advance(20_000);
    expect(secondFetch).toHaveBeenCalledTimes(1);
    expect(states.at(-1)?.status).toBe('idle');
  });

  it('keeps refreshing continuously across background/menu-hidden time without a pause action', async () => {
    const { clock, fetchMock, controller } = setup(async () => 1);
    controller.setPickup(PICKUP);
    await flush();
    // No AppState/visibility pause exists: two full cycles keep fetching.
    clock.advance(10_000);
    await flush();
    clock.advance(10_000);
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(controller.getState()).toMatchObject({ status: 'ready', count: 1, refreshInSeconds: 10 });
  });

  it('wires the hook continuously for authenticated pickup and avoids AppState pauses', () => {
    const hookSource = readFileSync(
      fileURLToPath(new NodeURL('../src/features/home/useNearbyDrivers.ts', import.meta.url)),
      'utf8',
    );
    const appSource = readFileSync(
      fileURLToPath(new NodeURL('../App.tsx', import.meta.url)),
      'utf8',
    );
    expect(hookSource).not.toMatch(/AppState|useAppActive|visibilitychange/);
    expect(hookSource).toContain('createNearbyDriversController');
    expect(hookSource).toContain('controller.setPickup({ lat: pickupLat, lng: pickupLng })');
    expect(appSource).toContain("useNearbyDrivers(pickup, stage !== 'login' && !booting)");
    expect(appSource).not.toMatch(/useNearbyDrivers\(pickup, stage === 'home'/);
  });
});
