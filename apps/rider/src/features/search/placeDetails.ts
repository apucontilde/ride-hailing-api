import { toApiFailure } from '@poc/core';
import type { GeocodePlace } from '../ride/places';

export type PlaceDetailErrorKind = 'not-found' | 'error';

export interface PlaceDetailState {
  readonly placeId: string | undefined;
  readonly loading: boolean;
  readonly place: GeocodePlace | undefined;
  readonly empty: boolean;
  readonly error: string | undefined;
  readonly errorKind: PlaceDetailErrorKind | undefined;
}

export function initialPlaceDetailState(placeId?: string): PlaceDetailState {
  return {
    placeId,
    loading: placeId !== undefined,
    place: undefined,
    empty: false,
    error: undefined,
    errorKind: undefined,
  };
}

export type PlaceDetailAction =
  | { readonly type: 'open'; readonly placeId: string }
  | { readonly type: 'close' }
  | {
      readonly type: 'loaded';
      readonly placeId: string;
      readonly place: GeocodePlace | undefined;
    }
  | {
      readonly type: 'failed';
      readonly placeId: string;
      readonly message: string;
      readonly errorKind: PlaceDetailErrorKind;
    };

export interface PlaceDetailFailure {
  readonly message: string;
  readonly errorKind: PlaceDetailErrorKind;
}

/** A 404 is an explicit not-found state; every other failure is retryable. */
export function classifyPlaceDetailError(error: unknown): PlaceDetailFailure {
  const failure = toApiFailure(error);
  return {
    message: failure.message,
    errorKind: failure.status === 404 || failure.code === 'NOT_FOUND' ? 'not-found' : 'error',
  };
}

export function placeDetailsReducer(
  state: PlaceDetailState,
  action: PlaceDetailAction,
): PlaceDetailState {
  switch (action.type) {
    case 'open':
      return initialPlaceDetailState(action.placeId);
    case 'close':
      return initialPlaceDetailState();
    case 'loaded':
      if (state.placeId !== action.placeId) return state;
      return {
        placeId: action.placeId,
        loading: false,
        place: action.place,
        empty: action.place === undefined,
        error: undefined,
        errorKind: undefined,
      };
    case 'failed':
      if (state.placeId !== action.placeId) return state;
      return {
        placeId: action.placeId,
        loading: false,
        place: undefined,
        empty: false,
        error: action.message,
        errorKind: action.errorKind,
      };
  }
}

/** Re-open the current place (clearing the error) so callers bump the fetch version. */
export function retryPlaceDetails(state: PlaceDetailState): PlaceDetailState {
  if (state.placeId === undefined) return state;
  return placeDetailsReducer(state, { type: 'open', placeId: state.placeId });
}
