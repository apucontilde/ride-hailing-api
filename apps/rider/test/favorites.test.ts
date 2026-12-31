import { describe, expect, it } from 'vitest';
import { createMemoryStorage, createSessionStore } from '@poc/core';
import type { CallArgs, OperationDescriptor } from '@ride-hailing/api-client';
import {
  favoriteFromApi,
  favoriteRequestBody,
  favoriteToPlace,
  favoritesFromResponse,
  favoritesReducer,
  initialFavoritesState,
  prependFavorite,
  reinsertFavorite,
  removeFavoriteFromList,
  type FavoritesState,
  type RiderFavorite,
} from '../src/features/favorites/favorites';
import { RiderApi, apiFailureMessage } from '../src/services/api';

function favorite(overrides: Partial<RiderFavorite> = {}): RiderFavorite {
  return {
    id: 'fav-1',
    name: 'Home',
    address: '1 Main St',
    lat: 9.93,
    lng: -84.08,
    provider: '',
    placeId: null,
    createdAt: '2026-12-28T00:00:00Z',
    updatedAt: '2026-12-28T00:00:00Z',
    ...overrides,
  };
}

function apiFavorite(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'fav-1',
    name: 'Home',
    address: '1 Main St',
    lat: 9.93,
    lng: -84.08,
    provider: '',
    place_id: null,
    created_at: '2026-12-28T00:00:00Z',
    updated_at: '2026-12-28T00:00:00Z',
    ...overrides,
  };
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('favorite projection', () => {
  it('projects persisted favorites in the newest-first API order', () => {
    const result = favoritesFromResponse({
      favorites: [
        apiFavorite({ id: 'fav-new', name: ' Work ', address: ' 2 Side St ', provider: 'google', place_id: 'place-2' }),
        apiFavorite({ id: 'fav-old', name: 'Home', address: '', place_id: null }),
      ],
    });
    expect(result).toEqual([
      {
        id: 'fav-new',
        name: 'Work',
        address: '2 Side St',
        lat: 9.93,
        lng: -84.08,
        provider: 'google',
        placeId: 'place-2',
        createdAt: '2026-12-28T00:00:00Z',
        updatedAt: '2026-12-28T00:00:00Z',
      },
      {
        id: 'fav-old',
        name: 'Home',
        address: '',
        lat: 9.93,
        lng: -84.08,
        provider: '',
        placeId: null,
        createdAt: '2026-12-28T00:00:00Z',
        updatedAt: '2026-12-28T00:00:00Z',
      },
    ]);
  });

  it('drops malformed rows and never fabricates ids or coordinates', () => {
    expect(favoritesFromResponse(null)).toEqual([]);
    expect(favoritesFromResponse({ favorites: 'nope' })).toEqual([]);
    expect(favoritesFromResponse({
      favorites: [
        apiFavorite(),
        { ...apiFavorite({ id: 'missing-id' }), id: '' },
        { ...apiFavorite({ id: 'no-name' }), name: '   ' },
        { ...apiFavorite({ id: 'bad-lat' }), lat: 200 },
        { ...apiFavorite({ id: 'missing-lng' }), lng: 'x' },
        null,
      ],
    }).map((item) => item.id)).toEqual(['fav-1']);
    expect(favoriteFromApi({ id: 'only-id' })).toBeUndefined();
  });
});

