import { describe, expect, it, vi } from 'vitest';
import { createMemoryStorage, createSessionStore } from '@poc/core';
import type { CallArgs, ModelRide, OperationDescriptor } from '@ride-hailing/api-client';
import {
  expectationFromVersion,
  isConflictFailure,
  nextEntityVersion,
  parseEntityVersion,
} from '../src/features/consistency/version';
import {
  isDestinationConflict,
  rideExpectedVersion,
  rideVersion,
} from '../src/features/ride/destination';
import { runDestinationChange } from '../src/features/ride/destinationFlow';
import { isRidePaymentConflict } from '../src/features/payments/payments';
import { runRidePaymentChange } from '../src/features/payments/paymentFlow';
import { RiderApi } from '../src/services/api';

function makeRide(id: string, status: string, extra: Partial<ModelRide> = {}): ModelRide {
  return {
    id,
    rider_id: 'rider-1',
    status,
    pickup_lat: 9.93,
    pickup_lng: -84.08,
    dropoff_lat: 9.94,
    dropoff_lng: -84.09,
    version: 1,
    ...extra,
  } as unknown as ModelRide;
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

interface FetchCall {
  readonly url: string;
  readonly method: string;
  readonly body: unknown;
  readonly headers: Headers;
}

function fakeFetch(handler: (call: FetchCall) => Response): typeof fetch & { readonly calls: FetchCall[] } {
  const calls: FetchCall[] = [];
  const fn = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const headers = new Headers(init?.headers);
    const rawBody = init?.body;
    const body = typeof rawBody === 'string' ? JSON.parse(rawBody) as unknown : undefined;
    const call: FetchCall = { url, method: init?.method ?? 'GET', body, headers };
    calls.push(call);
    return handler(call);
  }) as typeof fetch & { calls: FetchCall[] };
  Object.assign(fn, { calls });
  return fn;
}

describe('version helpers', () => {
  it('parses only non-negative safe integer versions', () => {
    expect(parseEntityVersion(0)).toBe(0);
    expect(parseEntityVersion(3)).toBe(3);
    expect(parseEntityVersion(-1)).toBeUndefined();
    expect(parseEntityVersion(1.5)).toBeUndefined();
    expect(parseEntityVersion('3')).toBeUndefined();
    expect(parseEntityVersion(Number.NaN)).toBeUndefined();
    expect(parseEntityVersion(Number.POSITIVE_INFINITY)).toBeUndefined();
    expect(parseEntityVersion(Number.MAX_SAFE_INTEGER + 1)).toBeUndefined();
    expect(parseEntityVersion(null)).toBeUndefined();
    expect(parseEntityVersion(undefined)).toBeUndefined();
  });

  it('builds expectations only from a loaded version and only advances from confirmed responses', () => {
    expect(expectationFromVersion(3)).toBe(3);
    expect(expectationFromVersion(0)).toBeUndefined();
    expect(expectationFromVersion(undefined)).toBeUndefined();
    expect(expectationFromVersion(-2)).toBeUndefined();
    expect(expectationFromVersion('3')).toBeUndefined();

    expect(nextEntityVersion(2, 3)).toBe(3);
    expect(nextEntityVersion(2, 0)).toBe(0);
    expect(nextEntityVersion(2, '3')).toBe(2);
    expect(nextEntityVersion(2, undefined)).toBe(2);
    expect(nextEntityVersion(undefined, 1)).toBe(1);
  });

  it('recognizes only 409 CONFLICT failures as conflicts', () => {
    expect(isConflictFailure({ status: 409, code: 'CONFLICT', message: 'x' })).toBe(true);
    expect(isConflictFailure({ status: 409, code: 'IDEMPOTENCY_KEY_REUSED', message: 'x' })).toBe(false);
    expect(isConflictFailure({ status: 422, code: 'CONFLICT', message: 'x' })).toBe(false);
    expect(isConflictFailure(null)).toBe(false);
  });
});

