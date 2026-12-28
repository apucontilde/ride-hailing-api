import { describe, expect, it } from 'vitest';
import { ApiFailure, createMemoryStorage, createSessionStore } from '@poc/core';
import type { CallArgs, OperationDescriptor } from '@ride-hailing/api-client';
import {
  normalizeGeocodePlace,
  normalizePlaceDetails,
  reverseGeocodePoint,
} from '../src/features/ride/places';
import {
  classifyPlaceDetailError,
  initialPlaceDetailState,
  placeDetailsReducer,
  retryPlaceDetails,
} from '../src/features/search/placeDetails';
import { RiderApi, apiFailureMessage } from '../src/services/api';

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('place details and geocode normalization', () => {
  it('normalizes a real details payload with category and coordinates', () => {
    expect(normalizePlaceDetails({
      id: 'place-uuid-1',
      name: ' E2E Destination Plaza ',
      category: ' landmark ',
      address: ' 1 E2E Way ',
      lat: 40.758,
      lng: -73.9855,
    })).toEqual({
      id: 'place-uuid-1',
      name: 'E2E Destination Plaza',
      address: '1 E2E Way',
      category: 'landmark',
      lat: 40.758,
      lng: -73.9855,
    });
  });

  it('keeps null/malformed details explicitly empty and never invents an address', () => {
    expect(normalizePlaceDetails(null)).toBeUndefined();
    expect(normalizePlaceDetails(undefined)).toBeUndefined();
    expect(normalizePlaceDetails({})).toBeUndefined();
    expect(normalizePlaceDetails({ id: 'only-id', address: '   ' })).toBeUndefined();
    const noAddress = normalizePlaceDetails({
      id: 'place-2',
      name: 'Plaza only',
      address: null,
      latitude: 1,
      longitude: 2,
    });
    expect(noAddress).toEqual({
      id: 'place-2',
      name: 'Plaza only',
      lat: 1,
      lng: 2,
    });
    expect(noAddress?.address).toBeUndefined();
    expect(normalizeGeocodePlace({ name: 'Only name' })).toMatchObject({ name: 'Only name' });
  });

  it('resolves reverse geocode labels and treats place:null as explicitly empty', async () => {
    const resolved = await reverseGeocodePoint(
      async () => ({
        place: { id: 'p1', name: 'Plaza', address: '1 E2E Way', lat: 1, lng: 2 },
      }),
      1,
      2,
    );
    expect(resolved).toMatchObject({ status: 'resolved', label: '1 E2E Way' });

    const nullPlace = await reverseGeocodePoint(async () => ({ place: null }), 1, 2);
    expect(nullPlace).toEqual({ status: 'empty' });

    const malformed = await reverseGeocodePoint(async () => ({ place: { id: 'p1' } }), 1, 2);
    expect(malformed).toEqual({ status: 'empty' });
  });

  it('surfaces the public API error.message verbatim from reverse geocode failures', async () => {
    const outcome = await reverseGeocodePoint(async () => {
      throw new ApiFailure({
        status: 500,
        code: 'INTERNAL',
        message: 'failed to query places',
        retryable: true,
      });
    }, 1, 2);
    expect(outcome).toEqual({ status: 'error', message: 'failed to query places' });
  });
});