describe('favorite save request body', () => {
  it('sends required name/lat/lng plus available optional fields only', () => {
    const body = favoriteRequestBody({
      lat: 9.93,
      lng: -84.08,
      label: ' 1 Main St ',
      provider: ' google ',
      placeId: ' place-1 ',
    });
    expect(body).toEqual({
      name: '1 Main St',
      address: '1 Main St',
      lat: 9.93,
      lng: -84.08,
      provider: 'google',
      place_id: 'place-1',
    });
    expect('rider_id' in (body as Record<string, unknown>)).toBe(false);
  });

  it('omits empty optional fields and falls back to a mode label for the required name', () => {
    const body = favoriteRequestBody({ lat: 0, lng: 0 }, { fallbackName: 'Pickup' });
    expect(body).toEqual({ name: 'Pickup', lat: 0, lng: 0 });
    expect(favoriteRequestBody({
      lat: 1,
      lng: 2,
      label: '   ',
      provider: '',
      placeId: '',
    }, { name: '   ', address: ' ', fallbackName: 'Destination' })).toEqual({
      name: 'Destination',
      lat: 1,
      lng: 2,
    });
  });

  it('refuses invalid coordinates and clamps fields to backend limits', () => {
    expect(favoriteRequestBody({ lat: Number.NaN, lng: 2 })).toBeUndefined();
    expect(favoriteRequestBody({ lat: 91, lng: 2 })).toBeUndefined();
    expect(favoriteRequestBody({ lat: 1, lng: -181 })).toBeUndefined();
    const body = favoriteRequestBody(
      { lat: 1, lng: 2, label: 'x'.repeat(600), provider: 'p'.repeat(80), placeId: 'i'.repeat(300) },
    );
    expect(body?.name).toHaveLength(80);
    expect(body?.address).toHaveLength(500);
    expect(body?.provider).toHaveLength(64);
    expect(body?.place_id).toHaveLength(255);
  });

  it('maps a favorite back to the normal place-selection shape', () => {
    expect(favoriteToPlace(favorite({
      name: 'Work',
      address: '',
      provider: 'google',
      placeId: 'place-2',
    }))).toEqual({
      id: 'fav-1',
      name: 'Work',
      lat: 9.93,
      lng: -84.08,
      provider: 'google',
      placeId: 'place-2',
    });
    expect(favoriteToPlace(favorite())).toMatchObject({ address: '1 Main St' });
  });
});

describe('favorites state and optimistic removal', () => {
  it('removes optimistically and reverts to the exact original slot on failure', () => {
    const first = favorite({ id: 'fav-1' });
    const second = favorite({ id: 'fav-2' });
    const third = favorite({ id: 'fav-3' });
    let state: FavoritesState = {
      ...initialFavoritesState(),
      loading: false,
      favorites: [first, second, third],
    };

    const removal = removeFavoriteFromList(state.favorites, 'fav-2');
    expect(removal.removed).toEqual({ favorite: second, index: 1 });
    expect(removal.next.map((item) => item.id)).toEqual(['fav-1', 'fav-3']);
    state = favoritesReducer(state, { type: 'removeOptimistic', id: 'fav-2' });
    expect(state.favorites.map((item) => item.id)).toEqual(['fav-1', 'fav-3']);

    state = favoritesReducer(state, {
      type: 'removeFailed',
      favorite: removal.removed!.favorite,
      index: removal.removed!.index,
      message: 'favorite not found',
    });
    expect(state.favorites).toEqual([first, second, third]);
    expect(state.actionError).toBe('favorite not found');
    expect(reinsertFavorite(state.favorites, second, 1)).toEqual([first, second, third]);
  });

  it('never shows a failed write as saved and prepends only persisted saves', () => {
    let state: FavoritesState = {
      ...initialFavoritesState(),
      loading: false,
      favorites: [favorite({ id: 'fav-1' })],
    };
    state = favoritesReducer(state, { type: 'saveStarted' });
    expect(state.saving).toBe(true);
    state = favoritesReducer(state, { type: 'saveFailed', message: 'favorite already exists' });
    expect(state.saving).toBe(false);
    expect(state.actionError).toBe('favorite already exists');
    expect(state.favorites.map((item) => item.id)).toEqual(['fav-1']);

    const saved = favorite({ id: 'fav-2', name: 'Work' });
    state = favoritesReducer(state, { type: 'saveSucceeded', favorite: saved });
    expect(state.favorites.map((item) => item.id)).toEqual(['fav-2', 'fav-1']);
    expect(state.actionError).toBeUndefined();
    expect(prependFavorite(state.favorites, saved).map((item) => item.id)).toEqual(['fav-2', 'fav-1']);
  });

  it('starts loading, keeps load failures empty and retryable, and preserves API messages', () => {
    let state = initialFavoritesState();
    expect(state.loading).toBe(true);
    state = favoritesReducer(state, { type: 'loadStarted' });
    state = favoritesReducer(state, { type: 'loadFailed', message: 'failed to load favorites' });
    expect(state).toMatchObject({
      loading: false,
      favorites: [],
      loadError: 'failed to load favorites',
    });
    state = favoritesReducer(state, { type: 'loadStarted' });
    expect(state.loading).toBe(true);
    expect(state.loadError).toBeUndefined();
    state = favoritesReducer(state, {
      type: 'loadSucceeded',
      favorites: [favorite({ id: 'fav-1' })],
    });
    expect(state).toMatchObject({
      loading: false,
      loadError: undefined,
      favorites: [{ id: 'fav-1' }],
    });
    state = favoritesReducer(state, { type: 'removeOptimistic', id: 'missing' });
    expect(state.favorites).toHaveLength(1);
  });
});

