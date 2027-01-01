import { describe, expect, it, vi } from 'vitest';
import { ApiFailure } from '@poc/core';
import type { HandlerNavigationRouteResponse } from '@ride-hailing/api-client';
import { createDriverRouteCoordinator } from '../src/features/trip/useDriverRoute';
import type { DriverRouteLoadResult } from '../src/features/trip/routeLoader';

const ORIGIN = { lat: 9.93, lng: -84.08 };
const PICKUP = { lat: 9.94, lng: -84.07 };
const STOP_1 = { lat: 9.935, lng: -84.065 };
const DESTINATION = { lat: 9.95, lng: -84.06 };

function response(polyline: readonly { lat: number; lng: number }[], overrides: Partial<HandlerNavigationRouteResponse> = {}): HandlerNavigationRouteResponse {
  return {
    polyline: polyline.map((point) => ({ ...point })),
    total_distance_m: 1000,
    total_duration_s: 120,
    total_ascent_m: 0,
    total_descent_m: 0,
    elevation_aware: false,
    is_estimate: false,
    ...overrides,
  } as HandlerNavigationRouteResponse;
}

interface Deferred<T> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
  readonly reject: (reason: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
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

function harness(route: (from: { lat: number; lng: number }, waypoints: readonly { lat: number; lng: number }[]) => Promise<HandlerNavigationRouteResponse>) {
  const results: Array<{ key: string; result: DriverRouteLoadResult }> = [];
  let clears = 0;
  const coordinator = createDriverRouteCoordinator(route, {
    onResult: (key, result) => { results.push({ key, result }); },
    onClear: () => { clears += 1; },
  });
  coordinator.start();
  return {
    coordinator,
    results,
    clears: () => clears,
  };
}

describe('driver enroute/arrived pickup-only route controller', () => {
  it('requests raw driver origin → raw pickup only while enroute and arrived', async () => {
    const route = vi.fn().mockResolvedValue(response([ORIGIN, PICKUP]));
    const { coordinator, results } = harness(route);
    coordinator.update({ from: ORIGIN, waypoints: [PICKUP] }, 0);
    await flush();
    expect(route).toHaveBeenCalledTimes(1);
    expect(route).toHaveBeenCalledWith(ORIGIN, [PICKUP]);
    expect(results).toHaveLength(1);
    expect(results[0]?.key).toBe(`${PICKUP.lat},${PICKUP.lng}`);
    expect(results[0]?.result.state).toEqual({
      status: 'ready',
      coordinates: [ORIGIN, PICKUP],
    });
    expect(results[0]?.result.etaSeconds).toBe(120);

    // driver_arrived keeps the same pickup-only target and ETA.
    coordinator.update({ from: ORIGIN, waypoints: [PICKUP] }, 0);
    await flush();
    expect(route).toHaveBeenCalledTimes(1);
  });

  it('switches to the full itinerary only on a confirmed in_progress target and never leaks a stale enroute route', async () => {
    const enroute = deferred<HandlerNavigationRouteResponse>();
    const full = deferred<HandlerNavigationRouteResponse>();
    const route = vi.fn()
      .mockReturnValueOnce(enroute.promise)
      .mockReturnValueOnce(full.promise);
    const { coordinator, results, clears } = harness(route);

    coordinator.update({ from: ORIGIN, waypoints: [PICKUP] }, 0);
    await flush();
    expect(route).toHaveBeenCalledTimes(1);

    // Confirmed in_progress while the enroute request is still in flight: clear
    // immediately and queue the full ordered itinerary behind the single flight.
    coordinator.update({ from: ORIGIN, waypoints: [STOP_1, DESTINATION] }, 0);
    expect(clears()).toBeGreaterThanOrEqual(1);
    expect(route).toHaveBeenCalledTimes(1);

    enroute.resolve(response([ORIGIN, PICKUP]));
    await flush();
    // Stale enroute response was discarded, and the coalesced full request started.
    expect(results).toHaveLength(0);
    expect(route).toHaveBeenCalledTimes(2);
    expect(route).toHaveBeenLastCalledWith(ORIGIN, [STOP_1, DESTINATION]);

    full.resolve(response([ORIGIN, STOP_1, DESTINATION], { total_duration_s: 480 }));
    await flush();
    expect(results).toHaveLength(1);
    expect(results[0]?.key).toBe(`${STOP_1.lat},${STOP_1.lng};${DESTINATION.lat},${DESTINATION.lng}`);
    expect(results[0]?.result.state).toEqual({
      status: 'ready',
      coordinates: [ORIGIN, STOP_1, DESTINATION],
    });
    expect(results[0]?.result.etaSeconds).toBe(480);
  });

  it('clears the route on terminal/no-target states and ignores its in-flight result', async () => {
    const full = deferred<HandlerNavigationRouteResponse>();
    const route = vi.fn().mockReturnValue(full.promise);
    const { coordinator, results } = harness(route);

    coordinator.update({ from: ORIGIN, waypoints: [STOP_1, DESTINATION] }, 0);
    await flush();
    coordinator.update(undefined, 0);
    expect(route).toHaveBeenCalledTimes(1);

    full.resolve(response([ORIGIN, STOP_1, DESTINATION]));
    await flush();
    expect(results).toHaveLength(0);
  });

  it('ignores <10 m origin jitter and refreshes after meaningful movement', async () => {
    const route = vi.fn().mockImplementation(async (from: { lat: number; lng: number }) =>
      response([from, PICKUP]));
    const { coordinator } = harness(route);

    coordinator.update({ from: ORIGIN, waypoints: [PICKUP] }, 0);
    await flush();
    expect(route).toHaveBeenCalledTimes(1);

    coordinator.update({ from: { lat: ORIGIN.lat + 0.00002, lng: ORIGIN.lng }, waypoints: [PICKUP] }, 0);
    await flush();
    expect(route).toHaveBeenCalledTimes(1);

    const moved = { lat: ORIGIN.lat + 0.0005, lng: ORIGIN.lng };
    coordinator.update({ from: moved, waypoints: [PICKUP] }, 0);
    await flush();
    expect(route).toHaveBeenCalledTimes(2);
    expect(route).toHaveBeenLastCalledWith(moved, [PICKUP]);
  });

  it('keeps estimate and error honesty and retries on version bump', async () => {
    const route = vi.fn()
      .mockRejectedValueOnce(new ApiFailure({
        status: 500,
        code: 'INTERNAL',
        message: 'Route unavailable.',
        retryable: true,
      }))
      .mockResolvedValueOnce(response([ORIGIN, PICKUP], {
        is_estimate: true,
        total_duration_s: 150,
      }));
    const { coordinator, results } = harness(route);

    coordinator.update({ from: ORIGIN, waypoints: [PICKUP] }, 0);
    await flush();
    expect(results[0]?.result.state).toEqual({ status: 'error' });
    expect(results[0]?.result.retryable).toBe(true);
    expect(results[0]?.result.etaSeconds).toBeUndefined();

    coordinator.update({ from: ORIGIN, waypoints: [PICKUP] }, 1);
    await flush();
    expect(route).toHaveBeenCalledTimes(2);
    expect(results[1]?.result.state).toEqual({
      status: 'estimate',
      coordinates: [ORIGIN, PICKUP],
    });
    expect(results[1]?.result.etaSeconds).toBe(150);
    expect(results[1]?.result.failed).toBe(false);
  });
});
