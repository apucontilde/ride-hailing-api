import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiFailure } from '@poc/core';
import { driverApi } from '../src/api/client';
import {
  DRIVER_VEHICLE_CONFLICT_MESSAGE,
  DRIVER_VEHICLE_TYPE_LABELS,
  DRIVER_VEHICLE_TYPES,
  driverVehicleDraftErrors,
  driverVehicleRequestFromDraft,
  draftFromVehicle,
  emptyDriverVehicleDraft,
  isDriverVehicleDraftValid,
  isStaleDriverVehicleConflict,
  parseDriverVehicleYear,
  validateDriverVehicleDraft,
  vehicleFromApi,
  type DriverVehicle,
  type DriverVehicleDraft,
} from '../src/core/vehicle';
import { loadDriverVehicle, saveDriverVehicle } from '../src/features/vehicle/vehicleFlow';

const NOW = new Date('2026-12-29T12:00:00.000Z');

const VEHICLE: DriverVehicle = {
  id: 'vehicle-1',
  make: 'Toyota',
  model: 'Camry',
  color: 'White',
  year: 2020,
  plateNumber: 'ABC123',
  vehicleType: 'sedan',
  version: 4,
};

const VEHICLE_API = {
  id: 'vehicle-1',
  driver_id: 'driver-1',
  make: 'Toyota',
  model: 'Camry',
  color: 'White',
  year: 2020,
  plate_number: 'ABC123',
  vehicle_type: 'sedan',
  is_active: true,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
  version: 4,
};

const VALID_DRAFT: DriverVehicleDraft = {
  make: '  Toyota  ',
  model: ' Camry ',
  color: ' White ',
  year: ' 2020 ',
  plateNumber: ' ABC123 ',
  vehicleType: 'sedan',
};