describe('destination helpers and flow', () => {
  it('extracts ride versions and classifies destination conflicts without swallowing unrelated 409s', () => {
    const ride = makeRide('r1', 'accepted', { version: 4 });
    expect(rideVersion(ride)).toBe(4);
    expect(rideExpectedVersion(ride)).toBe(4);
    expect(rideExpectedVersion(makeRide('r1', 'accepted', { version: 0 }))).toBeUndefined();
    expect(isDestinationConflict({
      status: 409,
      code: 'CONFLICT',
      message: 'ride destination can no longer be changed',
    })).toBe(true);
    expect(isDestinationConflict({
      status: 409,
      code: 'CONFLICT',
      message: 'payment method can no longer be changed',
    })).toBe(false);
    expect(isDestinationConflict({
      status: 409,
      code: 'IDEMPOTENCY_KEY_REUSED',
      message: 'ride destination can no longer be changed',
    })).toBe(false);
  });

  it('sends expected_version in the destination body and supports GET /rides/:id', async () => {
    class RecordingApi extends RiderApi {
      readonly calls: Array<{ id: string; args: CallArgs }> = [];
      override async call<T>(operation: OperationDescriptor<T>, args: CallArgs = {}): Promise<T> {
        this.calls.push({ id: operation.id, args });
        return {} as T;
      }
    }
    const api = new RecordingApi();
    await api.changeDestination('ride-1', { lat: 1, lng: 2, label: 'Cafe' }, 5);
    await api.changeDestination('ride-1', { lat: 1, lng: 2 }, 0);
    await api.getRide('ride-1');
    expect(api.calls).toEqual([
      {
        id: 'putRidesByIdDestination',
        args: {
          body: { lat: 1, lng: 2, address: 'Cafe', expected_version: 5 },
          path: { id: 'ride-1' },
          headers: { 'Idempotency-Key': expect.any(String) },
        },
      },
      {
        id: 'putRidesByIdDestination',
        args: {
          body: { lat: 1, lng: 2 },
          path: { id: 'ride-1' },
          headers: { 'Idempotency-Key': expect.any(String) },
        },
      },
      {
        id: 'getRidesById',
        args: { path: { id: 'ride-1' } },
      },
    ]);
  });

  it('refreshes on conflict and never auto-reissues the destination change', async () => {
    const refreshed = makeRide('ride-1', 'in_progress', {
      dropoff_lat: 5,
      dropoff_lng: 6,
      dropoff_address: 'Authoritative',
      version: 7,
    });
    const change = vi.fn(async () => {
      throw { status: 409, code: 'CONFLICT', message: 'ride destination can no longer be changed' };
    });
    const refresh = vi.fn(async () => ({
      ride: refreshed,
      stops: [{ id: 's1', lat: 5, lng: 6, address: 'Authoritative' }],
    }));
    const outcome = await runDestinationChange({
      change,
      refresh,
      isCurrent: () => true,
      isConflict: isDestinationConflict,
      failureFrom: (error) => error as { status: number; code: string; message: string },
    });
    expect(outcome).toMatchObject({
      kind: 'conflict',
      message: 'ride destination can no longer be changed',
      ride: { id: 'ride-1', version: 7, dropoff_address: 'Authoritative' },
    });
    expect(change).toHaveBeenCalledTimes(1);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('returns the confirmed ride/stops on success and ignores late responses', async () => {
    const updated = makeRide('ride-1', 'in_progress', { version: 8 });
    const success = await runDestinationChange({
      change: async () => ({ ride: updated, stops: [] }),
      refresh: vi.fn(async () => ({ ride: null, stops: [] })),
      isCurrent: () => true,
      isConflict: isDestinationConflict,
      failureFrom: (error) => error as { status: number; code: string; message: string },
    });
    expect(success).toEqual({ kind: 'changed', ride: updated, stops: [] });

    let current = true;
    const refresh = vi.fn(async () => ({ ride: updated, stops: [] }));
    const stale = await runDestinationChange({
      change: async () => {
        current = false;
        return { ride: updated, stops: [] };
      },
      refresh,
      isCurrent: () => current,
      isConflict: isDestinationConflict,
      failureFrom: (error) => error as { status: number; code: string; message: string },
    });
    expect(stale).toEqual({ kind: 'stale' });
    expect(refresh).not.toHaveBeenCalled();
  });

  it('keeps the original conflict message when the refresh itself fails, and does not refresh for unrelated errors', async () => {
    const conflict = await runDestinationChange({
      change: async () => {
        throw { status: 409, code: 'CONFLICT', message: 'ride destination can no longer be changed' };
      },
      refresh: async () => {
        throw { status: 500, code: 'INTERNAL', message: 'refresh failed' };
      },
      isCurrent: () => true,
      isConflict: isDestinationConflict,
      failureFrom: (error) => error as { status: number; code: string; message: string },
    });
    expect(conflict).toEqual({
      kind: 'conflict',
      message: 'ride destination can no longer be changed',
      refreshError: 'refresh failed',
    });

    const refresh = vi.fn(async () => ({ ride: null, stops: [] }));
    const failed = await runDestinationChange({
      change: async () => {
        throw { status: 409, code: 'IDEMPOTENCY_KEY_REUSED', message: 'reused' };
      },
      refresh,
      isCurrent: () => true,
      isConflict: isDestinationConflict,
      failureFrom: (error) => error as { status: number; code: string; message: string },
    });
    expect(failed).toEqual({ kind: 'failed', message: 'reused' });
    expect(refresh).not.toHaveBeenCalled();
  });
});

describe('ride payment-method flow', () => {
  it('refreshes the ride on a payment conflict and keeps the explicit retry target', async () => {
    const refreshed = makeRide('ride-1', 'completed', {
      payment_method_id: 'pm-1',
      payment_status: 'failed',
      version: 6,
    });
    const change = vi.fn(async () => {
      throw { status: 409, code: 'CONFLICT', message: 'payment method can no longer be changed' };
    });
    const refresh = vi.fn(async () => ({
      ride: refreshed,
      stops: [{ id: 's1', lat: 1, lng: 2, address: 'Stop' }],
    }));
    const outcome = await runRidePaymentChange({
      change,
      refresh,
      isCurrent: () => true,
      isConflict: isRidePaymentConflict,
      failureFrom: (error) => error as { status: number; code: string; message: string },
    });
    expect(outcome).toMatchObject({
      kind: 'conflict',
      message: 'payment method can no longer be changed',
      ride: { id: 'ride-1', version: 6, payment_method_id: 'pm-1' },
    });
    expect(change).toHaveBeenCalledTimes(1);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('returns failed for missing ride payloads and ignores stale conflict refreshes', async () => {
    const missing = await runRidePaymentChange({
      change: async () => ({}),
      refresh: vi.fn(async () => ({ ride: null, stops: [] })),
      isCurrent: () => true,
      isConflict: isRidePaymentConflict,
      failureFrom: (error) => error as { status: number; code: string; message: string },
    });
    expect(missing).toEqual({ kind: 'failed', message: 'The server did not return the updated ride.' });

    let current = true;
    const stale = await runRidePaymentChange({
      change: async () => {
        throw { status: 409, code: 'CONFLICT', message: 'payment method can no longer be changed' };
      },
      refresh: async () => {
        current = false;
        return { ride: makeRide('ride-1', 'accepted'), stops: [] };
      },
      isCurrent: () => current,
      isConflict: isRidePaymentConflict,
      failureFrom: (error) => error as { status: number; code: string; message: string },
    });
    expect(stale).toEqual({ kind: 'stale' });
  });
});

describe('profile optimistic concurrency wire format', () => {
  it('sends expected_version inside the profile body and applies the confirmed returned version', async () => {
    const session = createSessionStore(createMemoryStorage());
    await session.save({ accessToken: 'access', refreshToken: 'refresh' });
    const fetchMock = fakeFetch((call) => {
      if (call.method === 'GET') {
        return jsonResponse(200, {
          user: { email: 'rider@example.com', role: 'rider' },
          rider: { first_name: 'Alex', last_name: 'Rivera', version: 2 },
        });
      }
      expect(call.method).toBe('PUT');
      expect(call.body).toEqual({
        first_name: 'Alexis',
        last_name: 'Rivera',
        expected_version: 2,
      });
      return jsonResponse(409, {
        error: {
          code: 'CONFLICT',
          message: 'rider profile was modified; refresh and retry',
        },
      });
    });
    const api = new RiderApi({ session, fetch: fetchMock });

    const loaded = await api.me();
    expect(loaded.rider?.version).toBe(2);
    let failure: unknown;
    try {
      await api.updateProfile({ first_name: 'Alexis', last_name: 'Rivera' }, 2);
    } catch (cause) {
      failure = cause;
    }
    expect(failure).toMatchObject({
      status: 409,
      code: 'CONFLICT',
      message: 'rider profile was modified; refresh and retry',
    });
    expect(fetchMock.calls).toHaveLength(2);
  });

  it('omits expected_version from the profile body when no version was loaded', async () => {
    class RecordingApi extends RiderApi {
      readonly calls: Array<{ id: string; args: CallArgs }> = [];
      override async call<T>(operation: OperationDescriptor<T>, args: CallArgs = {}): Promise<T> {
        this.calls.push({ id: operation.id, args });
        return {} as T;
      }
    }
    const api = new RecordingApi();
    await api.updateProfile({ first_name: 'Alex' });
    expect(api.calls).toEqual([
      { id: 'putRiderMe', args: { body: { first_name: 'Alex' } } },
    ]);
  });
});
