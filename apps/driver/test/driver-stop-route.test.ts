import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiFailure } from '@poc/core';
import { driverApi } from '../src/api/client';
import {
  applyStopProgressToRide,
  mergeAuthoritativeRide,
  parseStopProgressMessage,
  parseStopProgressResponse,
} from '../src/core/stops';
import { parseRideResponse } from '../src/core/model';
import type { RideSnapshot, RideStopSnapshot } from '../src/core/model';
import { loadDriverRoute } from '../src/features/trip/routeLoader';
import { submitPassNextStop } from '../src/features/trip/stopPassFlow';

const PICKUP = { lat: 40.7128, lng: -74.006 };
const STOP_1 = { lat: 40.7129, lng: -74.0061 };
const STOP_2 = { lat: 40.713, lng: -74.0062 };
const DROPOFF = { lat: 40.758, lng: -73.9855 };

function stop(
  sequence: number,
  at: { lat: number; lng: number },
  overrides: Partial<RideStopSnapshot> = {},
): RideStopSnapshot {
  return {
    id: `stop-${sequence}`,
    sequence,
    kind: 'stop',
    lat: at.lat,
    lng: at.lng,
    status: 'pending',
    passed_at: null,
    ...overrides,
  };
}

function ride(overrides: Partial<RideSnapshot> = {}): RideSnapshot {
  return {
    id: 'ride-1',
    status: 'in_progress',
    pickup: PICKUP,
    dropoff: DROPOFF,
    stops: [
      stop(1, STOP_1, { address: 'Stop One' }),
      stop(2, STOP_2, { address: 'Stop Two' }),
      stop(3, DROPOFF, { kind: 'destination' }),
    ],
    ...overrides,
  };
}