describe('place detail surface state machine', () => {
  it('moves through loading, ready, empty, and not-found/error states', () => {
    let state = initialPlaceDetailState();
    expect(state).toMatchObject({ placeId: undefined, loading: false, empty: false });

    state = placeDetailsReducer(state, { type: 'open', placeId: 'place-1' });
    expect(state).toMatchObject({ placeId: 'place-1', loading: true, error: undefined });

    const place = normalizePlaceDetails({ id: 'place-1', name: 'Plaza', address: '1 Way' });
    state = placeDetailsReducer(state, { type: 'loaded', placeId: 'place-1', place });
    expect(state).toMatchObject({
      placeId: 'place-1',
      loading: false,
      error: undefined,
      empty: false,
      place: { name: 'Plaza', address: '1 Way' },
    });

    state = placeDetailsReducer(state, {
      type: 'loaded',
      placeId: 'place-1',
      place: undefined,
    });
    expect(state).toMatchObject({ loading: false, place: undefined, empty: true, error: undefined });
  });

  it('keeps API errors verbatim and retry clears the error while preserving the place id', () => {
    let state = placeDetailsReducer(initialPlaceDetailState(), {
      type: 'open',
      placeId: 'missing-id',
    });
    const failure = classifyPlaceDetailError(new ApiFailure({
      status: 404,
      code: 'NOT_FOUND',
      message: 'place not found',
      retryable: false,
    }));
    expect(failure).toEqual({ errorKind: 'not-found', message: 'place not found' });
    state = placeDetailsReducer(state, {
      type: 'failed',
      placeId: 'missing-id',
      message: failure.message,
      errorKind: failure.errorKind,
    });
    expect(state).toMatchObject({
      placeId: 'missing-id',
      loading: false,
      empty: false,
      error: 'place not found',
      errorKind: 'not-found',
    });

    state = retryPlaceDetails(state);
    expect(state).toMatchObject({
      placeId: 'missing-id',
      loading: true,
      error: undefined,
      errorKind: undefined,
    });

    const serverError = classifyPlaceDetailError(new ApiFailure({
      status: 500,
      code: 'INTERNAL',
      message: 'failed to load place',
      retryable: true,
    }));
    expect(serverError).toEqual({ errorKind: 'error', message: 'failed to load place' });
  });

  it('ignores stale responses for a different selected place id', () => {
    const open = placeDetailsReducer(initialPlaceDetailState(), {
      type: 'open',
      placeId: 'place-new',
    });
    expect(placeDetailsReducer(open, {
      type: 'loaded',
      placeId: 'place-old',
      place: normalizePlaceDetails({ id: 'place-old', name: 'Old' }),
    })).toBe(open);
    expect(placeDetailsReducer(open, {
      type: 'failed',
      placeId: 'place-old',
      message: 'old failure',
      errorKind: 'error',
    })).toBe(open);
    expect(placeDetailsReducer(open, { type: 'close' })).toEqual(initialPlaceDetailState());
  });
});

describe('rider geocode/details API facades', () => {
  it('routes through the generated geocode and details operations', async () => {
    class RecordingApi extends RiderApi {
      readonly calls: Array<{ id: string; args: CallArgs }> = [];
      override async call<T>(operation: OperationDescriptor<T>, args: CallArgs = {}): Promise<T> {
        this.calls.push({ id: operation.id, args });
        return { place: null } as unknown as T;
      }
    }
    const api = new RecordingApi();
    await api.geocode(40.758, -73.9855);
    await api.details('place-uuid-1');
    expect(api.calls).toEqual([
      { id: 'getPlacesGeocode', args: { query: { lat: 40.758, lng: -73.9855 } } },
      { id: 'getPlacesDetails', args: { query: { id: 'place-uuid-1' } } },
    ]);
  });

  it('uses the real endpoints and preserves details error messages', async () => {
    const session = createSessionStore(createMemoryStorage());
    await session.save({ accessToken: 'token-1', refreshToken: 'refresh-1' });
    const calls: Array<{ url: string; method: string; authorization: string | null }> = [];
    const fetchMock = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const headers = new Headers(init?.headers);
      calls.push({ url, method: init?.method ?? 'GET', authorization: headers.get('Authorization') });
      if (url.includes('/api/v1/places/geocode')) {
        return jsonResponse(200, { place: null });
      }
      if (url.includes('/api/v1/places/details') && url.includes('id=place-1')) {
        return jsonResponse(200, {
          place: { id: 'place-1', name: 'Plaza', address: '1 Way', lat: 1, lng: 2 },
        });
      }
      if (url.includes('/api/v1/places/details')) {
        return jsonResponse(404, {
          error: { code: 'NOT_FOUND', message: 'place not found' },
        });
      }
      return jsonResponse(404, { error: { code: 'NOT_FOUND', message: 'unexpected' } });
    }) as typeof fetch;

    const api = new RiderApi({ session, fetch: fetchMock });
    expect(await api.geocode(1, 2)).toEqual({ place: null });
    const details = await api.details('place-1');
    expect(normalizePlaceDetails(details.place)).toMatchObject({ name: 'Plaza', address: '1 Way' });

    let caught: unknown;
    try {
      await api.details('missing-id');
    } catch (cause) {
      caught = cause;
    }
    expect(apiFailureMessage(caught)).toBe('place not found');
    expect(classifyPlaceDetailError(caught)).toEqual({
      errorKind: 'not-found',
      message: 'place not found',
    });
    expect(calls.every((call) => call.method === 'GET')).toBe(true);
    expect(calls.every((call) => call.authorization === 'Bearer token-1')).toBe(true);
  });
});
