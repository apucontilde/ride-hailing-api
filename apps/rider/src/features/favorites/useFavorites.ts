import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { apiFailureMessage, riderApi } from '../../services/api';
import {
  favoriteFromApi,
  favoriteRequestBody,
  favoritesFromResponse,
  favoritesReducer,
  initialFavoritesState,
  removeFavoriteFromList,
  type FavoritesState,
  type FavoritePoint,
  type RiderFavorite,
} from './favorites';

export interface FavoritesResource extends FavoritesState {
  readonly reload: () => void;
  readonly save: (point: FavoritePoint, fallbackName?: string) => Promise<void>;
  readonly remove: (id: string) => Promise<void>;
}

/**
 * Loads GET /rider/favorites on mount and owns save/remove mutations. Every
 * mutation updates only from the persisted API response; a failed delete
 * restores the optimistically removed row and exposes the API message verbatim.
 */
export function useFavorites(): FavoritesResource {
  const [state, dispatch] = useReducer(favoritesReducer, undefined, initialFavoritesState);
  const [version, setVersion] = useState(0);
  const requestIdRef = useRef(0);
  const mountedRef = useRef(true);
  const savingRef = useRef(false);
  const removingRef = useRef<Set<string>>(new Set());
  const favoritesRef = useRef<readonly RiderFavorite[]>(state.favorites);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    favoritesRef.current = state.favorites;
  }, [state.favorites]);

  useEffect(() => {
    const requestId = requestIdRef.current + 1;
    requestIdRef.current = requestId;
    let alive = true;
    dispatch({ type: 'loadStarted' });
    riderApi.favorites()
      .then((response) => {
        if (!alive || requestId !== requestIdRef.current) return;
        dispatch({ type: 'loadSucceeded', favorites: favoritesFromResponse(response) });
      })
      .catch((cause: unknown) => {
        if (!alive || requestId !== requestIdRef.current) return;
        dispatch({ type: 'loadFailed', message: apiFailureMessage(cause) });
      });
    return () => {
      alive = false;
    };
  }, [version]);

  const reload = useCallback(() => {
    setVersion((current) => current + 1);
  }, []);

  const save = useCallback(async (point: FavoritePoint, fallbackName?: string): Promise<void> => {
    if (savingRef.current) return;
    const body = favoriteRequestBody(point, { fallbackName });
    if (!body) {
      dispatch({ type: 'saveFailed', message: 'Select a valid place before saving.' });
      return;
    }
    savingRef.current = true;
    dispatch({ type: 'saveStarted' });
    try {
      const response = await riderApi.addFavorite(body);
      if (!mountedRef.current) return;
      const created = favoriteFromApi(response.favorite);
      if (created) {
        dispatch({ type: 'saveSucceeded', favorite: created });
      } else {
        // Never invent a local row when the server response is malformed; re-read
        // the authoritative list instead.
        dispatch({ type: 'saveFailed', message: 'The server did not return the saved place.' });
        reload();
      }
    } catch (cause) {
      if (!mountedRef.current) return;
      dispatch({ type: 'saveFailed', message: apiFailureMessage(cause) });
    } finally {
      savingRef.current = false;
    }
  }, [reload]);

  const remove = useCallback(async (id: string): Promise<void> => {
    if (removingRef.current.has(id)) return;
    const removal = removeFavoriteFromList(favoritesRef.current, id);
    if (!removal.removed) return;
    removingRef.current.add(id);
    favoritesRef.current = removal.next;
    dispatch({ type: 'removeOptimistic', id });
    try {
      await riderApi.deleteFavorite(id);
      if (!mountedRef.current) return;
      dispatch({ type: 'removeSucceeded' });
    } catch (cause) {
      if (!mountedRef.current) return;
      dispatch({
        type: 'removeFailed',
        favorite: removal.removed.favorite,
        index: removal.removed.index,
        message: apiFailureMessage(cause),
      });
    } finally {
      removingRef.current.delete(id);
    }
  }, []);

  return { ...state, reload, save, remove };
}
