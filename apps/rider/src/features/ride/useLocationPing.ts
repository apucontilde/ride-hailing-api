import { useEffect, useRef } from 'react';
import type { ApiPoint } from '../../services/api';

const PING_INTERVAL_MS = 10_000;

type Ping = (point: ApiPoint) => Promise<unknown>;

/**
 * Foreground rider location publishing. Matching/on-trip only; permission or a
 * missing fix is best-effort and never blocks the ride flow.
 */
export function useLocationPing(active: boolean, ping: Ping): void {
  const pingRef = useRef(ping);
  useEffect(() => {
    pingRef.current = ping;
  }, [ping]);

  useEffect(() => {
    if (!active) return;
    const geolocation = globalThis.navigator?.geolocation;
    if (!geolocation) return;

    let cancelled = false;
    const publish = (): void => {
      geolocation.getCurrentPosition(
        (position) => {
          if (cancelled) return;
          void pingRef
            .current({ lat: position.coords.latitude, lng: position.coords.longitude })
            .catch(() => {
              // A rejected ping is audit-only; the UI must not invent a location.
            });
        },
        () => {
          // No permission / no fix: stay quiet, retry on the next interval.
        },
        { enableHighAccuracy: false, maximumAge: PING_INTERVAL_MS, timeout: PING_INTERVAL_MS },
      );
    };

    publish();
    const handle = globalThis.setInterval(publish, PING_INTERVAL_MS);
    return () => {
      cancelled = true;
      globalThis.clearInterval(handle);
    };
  }, [active]);
}