describe('rider favorites API facade', () => {
  it('routes list/create/delete through generated operations', async () => {
    class RecordingApi extends RiderApi {
      readonly calls: Array<{ id: string; args: CallArgs }> = [];
      override async call<T>(operation: OperationDescriptor<T>, args: CallArgs = {}): Promise<T> {
        this.calls.push({ id: operation.id, args });
        return {} as T;
      }
    }
    const api = new RecordingApi();
    const body = {
      name: 'Home',
      address: '1 Main St',
      lat: 9.93,
      lng: -84.08,
      provider: 'google',
      place_id: 'place-1',
    };

    await api.favorites();
    await api.addFavorite(body);
    await api.deleteFavorite('fav-1');

    expect(api.calls.map((call) => call.id)).toEqual([
      'getRiderFavorites',
      'postRiderFavorites',
      'deleteRiderFavoritesById',
    ]);
    expect(api.calls[0]?.args).toEqual({});
    expect(api.calls[1]?.args).toEqual({ body });
    expect(api.calls[2]?.args).toEqual({ path: { id: 'fav-1' } });
  });

  it('uses the real endpoints and surfaces API error messages verbatim', async () => {
    const session = createSessionStore(createMemoryStorage());
    await session.save({ accessToken: 'token-1', refreshToken: 'refresh-1' });
    const calls: Array<{ url: string; method: string; body: unknown }> = [];
    const fetchMock = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const method = init?.method ?? 'GET';
      const rawBody = init?.body;
      const body = typeof rawBody === 'string' ? JSON.parse(rawBody) as unknown : undefined;
      calls.push({ url, method, body });
      if (method === 'GET' && url.endsWith('/api/v1/rider/favorites')) {
        return jsonResponse(200, { favorites: [apiFavorite()] });
      }
      if (method === 'POST' && url.endsWith('/api/v1/rider/favorites')) {
        return jsonResponse(409, {
          error: { code: 'CONFLICT', message: 'favorite already exists' },
        });
      }
      if (method === 'DELETE' && url.endsWith('/api/v1/rider/favorites/fav-1')) {
        return jsonResponse(404, {
          error: { code: 'NOT_FOUND', message: 'favorite not found' },
        });
      }
      return jsonResponse(404, { error: { code: 'NOT_FOUND', message: 'unexpected' } });
    }) as typeof fetch;

    const api = new RiderApi({ session, fetch: fetchMock });
    const list = await api.favorites();
    expect(favoritesFromResponse(list).map((item) => item.id)).toEqual(['fav-1']);

    const addBody = { name: 'Home', lat: 9.93, lng: -84.08, address: '1 Main St' };
    await expect(api.addFavorite(addBody)).rejects.toMatchObject({
      status: 409,
      code: 'CONFLICT',
      message: 'favorite already exists',
    });
    try {
      await api.addFavorite(addBody);
    } catch (cause) {
      expect(apiFailureMessage(cause)).toBe('favorite already exists');
    }

    await expect(api.deleteFavorite('fav-1')).rejects.toMatchObject({
      status: 404,
      code: 'NOT_FOUND',
      message: 'favorite not found',
    });
    expect(calls.map((call) => `${call.method} ${call.url}`)).toContain(
      'DELETE http://127.0.0.1:8099/api/v1/rider/favorites/fav-1',
    );
    expect(calls.find((call) => call.method === 'POST')?.body).toEqual(addBody);
  });
});
