import type { HandlerFavoriteRequest } from '@ride-hailing/api-client';
import type { PlaceResult } from '../ride/places';

const MAX_NAME_CHARS = 80;
const MAX_ADDRESS_CHARS = 500;
const MAX_PROVIDER_CHARS = 64;
const MAX_PLACE_ID_CHARS = 255;

/** Persisted favorite projected onto the fields this app renders or re-saves. */
export interface RiderFavorite {
  readonly id: string;
  readonly name: string;
  readonly address: string;
  readonly lat: number;
  readonly lng: number;
  readonly provider: string;
  readonly placeId: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** Minimal place shape accepted by the favorites save helper. */
export interface FavoritePoint {
  readonly lat: number;
  readonly lng: number;
  readonly label?: string | undefined;
  readonly provider?: string | undefined;
  readonly placeId?: string | undefined;
}

export interface FavoriteRequestBodyOptions {
  readonly name?: string | undefined;
  readonly address?: string | undefined;
  readonly provider?: string | undefined;
  readonly placeId?: string | null | undefined;
  readonly fallbackName?: string | undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function cleanString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function limitChars(value: string, max: number): string {
  const chars = Array.from(value);
  return chars.length > max ? chars.slice(0, max).join('') : value;
}

function optionalString(...values: unknown[]): string | undefined {
  for (const value of values) {
    const cleaned = cleanString(value);
    if (cleaned.length > 0) return cleaned;
  }
  return undefined;
}

export function validFavoriteCoordinates(lat: number, lng: number): boolean {
  return Number.isFinite(lat)
    && Number.isFinite(lng)
    && lat >= -90
    && lat <= 90
    && lng >= -180
    && lng <= 180;
}

/**
 * Project one favorite from the API. Malformed rows are dropped instead of
 * inventing an id, name, or coordinates the server never returned.
 */
export function favoriteFromApi(value: unknown): RiderFavorite | undefined {
  if (!isRecord(value)) return undefined;
  const id = cleanString(value.id);
  const name = cleanString(value.name);
  const lat = value.lat;
  const lng = value.lng;
  if (id.length === 0 || name.length === 0) return undefined;
  if (typeof lat !== 'number' || typeof lng !== 'number') return undefined;
  if (!validFavoriteCoordinates(lat, lng)) return undefined;
  const placeId = cleanString(value.place_id);
  return {
    id,
    name,
    address: cleanString(value.address),
    lat,
    lng,
    provider: cleanString(value.provider),
    placeId: placeId.length > 0 ? placeId : null,
    createdAt: cleanString(value.created_at),
    updatedAt: cleanString(value.updated_at),
  };
}

/**
 * The API returns favorites newest first (`created_at DESC, id DESC`); keep
 * that authoritative order and only drop malformed entries.
 */
export function favoritesFromResponse(response: unknown): RiderFavorite[] {
  if (!isRecord(response) || !Array.isArray(response.favorites)) return [];
  const favorites: RiderFavorite[] = [];
  for (const item of response.favorites) {
    const favorite = favoriteFromApi(item);
    if (favorite) favorites.push(favorite);
  }
  return favorites;
}

/**
 * Build the strict create body: `name`, `lat` and `lng` are required;
 * `address`, `provider` and `place_id` are sent only when actually available.
 * Returns undefined for invalid coordinates so callers never POST a fabricated
 * or out-of-range place.
 */
export function favoriteRequestBody(
  point: FavoritePoint,
  options: FavoriteRequestBodyOptions = {},
): HandlerFavoriteRequest | undefined {
  if (!validFavoriteCoordinates(point.lat, point.lng)) return undefined;
  const nameSource = optionalString(
    options.name,
    point.label,
    options.address,
    options.fallbackName,
    'Saved place',
  );
  if (nameSource === undefined) return undefined;
  const body: HandlerFavoriteRequest = {
    name: limitChars(nameSource, MAX_NAME_CHARS),
    lat: point.lat,
    lng: point.lng,
  };
  const address = limitChars(optionalString(options.address, point.label) ?? '', MAX_ADDRESS_CHARS);
  if (address.length > 0) body.address = address;
  const provider = limitChars(optionalString(options.provider, point.provider) ?? '', MAX_PROVIDER_CHARS);
  if (provider.length > 0) body.provider = provider;
  const placeId = optionalString(
    typeof options.placeId === 'string' ? options.placeId : undefined,
    options.placeId === null ? undefined : point.placeId,
  );
  if (placeId !== undefined) body.place_id = limitChars(placeId, MAX_PLACE_ID_CHARS);
  return body;
}

/** Selecting a favorite reuses the normal place-selection path. */
export function favoriteToPlace(favorite: RiderFavorite): PlaceResult {
  return {
    id: favorite.id,
    name: favorite.name,
    ...(favorite.address.length > 0 ? { address: favorite.address } : {}),
    lat: favorite.lat,
    lng: favorite.lng,
    ...(favorite.provider.length > 0 ? { provider: favorite.provider } : {}),
    ...(favorite.placeId !== null ? { placeId: favorite.placeId } : {}),
  };
}

export function prependFavorite(
  favorites: readonly RiderFavorite[],
  favorite: RiderFavorite,
): RiderFavorite[] {
  return [favorite, ...favorites.filter((item) => item.id !== favorite.id)];
}

export interface FavoriteRemovalResult {
  readonly next: RiderFavorite[];
  readonly removed?: {
    readonly favorite: RiderFavorite;
    readonly index: number;
  };
}

export function removeFavoriteFromList(
  favorites: readonly RiderFavorite[],
  id: string,
): FavoriteRemovalResult {
  const index = favorites.findIndex((item) => item.id === id);
  if (index < 0) return { next: [...favorites] };
  const favorite = favorites[index];
  if (!favorite) return { next: [...favorites] };
  return {
    next: [...favorites.slice(0, index), ...favorites.slice(index + 1)],
    removed: { favorite, index },
  };
}

/** Revert an optimistic removal by restoring the exact row at its old slot. */
export function reinsertFavorite(
  favorites: readonly RiderFavorite[],
  favorite: RiderFavorite,
  index: number,
): RiderFavorite[] {
  if (favorites.some((item) => item.id === favorite.id)) return [...favorites];
  const clamped = Math.max(0, Math.min(index, favorites.length));
  return [
    ...favorites.slice(0, clamped),
    favorite,
    ...favorites.slice(clamped),
  ];
}

export interface FavoritesState {
  readonly favorites: readonly RiderFavorite[];
  readonly loading: boolean;
  readonly saving: boolean;
  readonly loadError: string | undefined;
  readonly actionError: string | undefined;
}

export function initialFavoritesState(): FavoritesState {
  return {
    favorites: [],
    loading: true,
    saving: false,
    loadError: undefined,
    actionError: undefined,
  };
}

export type FavoritesAction =
  | { readonly type: 'loadStarted' }
  | { readonly type: 'loadSucceeded'; readonly favorites: readonly RiderFavorite[] }
  | { readonly type: 'loadFailed'; readonly message: string }
  | { readonly type: 'saveStarted' }
  | { readonly type: 'saveSucceeded'; readonly favorite: RiderFavorite }
  | { readonly type: 'saveFailed'; readonly message: string }
  | { readonly type: 'removeOptimistic'; readonly id: string }
  | { readonly type: 'removeSucceeded' }
  | {
      readonly type: 'removeFailed';
      readonly favorite: RiderFavorite;
      readonly index: number;
      readonly message: string;
    };

export function favoritesReducer(
  state: FavoritesState,
  action: FavoritesAction,
): FavoritesState {
  switch (action.type) {
    case 'loadStarted':
      return {
        ...state,
        loading: true,
        loadError: undefined,
        actionError: undefined,
      };
    case 'loadSucceeded':
      return {
        ...state,
        favorites: action.favorites,
        loading: false,
        loadError: undefined,
        actionError: undefined,
      };
    case 'loadFailed':
      return {
        ...state,
        favorites: [],
        loading: false,
        loadError: action.message,
      };
    case 'saveStarted':
      return {
        ...state,
        saving: true,
        actionError: undefined,
      };
    case 'saveSucceeded':
      return {
        ...state,
        favorites: prependFavorite(state.favorites, action.favorite),
        saving: false,
        actionError: undefined,
      };
    case 'saveFailed':
      return {
        ...state,
        saving: false,
        actionError: action.message,
      };
    case 'removeOptimistic': {
      const removal = removeFavoriteFromList(state.favorites, action.id);
      if (!removal.removed) return state;
      return {
        ...state,
        favorites: removal.next,
        actionError: undefined,
      };
    }
    case 'removeSucceeded':
      return {
        ...state,
        actionError: undefined,
      };
    case 'removeFailed':
      return {
        ...state,
        favorites: reinsertFavorite(state.favorites, action.favorite, action.index),
        actionError: action.message,
      };
  }
}
