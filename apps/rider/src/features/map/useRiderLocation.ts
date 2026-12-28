import { useCallback, useEffect, useRef, useState } from 'react';
import {
  isValidLocation,
  type LocatorLocationStatus,
  type LocatorPoint,
} from '@poc/mapkit';
import { currentPosition, ensurePermission } from '../../services/location';

export interface RiderLocationController {
  readonly location: LocatorPoint | undefined;
  readonly status: LocatorLocationStatus;
  readonly pending: boolean;
  readonly resolve: (explicit?: boolean) => Promise<LocatorPoint | undefined>;
}

/**
 * Resolves a real current-location fix without requiring App.tsx wiring.
 * An explicit caller-supplied fix wins; otherwise the existing permission and
 * geolocation flow in services/location.ts is used. Missing/denied fixes stay
 * undefined so the map never centers on a fabricated coordinate such as (0, 0).
 */
export function useRiderLocation(currentLocation?: LocatorPoint | null): RiderLocationController {
  const provided = isValidLocation(currentLocation) ? currentLocation : undefined;
  const [location, setLocation] = useState<LocatorPoint | undefined>(undefined);
  const [status, setStatus] = useState<LocatorLocationStatus>(provided ? 'ready' : 'loading');
  const [pending, setPending] = useState(false);
  const inflightRef = useRef<Promise<LocatorPoint | undefined> | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const resolve = useCallback((explicit = false): Promise<LocatorPoint | undefined> => {
    if (provided) return Promise.resolve({ lat: provided.lat, lng: provided.lng });
    if (explicit) setPending(true);
    if (inflightRef.current) return inflightRef.current;
    if (mountedRef.current) setStatus('loading');

    const request = (async (): Promise<LocatorPoint | undefined> => {
      let granted = false;
      try {
        granted = await ensurePermission();
      } catch {
        granted = false;
      }
      if (!granted) {
        if (mountedRef.current) setStatus('denied');
        return undefined;
      }
      let fix: LocatorPoint | undefined;
      try {
        fix = await currentPosition();
      } catch {
        fix = undefined;
      }
      if (!isValidLocation(fix)) {
        if (mountedRef.current) setStatus('error');
        return undefined;
      }
      const next: LocatorPoint = { lat: fix.lat, lng: fix.lng };
      if (mountedRef.current) {
        setLocation(next);
        setStatus('ready');
      }
      return next;
    })();

    inflightRef.current = request;
    void request.finally(() => {
      if (inflightRef.current === request) inflightRef.current = null;
      if (mountedRef.current) setPending(false);
    });
    return request;
  }, [provided]);

  useEffect(() => {
    if (provided) return;
    void resolve(false);
  }, [provided, resolve]);

  return {
    location: provided ?? location,
    status: provided ? 'ready' : status,
    pending,
    resolve,
  };
}
