import { describe, expect, it } from 'vitest';
import type { HandlerVersionResponse } from '@ride-hailing/api-client';
import { resolveArrivalGeofenceCapability } from '../src/features/ride/arrivalGeofence';
import { riderStatusCopy } from '../src/features/ride/state';

function version(arrivalGeofence: Record<string, unknown>): HandlerVersionResponse {
  return {
    version: '0.1.0',
    features: { arrival_geofence: arrivalGeofence as never },
  };
}

describe('rider arrival-geofence capability gating', () => {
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
    const enabled: HandlerVersionResponse = {
      version: '0.1.0',
      features: {
        arrival_geofence: {
          enabled: true,
          region_id: 'cr-sj',
          region_enabled: false,
          regions: { 'cr-sj': false },
        } as never,
      },
    };
    expect(resolveArrivalGeofenceCapability(enabled)).toBe(true);

    const disabled: HandlerVersionResponse = {
      version: '0.1.0',
      features: {
        arrival_geofence: {
          enabled: false,
          region_id: 'cr-sj',
          region_enabled: true,
          regions: { 'cr-sj': true },
        } as never,
      },
    };
    expect(resolveArrivalGeofenceCapability(disabled)).toBe(false);
  });

  it('keeps authoritative driver_arrived status while hiding proximity supporting copy when off', () => {
    expect(riderStatusCopy('driver_arrived', { arrivalGeofenceEnabled: true })).toEqual({
      primary: 'Driver arrived',
      eyebrow: 'PICKUP',
      supporting: 'Waiting at pickup',
    });
    expect(riderStatusCopy('driver_arrived', { arrivalGeofenceEnabled: false })).toEqual({
      primary: 'Driver arrived',
      eyebrow: 'PICKUP',
    });
    expect(riderStatusCopy('accepted', { arrivalGeofenceEnabled: false, etaSeconds: 120 })).toEqual({
      primary: 'Driver on the way',
      eyebrow: 'DRIVER ASSIGNED',
      supporting: 'ETA 2 min',
    });
  });
});
