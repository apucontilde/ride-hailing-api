import { afterEach, describe, expect, it } from 'vitest';
import type { HandlerVersionResponse } from '@ride-hailing/api-client';
import { resolveArrivalGeofenceCapability } from '../src/core/features';
import { canMarkArrivedManually } from '../src/core/stage';
import { driverApi } from '../src/api/client';

function version(arrivalGeofence: Record<string, unknown>): HandlerVersionResponse {
  return {
    version: '0.1.0',
    features: { arrival_geofence: arrivalGeofence as never },
  };
}

describe('driver arrival-geofence capability gating', () => {
  it('requires an explicit global enabled capability and fails closed on missing/malformed data', () => {
    expect(resolveArrivalGeofenceCapability(undefined)).toBe(false);
    expect(resolveArrivalGeofenceCapability(null)).toBe(false);
    expect(resolveArrivalGeofenceCapability({})).toBe(false);
    expect(resolveArrivalGeofenceCapability({ features: {} })).toBe(false);
    expect(resolveArrivalGeofenceCapability({ features: null as never })).toBe(false);
    expect(resolveArrivalGeofenceCapability({
      features: { arrival_geofence: null as never },
    })).toBe(false);
    expect(resolveArrivalGeofenceCapability({
      features: { arrival_geofence: 'enabled' as never },
    })).toBe(false);
    expect(resolveArrivalGeofenceCapability(version({}))).toBe(false);
    expect(resolveArrivalGeofenceCapability(version({ enabled: false }))).toBe(false);
    expect(resolveArrivalGeofenceCapability(version({ enabled: 'true' }))).toBe(false);
    expect(resolveArrivalGeofenceCapability(version({ enabled: 1 }))).toBe(false);
    expect(resolveArrivalGeofenceCapability(version({ enabled: true }))).toBe(true);
  });

  it('reads only the global flag and ignores region-shaped fields', () => {
    expect(resolveArrivalGeofenceCapability({
      version: '0.1.0',
      features: {
        arrival_geofence: {
          enabled: true,
          region_id: 'cr-sj',
          regions: { 'cr-sj': false },
        } as never,
      },
    })).toBe(true);
    expect(resolveArrivalGeofenceCapability({
      version: '0.1.0',
      features: {
        arrival_geofence: {
          enabled: false,
          region_enabled: true,
          regions: { 'cr-sj': true },
        } as never,
      },
    })).toBe(false);
  });

  it('allows manual arrival only while the capability is off and the ride is enroute', () => {
    expect(canMarkArrivedManually('enroute', false)).toBe(true);
    expect(canMarkArrivedManually('enroute', true)).toBe(false);
    expect(canMarkArrivedManually('arrived', false)).toBe(false);
    expect(canMarkArrivedManually('in_progress', false)).toBe(false);
    expect(canMarkArrivedManually('none', false)).toBe(false);
    expect(canMarkArrivedManually('completed', false)).toBe(false);
  });
});

describe('driver arrival API facade', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('reads the global capability from GET /api/v1/version', async () => {
    const calls: string[] = [];
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      calls.push(url);
      return new Response(JSON.stringify({
        version: '0.1.0',
        features: { arrival_geofence: { enabled: true } },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;

    const response = await driverApi.getVersion();
    expect(resolveArrivalGeofenceCapability(response)).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain('/api/v1/version');
    expect(calls[0]).not.toContain('region_id');
  });

  it('sends driver_arrived through PUT /driver/rides/:id/status with an idempotency key', async () => {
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
      return new Response(JSON.stringify({
        ride: { id: 'ride-1', status: 'driver_arrived' },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;

    await driverApi.setRideStatus('ride-1', 'driver_arrived');
    expect(captured?.url).toContain('/api/v1/driver/rides/ride-1/status');
    expect(captured?.method).toBe('PUT');
    expect(captured?.body).toEqual({ status: 'driver_arrived' });
    expect(captured?.key).toBeTruthy();
  });
});
