import { useCallback, useEffect, useState } from 'react';
import { apiFailureMessage, riderApi, type ApiPoint } from '../../services/api';
import { normalizeNearbyDriverCount } from './nearbyDrivers';

export interface NearbyDriversState {
  readonly status: 'idle' | 'loading' | 'ready' | 'error';
  readonly count: number | undefined;
  readonly error: string | undefined;
}

export interface NearbyDriversResult extends NearbyDriversState {
  readonly retry: () => void;
}

const IDLE: NearbyDriversState = { status: 'idle', count: undefined, error: undefined };

/** Nearby-driver context for a known pickup; errors stay errors, never zero. */
export function useNearbyDrivers(
  pickup: ApiPoint | null,
  enabled: boolean,
): NearbyDriversResult {
  const [state, setState] = useState<NearbyDriversState>(IDLE);
  const [version, setVersion] = useState(0);
  const retry = useCallback(() => setVersion((current) => current + 1), []);

  useEffect(() => {
    if (!enabled || pickup === null) {
      setState(IDLE);
      return;
    }
    let alive = true;
    setState({ status: 'loading', count: undefined, error: undefined });
    riderApi.nearbyDrivers(pickup)
      .then((body) => {
        if (!alive) return;
        const count = normalizeNearbyDriverCount(body.drivers);
        if (count === undefined) {
          setState({ status: 'error', count: undefined, error: 'Nearby drivers unavailable' });
          return;
        }
        setState({ status: 'ready', count, error: undefined });
      })
      .catch((cause: unknown) => {
        if (!alive) return;
        setState({ status: 'error', count: undefined, error: apiFailureMessage(cause) });
      });
    return () => {
      alive = false;
    };
  }, [enabled, pickup, version]);

  return { ...state, retry };
}