function failure(status: number, code: string, message: string): ApiFailure {
  return new ApiFailure({ status, code, message, retryable: false });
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

describe('driver vehicle parsing', () => {
  it('parses only safe fields from a vehicle envelope and ignores unknown/sensitive keys', () => {
    expect(vehicleFromApi({
      vehicle: {
        id: 'vehicle-1',
        driver_id: 'driver-secret',
        make: 'Toyota',
        model: 'Camry',
        color: 'White',
        year: 2020,
        plate_number: 'ABC123',
        vehicle_type: 'sedan',
        is_active: true,
        created_at: '2026-01-01T00:00:00Z',
        updated_at: '2026-01-01T00:00:00Z',
        version: 4,
        insurance_policy: 'secret',
      },
    })).toEqual(VEHICLE);
  });

  it('returns null for explicit null and malformed or empty payloads without inventing defaults', () => {
    expect(vehicleFromApi({ vehicle: null })).toBeNull();
    expect(vehicleFromApi(undefined)).toBeNull();
    expect(vehicleFromApi(null)).toBeNull();
    expect(vehicleFromApi({})).toBeNull();
    expect(vehicleFromApi({ vehicle: {} })).toBeNull();
    expect(vehicleFromApi('not-an-object')).toBeNull();
    expect(vehicleFromApi({
      vehicle: {
        make: 'Toyota',
        model: 'Camry',
        color: '',
        year: 2020,
        plate_number: 'ABC123',
        vehicle_type: 'sedan',
      },
    })).toBeNull();
    expect(vehicleFromApi({
      vehicle: {
        make: 'Toyota',
        model: 'Camry',
        color: 'White',
        year: '2020',
        plate_number: 'ABC123',
        vehicle_type: 'sedan',
      },
    })).toBeNull();
    expect(vehicleFromApi({
      vehicle: {
        make: 'Toyota',
        model: 'Camry',
        color: 'White',
        year: 2020,
        plate_number: 'ABC123',
        vehicle_type: 'spaceship',
      },
    })).toBeNull();
  });

  it('parses version with the shared non-negative integer semantics', () => {
    const base = {
      make: 'Toyota',
      model: 'Camry',
      color: 'White',
      year: 2020,
      plate_number: 'ABC123',
      vehicle_type: 'sedan',
    };
    expect(vehicleFromApi({ vehicle: { ...base, version: 0 } })?.version).toBe(0);
    expect(vehicleFromApi({ vehicle: { ...base, version: 7 } })?.version).toBe(7);
    expect(vehicleFromApi({ vehicle: { ...base, version: -1 } })?.version).toBeUndefined();
    expect(vehicleFromApi({ vehicle: { ...base, version: 1.5 } })?.version).toBeUndefined();
    expect(vehicleFromApi({ vehicle: { ...base, version: '3' } })?.version).toBeUndefined();
    expect(vehicleFromApi({ vehicle: base })).toEqual({
      make: 'Toyota',
      model: 'Camry',
      color: 'White',
      year: 2020,
      plateNumber: 'ABC123',
      vehicleType: 'sedan',
    });
  });

  it('builds drafts with no fabricated defaults and round-trips a loaded vehicle', () => {
    expect(emptyDriverVehicleDraft()).toEqual({
      make: '',
      model: '',
      color: '',
      year: '',
      plateNumber: '',
      vehicleType: '',
    });
    expect(draftFromVehicle(null)).toEqual(emptyDriverVehicleDraft());
    expect(draftFromVehicle(VEHICLE)).toEqual({
      make: 'Toyota',
      model: 'Camry',
      color: 'White',
      year: '2020',
      plateNumber: 'ABC123',
      vehicleType: 'sedan',
    });
  });
});

describe('driver vehicle request builder and validation', () => {
  it('sends only trimmed allowed fields and includes expected_version only when defined', () => {
    expect(driverVehicleRequestFromDraft(VALID_DRAFT)).toEqual({
      make: 'Toyota',
      model: 'Camry',
      color: 'White',
      year: 2020,
      plate_number: 'ABC123',
      vehicle_type: 'sedan',
    });
    expect(driverVehicleRequestFromDraft(VALID_DRAFT, 4)).toEqual({
      make: 'Toyota',
      model: 'Camry',
      color: 'White',
      year: 2020,
      plate_number: 'ABC123',
      vehicle_type: 'sedan',
      expected_version: 4,
    });
    expect(driverVehicleRequestFromDraft({ ...VALID_DRAFT, vehicleType: 'SUV' as never }))
      .toMatchObject({ vehicle_type: 'suv' });
    const body = driverVehicleRequestFromDraft(VALID_DRAFT, 1);
    expect(Object.keys(body).sort()).toEqual([
      'color',
      'expected_version',
      'make',
      'model',
      'plate_number',
      'vehicle_type',
      'year',
    ]);
  });

  it('mirrors required, length, control-character, year and enum validation boundaries', () => {
    expect(validateDriverVehicleDraft(VALID_DRAFT, NOW)).toEqual({});
    expect(isDriverVehicleDraftValid(VALID_DRAFT, NOW)).toBe(true);
    expect(driverVehicleDraftErrors(emptyDriverVehicleDraft(), NOW)).toEqual({
      make: 'Make is required',
      model: 'Model is required',
      color: 'Color is required',
      year: 'Year is required',
      plateNumber: 'Plate number is required',
      vehicleType: 'Vehicle type is required',
    });
    expect(isDriverVehicleDraftValid(emptyDriverVehicleDraft(), NOW)).toBe(false);

    const exactlyMax = 'a'.repeat(64);
    expect(isDriverVehicleDraftValid({ ...VALID_DRAFT, make: exactlyMax }, NOW)).toBe(true);
    expect(validateDriverVehicleDraft({ ...VALID_DRAFT, make: 'a'.repeat(65) }, NOW)).toEqual({
      make: 'Invalid Make',
    });
    expect(validateDriverVehicleDraft({ ...VALID_DRAFT, plateNumber: 'AB\tC' }, NOW)).toEqual({
      plateNumber: 'Invalid Plate number',
    });
    expect(driverVehicleRequestFromDraft({ ...VALID_DRAFT, make: ` ${'é'.repeat(64)} ` }))
      .toBeDefined();
    expect(isDriverVehicleDraftValid({ ...VALID_DRAFT, model: 'é'.repeat(64) }, NOW)).toBe(true);
    expect(isDriverVehicleDraftValid({ ...VALID_DRAFT, model: 'é'.repeat(65) }, NOW)).toBe(false);
  });

  it('enforces the 1980..current UTC year + 1 range and rejects non-integer years', () => {
    expect(parseDriverVehicleYear('1980', NOW)).toBe(1980);
    expect(parseDriverVehicleYear('2027', NOW)).toBe(2027);
    expect(parseDriverVehicleYear('1979', NOW)).toBeUndefined();
    expect(parseDriverVehicleYear('2028', NOW)).toBeUndefined();
    expect(parseDriverVehicleYear('2020.5', NOW)).toBeUndefined();
    expect(parseDriverVehicleYear('', NOW)).toBeUndefined();
    expect(validateDriverVehicleDraft({ ...VALID_DRAFT, year: '1979' }, NOW)).toEqual({
      year: 'Invalid year',
    });
    expect(validateDriverVehicleDraft({ ...VALID_DRAFT, year: '2028' }, NOW)).toEqual({
      year: 'Invalid year',
    });
    expect(validateDriverVehicleDraft({ ...VALID_DRAFT, year: 'not-a-year' }, NOW)).toEqual({
      year: 'Invalid year',
    });
  });

  it('accepts all seven enum values and rejects unknown types', () => {
    expect(DRIVER_VEHICLE_TYPES).toHaveLength(7);
    for (const type of DRIVER_VEHICLE_TYPES) {
      expect(isDriverVehicleDraftValid({ ...VALID_DRAFT, vehicleType: type }, NOW)).toBe(true);
      expect(DRIVER_VEHICLE_TYPE_LABELS[type].length).toBeGreaterThan(0);
    }
    expect(validateDriverVehicleDraft({ ...VALID_DRAFT, vehicleType: 'truck' as never }, NOW))
      .toEqual({ vehicleType: 'Invalid vehicle type' });
  });
});

describe('driver vehicle stale conflict classification', () => {
  it('matches only the documented stale public 409 message', () => {
    expect(isStaleDriverVehicleConflict(
      failure(409, 'CONFLICT', DRIVER_VEHICLE_CONFLICT_MESSAGE),
    )).toBe(true);
    expect(isStaleDriverVehicleConflict(
      failure(409, 'CONFLICT', '  Vehicle details were modified; refresh and retry '),
    )).toBe(true);
    expect(isStaleDriverVehicleConflict(
      failure(409, 'CONFLICT', 'ride state changed, please retry'),
    )).toBe(false);
    expect(isStaleDriverVehicleConflict(
      failure(409, 'IDEMPOTENCY_KEY_REUSED', DRIVER_VEHICLE_CONFLICT_MESSAGE),
    )).toBe(false);
    expect(isStaleDriverVehicleConflict(
      failure(400, 'BAD_REQUEST', DRIVER_VEHICLE_CONFLICT_MESSAGE),
    )).toBe(false);
    expect(isStaleDriverVehicleConflict(new Error('offline'))).toBe(false);
  });
});

describe('driver vehicle API facade', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  function captureFetch(responseBody: unknown, status = 200) {
    const calls: Array<{ url: string; method: string; body: unknown }> = [];
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
      calls.push({
        url,
        method: init?.method ?? 'GET',
        body: typeof init?.body === 'string' ? JSON.parse(init.body) as unknown : undefined,
      });
      return new Response(JSON.stringify(responseBody), {
        status,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;
    return calls;
  }

  it('calls GET/PUT /api/v1/driver/me/vehicle through the generated operations', async () => {
    const calls = captureFetch({ vehicle: VEHICLE_API });
    const body = driverVehicleRequestFromDraft(VALID_DRAFT, 4);
    await driverApi.getDriverVehicle();
    await driverApi.updateDriverVehicle(body);

    expect(calls[0]).toMatchObject({
      method: 'GET',
      body: undefined,
    });
    expect(calls[0]?.url).toContain('/api/v1/driver/me/vehicle');
    expect(calls[1]).toMatchObject({
      method: 'PUT',
      body: {
        make: 'Toyota',
        model: 'Camry',
        color: 'White',
        year: 2020,
        plate_number: 'ABC123',
        vehicle_type: 'sedan',
        expected_version: 4,
      },
    });
    expect(calls[1]?.url).toContain('/api/v1/driver/me/vehicle');
  });

  it('normalizes API errors to the public error contract', async () => {
    captureFetch({ error: { code: 'VALIDATION_ERROR', message: 'Invalid year' } }, 422);
    await expect(driverApi.updateDriverVehicle(driverVehicleRequestFromDraft(VALID_DRAFT)))
      .rejects.toMatchObject({
        status: 422,
        code: 'VALIDATION_ERROR',
        message: 'Invalid year',
      });
  });
});

describe('driver vehicle load/save flow', () => {
  it('loads null and vehicle responses without inventing state', async () => {
    const empty = await loadDriverVehicle({
      getDriverVehicle: vi.fn().mockResolvedValue({ vehicle: null }),
      isCurrent: () => true,
    });
    expect(empty).toEqual({ kind: 'loaded', response: { vehicle: null } });
    expect(vehicleFromApi(empty.kind === 'loaded' ? empty.response : undefined)).toBeNull();

    const loaded = await loadDriverVehicle({
      getDriverVehicle: vi.fn().mockResolvedValue({ vehicle: VEHICLE_API }),
      isCurrent: () => true,
    });
    expect(loaded.kind).toBe('loaded');
    expect(vehicleFromApi(loaded.kind === 'loaded' ? loaded.response : undefined)).toEqual(VEHICLE);
  });

  it('saves first create without expected_version and edits with the loaded version', async () => {
    const updateDriverVehicle = vi.fn().mockResolvedValue({ vehicle: { ...VEHICLE_API, version: 1 } });
    const first = await saveDriverVehicle({ updateDriverVehicle, isCurrent: () => true }, {
      draft: VALID_DRAFT,
    });
    expect(first.kind).toBe('saved');
    expect(updateDriverVehicle).toHaveBeenCalledWith({
      make: 'Toyota',
      model: 'Camry',
      color: 'White',
      year: 2020,
      plate_number: 'ABC123',
      vehicle_type: 'sedan',
    });

    const edited = await saveDriverVehicle({ updateDriverVehicle, isCurrent: () => true }, {
      draft: VALID_DRAFT,
      expectedVersion: 1,
    });
    expect(edited.kind).toBe('saved');
    expect(updateDriverVehicle).toHaveBeenLastCalledWith({
      make: 'Toyota',
      model: 'Camry',
      color: 'White',
      year: 2020,
      plate_number: 'ABC123',
      vehicle_type: 'sedan',
      expected_version: 1,
    });
  });

  it('surfaces 422/5xx messages verbatim and classifies stale 409 without auto-retry', async () => {
    const validation = await saveDriverVehicle({
      updateDriverVehicle: vi.fn().mockRejectedValue(
        failure(422, 'VALIDATION_ERROR', 'Invalid plate number'),
      ),
      isCurrent: () => true,
    }, { draft: VALID_DRAFT, expectedVersion: 2 });
    expect(validation).toEqual({ kind: 'error', message: 'Invalid plate number' });

    const outage = await saveDriverVehicle({
      updateDriverVehicle: vi.fn().mockRejectedValue(
        failure(500, 'INTERNAL', 'failed to save vehicle'),
      ),
      isCurrent: () => true,
    }, { draft: VALID_DRAFT, expectedVersion: 2 });
    expect(outage).toEqual({ kind: 'error', message: 'failed to save vehicle' });

    const updateDriverVehicle = vi.fn().mockRejectedValue(
      failure(409, 'CONFLICT', DRIVER_VEHICLE_CONFLICT_MESSAGE),
    );
    const stale = await saveDriverVehicle({ updateDriverVehicle, isCurrent: () => true }, {
      draft: VALID_DRAFT,
      expectedVersion: 2,
    });
    expect(stale).toEqual({ kind: 'stale', message: DRIVER_VEHICLE_CONFLICT_MESSAGE });
    expect(updateDriverVehicle).toHaveBeenCalledTimes(1);

    const contextual = await saveDriverVehicle({
      updateDriverVehicle: vi.fn().mockRejectedValue(
        failure(409, 'CONFLICT', 'ride state changed, please retry'),
      ),
      isCurrent: () => true,
    }, { draft: VALID_DRAFT, expectedVersion: 2 });
    expect(contextual).toEqual({ kind: 'error', message: 'ride state changed, please retry' });
  });

  it('surfaces load errors publicly and ignores stale/unmounted responses', async () => {
    const loadError = await loadDriverVehicle({
      getDriverVehicle: vi.fn().mockRejectedValue(
        failure(500, 'INTERNAL', 'failed to load vehicle'),
      ),
      isCurrent: () => true,
    });
    expect(loadError).toEqual({ kind: 'error', message: 'failed to load vehicle' });

    let current = true;
    const pendingLoad = deferred<unknown>();
    const lateLoad = loadDriverVehicle({
      getDriverVehicle: () => pendingLoad.promise,
      isCurrent: () => current,
    });
    current = false;
    pendingLoad.resolve({ vehicle: VEHICLE_API });
    await expect(lateLoad).resolves.toEqual({ kind: 'ignored' });

    let saveCurrent = true;
    const pendingSave = deferred<unknown>();
    const lateSave = saveDriverVehicle({
      updateDriverVehicle: () => pendingSave.promise,
      isCurrent: () => saveCurrent,
    }, { draft: VALID_DRAFT, expectedVersion: 4 });
    saveCurrent = false;
    pendingSave.resolve({ vehicle: { ...VEHICLE_API, version: 5 } });
    await expect(lateSave).resolves.toEqual({ kind: 'ignored' });
  });
});
