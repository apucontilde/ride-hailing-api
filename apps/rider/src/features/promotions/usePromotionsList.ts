import { useCallback, useEffect, useRef, useState } from 'react';
import type { HandlerPromotionView } from '@ride-hailing/api-client';
import { apiFailureMessage, riderApi } from '../../services/api';
import { appendPromotions, parsePromotionsPage } from './promotions';

export const PROMOTIONS_PAGE_LIMIT = 20;

export interface PromotionsListState {
  readonly promotions: readonly HandlerPromotionView[];
  readonly nextCursor: string | undefined;
  readonly hasMore: boolean;
  readonly loading: boolean;
  readonly loadingMore: boolean;
  readonly error: string | undefined;
  readonly loadMoreError: string | undefined;
  readonly loadMore: () => void;
  readonly retry: () => void;
  readonly retryLoadMore: () => void;
}

interface RequestState {
  generation: number;
  loadMoreInFlight: boolean;
}

/**
 * Cursor-paginated GET /promotions with explicit Load more, load-more error
 * preservation and stale-response guards. Opened only when the promotions
 * capability is enabled; cursors are opaque server strings never constructed
 * locally.
 */
export function usePromotionsList(enabled: boolean, filters: {
  readonly regionId?: string;
  readonly vehicleType?: string;
} = {}): PromotionsListState {
  const [promotions, setPromotions] = useState<readonly HandlerPromotionView[]>([]);
  const [nextCursor, setNextCursor] = useState<string | undefined>(undefined);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const [loadMoreError, setLoadMoreError] = useState<string | undefined>(undefined);
  const [version, setVersion] = useState(0);
  const requestsRef = useRef<RequestState>({ generation: 0, loadMoreInFlight: false });
  const regionId = filters.regionId?.trim() ?? '';
  const vehicleType = filters.vehicleType?.trim() ?? '';

  useEffect(() => {
    const requests = requestsRef.current;
    requests.generation += 1;
    requests.loadMoreInFlight = false;
    const generation = requests.generation;
    if (!enabled) {
      setPromotions([]);
      setNextCursor(undefined);
      setHasMore(false);
      setLoading(false);
      setLoadingMore(false);
      setError(undefined);
      setLoadMoreError(undefined);
      return;
    }
    let alive = true;
    const isCurrent = (): boolean => alive && requests.generation === generation;
    setLoading(true);
    setLoadingMore(false);
    setError(undefined);
    setLoadMoreError(undefined);
    riderApi.promotions({
      limit: PROMOTIONS_PAGE_LIMIT,
      ...(regionId.length > 0 ? { regionId } : {}),
      ...(vehicleType.length > 0 ? { vehicleType } : {}),
    })
      .then((response) => {
        if (!isCurrent()) return;
        const page = parsePromotionsPage(response);
        setPromotions(page.promotions);
        setNextCursor(page.nextCursor);
        setHasMore(page.hasMore);
      })
      .catch((cause: unknown) => {
        if (!isCurrent()) return;
        setPromotions([]);
        setNextCursor(undefined);
        setHasMore(false);
        setError(apiFailureMessage(cause));
      })
      .finally(() => {
        if (isCurrent()) setLoading(false);
      });
    return () => {
      alive = false;
      requests.generation += 1;
      requests.loadMoreInFlight = false;
    };
  }, [enabled, regionId, vehicleType, version]);

  const loadMore = useCallback((): void => {
    if (!enabled || loading || loadingMore || !hasMore || nextCursor === undefined) return;
    const requests = requestsRef.current;
    if (requests.loadMoreInFlight) return;
    requests.loadMoreInFlight = true;
    const generation = requests.generation;
    const cursor = nextCursor;
    setLoadingMore(true);
    setLoadMoreError(undefined);
    riderApi.promotions({
      limit: PROMOTIONS_PAGE_LIMIT,
      cursor,
      ...(regionId.length > 0 ? { regionId } : {}),
      ...(vehicleType.length > 0 ? { vehicleType } : {}),
    })
      .then((response) => {
        if (requests.generation !== generation) return;
        const page = parsePromotionsPage(response);
        setPromotions((current) => appendPromotions(current, page.promotions));
        setNextCursor(page.nextCursor);
        setHasMore(page.hasMore);
      })
      .catch((cause: unknown) => {
        if (requests.generation !== generation) return;
        setLoadMoreError(apiFailureMessage(cause));
      })
      .finally(() => {
        if (requests.generation !== generation) return;
        requests.loadMoreInFlight = false;
        setLoadingMore(false);
      });
  }, [enabled, hasMore, loading, loadingMore, nextCursor, regionId, vehicleType]);

  const retry = useCallback((): void => {
    setVersion((value) => value + 1);
  }, []);
  const retryLoadMore = useCallback((): void => {
    loadMore();
  }, [loadMore]);

  return {
    promotions,
    nextCursor,
    hasMore,
    loading,
    loadingMore,
    error,
    loadMoreError,
    loadMore,
    retry,
    retryLoadMore,
  };
}
