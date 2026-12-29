import { useEffect, useRef, useState } from 'react';
import { riderApi } from '../../services/api';
import { resolveArrivalGeofenceCapability } from './arrivalGeofence';

/**
 * Reads the global arrival-geofence capability from GET /api/v1/version.
 * Starts and stays false until an explicit enabled response; errors and
 * malformed payloads fail closed.
 */
export function useArrivalGeofenceCapability(active = true): boolean {
  const [enabled, setEnabled] = useState(false);
  const requestRef = useRef(0);

  useEffect(() => {
    const requestId = requestRef.current + 1;
    requestRef.current = requestId;
    if (!active) {
      setEnabled(false);
      return;
    }
    let alive = true;
    setEnabled(false);
    riderApi.version()
      .then((response) => {
        if (!alive || requestId !== requestRef.current) return;
        setEnabled(resolveArrivalGeofenceCapability(response));
      })
      .catch(() => {
        if (!alive || requestId !== requestRef.current) return;
        setEnabled(false);
      });
    return () => {
      alive = false;
    };
  }, [active]);

  return enabled;
}