describe('driver waypoint route loader', () => {
  it('makes exactly one ordered waypoint request and uses total_duration_s as ETA', async () => {
    const route = vi.fn().mockResolvedValue({
      polyline: [PICKUP, STOP_1, STOP_2, DROPOFF],
      total_duration_s: 321,
      is_estimate: false,
      snapped_waypoints: [PICKUP, STOP_1, STOP_2, DROPOFF].map((point) => ({
        raw_lat: point.lat,
        raw_lng: point.lng,
      })),
    });
    const result = await loadDriverRoute(
      { route },
      { from: PICKUP, waypoints: [STOP_1, STOP_2, DROPOFF] },
      () => true,
    );
    expect(route).toHaveBeenCalledTimes(1);
    expect(route).toHaveBeenCalledWith(PICKUP, [STOP_1, STOP_2, DROPOFF]);
    expect(result).toEqual({
      state: { status: 'ready', coordinates: [PICKUP, STOP_1, STOP_2, DROPOFF] },
      error: undefined,
      etaSeconds: 321,
      retryable: false,
      failed: false,
    });
  });

  it('keeps estimate honesty (dashed state, API geometry)', async () => {
    const result = await loadDriverRoute(
      {
        route: async () => ({
          polyline: [PICKUP, DROPOFF],
          total_duration_s: 100,
          is_estimate: true,
          snapped_waypoints: [PICKUP, DROPOFF].map((point) => ({
            raw_lat: point.lat,
            raw_lng: point.lng,
          })),
        }),
      },
      { from: PICKUP, waypoints: [DROPOFF] },
      () => true,
    );
    expect(result?.state).toEqual({ status: 'estimate', coordinates: [PICKUP, DROPOFF] });
    expect(result?.etaSeconds).toBe(100);
    expect(result?.failed).toBe(false);
  });

  it('surfaces a retryable API error without geometry or ETA', async () => {
    const failure = new ApiFailure({
      status: 500,
      code: 'INTERNAL',
      message: 'failed to calculate route',
      retryable: true,
    });
    const result = await loadDriverRoute(
      { route: async () => { throw failure; } },
      { from: PICKUP, waypoints: [STOP_1, DROPOFF] },
      () => true,
    );
    expect(result).toEqual({
      state: { status: 'error' },
      error: 'failed to calculate route',
      etaSeconds: undefined,
      retryable: true,
      failed: true,
    });
  });

  it('rejects malformed/partial 200 geometry as error with no partial line', async () => {
    const result = await loadDriverRoute(
      {
        route: async () => ({
          polyline: [
            { lat: PICKUP.lat, lng: PICKUP.lng },
            { lat: undefined as unknown as number, lng: STOP_1.lng },
            { lat: DROPOFF.lat, lng: DROPOFF.lng },
          ],
          total_duration_s: 250,
          snapped_waypoints: [PICKUP, STOP_1, DROPOFF].map((point) => ({
            raw_lat: point.lat,
            raw_lng: point.lng,
          })),
        }),
      },
      { from: PICKUP, waypoints: [STOP_1, DROPOFF] },
      () => true,
    );
    expect(result?.state).toEqual({ status: 'error' });
    expect(result?.error).toBeUndefined();
    expect(result?.retryable).toBe(true);
    expect(result?.etaSeconds).toBeUndefined();
  });

  it('ignores stale results and supports an explicit retry call', async () => {
    const stale = await loadDriverRoute(
      {
        route: async () => ({
          polyline: [PICKUP, DROPOFF],
          total_duration_s: 10,
          snapped_waypoints: [PICKUP, DROPOFF].map((point) => ({
            raw_lat: point.lat,
            raw_lng: point.lng,
          })),
        }),
      },
      { from: PICKUP, waypoints: [DROPOFF] },
      () => false,
    );
    expect(stale).toBeUndefined();
    const route = vi.fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({
        polyline: [PICKUP, DROPOFF],
        total_duration_s: 45,
        snapped_waypoints: [PICKUP, DROPOFF].map((point) => ({
          raw_lat: point.lat,
          raw_lng: point.lng,
        })),
      });
    const first = await loadDriverRoute({ route }, { from: PICKUP, waypoints: [DROPOFF] }, () => true);
    expect(first?.state).toEqual({ status: 'error' });
    const retry = await loadDriverRoute({ route }, { from: PICKUP, waypoints: [DROPOFF] }, () => true);
    expect(route).toHaveBeenCalledTimes(2);
    expect(retry?.state.status).toBe('ready');
    expect(retry?.etaSeconds).toBe(45);
  });
});

describe('driver waypoint route + stop-pass API facade', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('POSTs one waypoint route body with ordered stops and no legacy ETA read', async () => {
    const calls: Array<{ url: string; method: string; body: unknown }> = [];
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      calls.push({
        url,
        method: init?.method ?? 'GET',
        body: typeof init?.body === 'string' ? JSON.parse(init.body) as unknown : undefined,
      });
      return new Response(JSON.stringify({
        polyline: [PICKUP, STOP_1, DROPOFF],
        total_duration_s: 99,
        snapped_waypoints: [PICKUP, STOP_1, STOP_2, DROPOFF].map((point) => ({
          raw_lat: point.lat,
          raw_lng: point.lng,
        })),
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;

    await driverApi.getWaypointRoute(PICKUP, [STOP_1, STOP_2, DROPOFF]);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.method).toBe('POST');
    expect(calls[0]?.url).toContain('/api/v1/navigation/route');
    expect(calls[0]?.body).toEqual({
      pickup_lat: PICKUP.lat,
      pickup_lng: PICKUP.lng,
      dropoff_lat: DROPOFF.lat,
      dropoff_lng: DROPOFF.lng,
      stops: [
        { lat: STOP_1.lat, lng: STOP_1.lng },
        { lat: STOP_2.lat, lng: STOP_2.lng },
      ],
    });
    expect(calls.some((call) => call.url.includes('/estimates/eta') || call.url.includes('/geo/eta'))).toBe(false);
  });

  it('omits stops for a single pickup-only target request', async () => {
    let body: unknown;
    globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
      body = typeof init?.body === 'string' ? JSON.parse(init.body) as unknown : undefined;
      return new Response(JSON.stringify({
        polyline: [PICKUP, DROPOFF],
        snapped_waypoints: [PICKUP, DROPOFF].map((point) => ({
          raw_lat: point.lat,
          raw_lng: point.lng,
        })),
      }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;
    await driverApi.getWaypointRoute(PICKUP, [DROPOFF]);
    expect(body).toEqual({
      pickup_lat: PICKUP.lat,
      pickup_lng: PICKUP.lng,
      dropoff_lat: DROPOFF.lat,
      dropoff_lng: DROPOFF.lng,
    });
  });

  it('calls the generated stop-pass operation with the required Idempotency-Key', async () => {
    let captured: { url: string; method: string; key: string | null } | undefined;
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const headers = new Headers(init?.headers);
      captured = { url, method: init?.method ?? 'GET', key: headers.get('Idempotency-Key') };
      return new Response(JSON.stringify({
        ride_id: 'ride-1',
        stop: { ...stop(1, STOP_1), status: 'passed', passed_at: '2026-12-29T10:00:00Z' },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;

    const response = await driverApi.passStop('ride-1', 1, 'key-123');
    expect(captured?.url).toContain('/api/v1/driver/rides/ride-1/stops/1/pass');
    expect(captured?.method).toBe('POST');
    expect(captured?.key).toBe('key-123');
    expect(response.stop.status).toBe('passed');

    captured = undefined;
    await expect(driverApi.passStop('ride-1', 1, '   ')).rejects.toThrow(/Idempotency-Key/);
    expect(captured).toBeUndefined();
  });
});

describe('typed ride stops parsing and authoritative reconciliation', () => {
  it('parses kind/status/passed_at/sequence/address from the stops sibling', () => {
    const parsed = parseRideResponse({
      ride: { id: 'ride-1', status: 'in_progress', pickup_lat: 1, pickup_lng: 2 },
      stops: [
        { id: 's1', sequence: 1, kind: 'stop', lat: 3, lng: 4, address: 'A', status: 'passed', passed_at: '2026-12-29T10:00:00Z' },
        { id: 's2', sequence: 2, kind: 'stop', lat: 5, lng: 6, address: 'B', status: 'pending', passed_at: null },
        { id: 's3', sequence: 3, kind: 'destination', lat: 7, lng: 8, address: 'Drop', status: 'pending' },
      ],
    });
    expect(parsed?.stops).toEqual([
      { id: 's1', sequence: 1, kind: 'stop', lat: 3, lng: 4, address: 'A', status: 'passed', passed_at: '2026-12-29T10:00:00Z' },
      { id: 's2', sequence: 2, kind: 'stop', lat: 5, lng: 6, address: 'B', status: 'pending', passed_at: null },
      { id: 's3', sequence: 3, kind: 'destination', lat: 7, lng: 8, address: 'Drop', status: 'pending', passed_at: null },
    ]);
    expect(parsed?.stopsUnavailable).toBeUndefined();
  });

  it('flags missing/malformed stops honestly instead of silently returning an empty itinerary', () => {
    const missing = parseRideResponse({ ride: { id: 'ride-1', status: 'accepted' } });
    expect(missing?.stopsUnavailable).toBe(true);
    const malformed = parseRideResponse({
      ride: { id: 'ride-1', status: 'accepted' },
      stops: [{ sequence: 1, kind: 'stop', lat: 'nope', lng: 4 }],
    });
    expect(malformed?.stopsUnavailable).toBe(true);
    const unknownStatus = parseRideResponse({
      ride: { id: 'ride-1', status: 'accepted' },
      stops: [{ sequence: 1, kind: 'stop', lat: 3, lng: 4, status: 'skipped' }],
    });
    expect(unknownStatus?.stopsUnavailable).toBe(true);
  });

  it('keeps loaded stops when a status write response omits the stops sibling', () => {
    const current = ride();
    const statusResponse = parseRideResponse({
      ride: { id: 'ride-1', status: 'driver_arrived', version: 4 },
    });
    expect(statusResponse).not.toBeNull();
    const merged = mergeAuthoritativeRide(current, statusResponse!);
    expect(merged.stops).toEqual(current.stops);
    expect(merged.stopsUnavailable).toBeUndefined();
    expect(merged.status).toBe('driver_arrived');
  });

  it('preserves passed status from an older refetch (monotonic progress)', () => {
    const current = ride({
      stops: [
        stop(1, STOP_1, { status: 'passed', passed_at: '2026-12-29T10:00:00Z' }),
        stop(2, STOP_2),
        stop(3, DROPOFF, { kind: 'destination' }),
      ],
    });
    const stale = ride();
    const merged = mergeAuthoritativeRide(current, stale);
    expect(merged.stops[0]?.status).toBe('passed');
    expect(merged.stops[0]?.passed_at).toBe('2026-12-29T10:00:00Z');
  });

  it('keeps stops unavailable when nothing was loaded (no silent direct route)', () => {
    const failed = parseRideResponse({ ride: { id: 'ride-1', status: 'accepted' } })!;
    const merged = mergeAuthoritativeRide(
      { id: 'ride-1', status: 'accepted', stops: [], stopsUnavailable: true },
      failed,
    );
    expect(merged.stopsUnavailable).toBe(true);
    expect(merged.stopsError).toBe('Ride stops could not be loaded.');
  });
});

describe('stop progress parsing and WS reconciliation', () => {
  it('parses flat and wrapped ride.stop_progress frames', () => {
    expect(parseStopProgressMessage({
      type: 'ride.stop_progress',
      ride_id: 'ride-1',
      stop_id: 's1',
      sequence: 1,
      status: 'passed',
      passed_at: '2026-12-29T10:00:00Z',
    })).toEqual({
      rideId: 'ride-1',
      stopId: 's1',
      sequence: 1,
      status: 'passed',
      passedAt: '2026-12-29T10:00:00Z',
    });
    expect(parseStopProgressMessage({
      type: 'ride.stop_progress',
      data: {
        ride_id: 'ride-1',
        stop_id: 's1',
        sequence: 1,
        status: 'passed',
        passed_at: '2026-12-29T10:00:00Z',
      },
    })).toMatchObject({ rideId: 'ride-1', stopId: 's1', sequence: 1, status: 'passed' });
    expect(parseStopProgressMessage({ type: 'ride.stop_progress', status: 'pending', sequence: 1 }))
      .toBeUndefined();
  });

  it('marks only the matching ride/stop passed and ignores wrong rides', () => {
    const current = ride();
    const updated = applyStopProgressToRide(current, {
      rideId: 'ride-1',
      stopId: 'stop-1',
      sequence: 1,
      status: 'passed',
      passedAt: '2026-12-29T10:00:00Z',
    });
    expect(updated?.stops[0]).toMatchObject({
      sequence: 1,
      status: 'passed',
      passed_at: '2026-12-29T10:00:00Z',
    });
    expect(updated?.stops[1]?.status).toBe('pending');
    expect(applyStopProgressToRide(current, {
      rideId: 'other-ride',
      sequence: 1,
      status: 'passed',
    })).toBeNull();
    expect(applyStopProgressToRide(updated!, {
      rideId: 'ride-1',
      sequence: 1,
      status: 'passed',
    })).toBeNull();
  });

  it('parses the stop-pass response row', () => {
    expect(parseStopProgressResponse({
      ride_id: 'ride-1',
      stop: { id: 's1', sequence: 1, kind: 'stop', lat: 3, lng: 4, status: 'passed', passed_at: 'x' },
    })).toEqual({
      rideId: 'ride-1',
      stop: { id: 's1', sequence: 1, kind: 'stop', lat: 3, lng: 4, status: 'passed', passed_at: 'x' },
    });
    expect(parseStopProgressResponse({ ride_id: 'ride-1', stop: { lat: 'bad' } })).toBeUndefined();
  });
});

describe('manual pass-next-stop flow', () => {
  it('passes only the next pending stop with a fresh idempotency key and reconciles from the response', async () => {
    const calls: Array<{ rideId: string; sequence: number; key: string }> = [];
    const outcome = await submitPassNextStop({
      passStop: async (rideId, sequence, key) => {
        calls.push({ rideId, sequence, key });
        return {
          ride_id: 'ride-1',
          stop: {
            ...stop(1, STOP_1),
            status: 'passed',
            passed_at: '2026-12-29T10:00:00Z',
          },
        };
      },
      nextKey: () => 'key-1',
    }, { ride: ride({ stops: [stop(2, STOP_2), stop(1, STOP_1), stop(3, DROPOFF, { kind: 'destination' })] }), isCurrent: () => true });

    expect(calls).toEqual([{ rideId: 'ride-1', sequence: 1, key: 'key-1' }]);
    expect(outcome.kind).toBe('updated');
    if (outcome.kind === 'updated') {
      expect(outcome.ride.stops.find((item) => item.sequence === 1)?.status).toBe('passed');
      expect(outcome.ride.stops.find((item) => item.sequence === 2)?.status).toBe('pending');
    }
  });

  it('is unavailable without a pending stop or when stops failed to load', async () => {
    const passStop = vi.fn();
    expect(await submitPassNextStop({ passStop, nextKey: () => 'k' }, {
      ride: ride({ stops: [stop(1, DROPOFF, { kind: 'destination' })] }),
      isCurrent: () => true,
    })).toEqual({ kind: 'unavailable' });
    expect(await submitPassNextStop({ passStop, nextKey: () => 'k' }, {
      ride: ride({ stops: [], stopsUnavailable: true }),
      isCurrent: () => true,
    })).toEqual({ kind: 'unavailable' });
    expect(passStop).not.toHaveBeenCalled();
  });

  it('surfaces a retryable error and retries with a new idempotency key', async () => {
    const failure = new ApiFailure({
      status: 409,
      code: 'CONFLICT',
      message: 'ride state changed, please retry',
      retryable: false,
    });
    const keys: string[] = [];
    const passStop = vi.fn()
      .mockRejectedValueOnce(failure)
      .mockResolvedValueOnce({
        ride_id: 'ride-1',
        stop: { ...stop(1, STOP_1), status: 'passed' },
      });
    const nextKey = (): string => {
      const key = `key-${keys.length + 1}`;
      keys.push(key);
      return key;
    };
    const deps = { passStop, nextKey };
    const first = await submitPassNextStop(deps, { ride: ride(), isCurrent: () => true });
    expect(first).toEqual({ kind: 'error', message: 'ride state changed, please retry', sequence: 1 });
    const retry = await submitPassNextStop(deps, { ride: ride(), isCurrent: () => true });
    expect(retry.kind).toBe('updated');
    expect(keys).toEqual(['key-1', 'key-2']);
    expect(passStop).toHaveBeenNthCalledWith(1, 'ride-1', 1, 'key-1');
    expect(passStop).toHaveBeenNthCalledWith(2, 'ride-1', 1, 'key-2');
  });

  it('never applies a response for another ride and ignores stale attempts', async () => {
    const mismatch = await submitPassNextStop({
      passStop: async () => ({
        ride_id: 'other-ride',
        stop: { ...stop(1, STOP_1), status: 'passed' },
      }),
      nextKey: () => 'key-1',
    }, { ride: ride(), isCurrent: () => true });
    expect(mismatch.kind).toBe('error');

    const ignored = await submitPassNextStop({
      passStop: async () => ({
        ride_id: 'ride-1',
        stop: { ...stop(1, STOP_1), status: 'passed' },
      }),
      nextKey: () => 'key-1',
    }, { ride: ride(), isCurrent: () => false });
    expect(ignored).toEqual({ kind: 'ignored' });
  });
});
