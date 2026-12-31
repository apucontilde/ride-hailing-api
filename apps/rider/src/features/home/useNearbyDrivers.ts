import { useCallback, useEffect, useRef, useState } from 'react';
import { apiFailureMessage, riderApi, type ApiPoint } from '../../services/api';
import {
  createNearbyDriversController,
  normalizeNearbyDriverCount,
  type NearbyDriversController,
  type NearbyDriversState,
} from './nearbyDrivers';

export type { NearbyDriversState } from './nearbyDrivers';

export interface NearbyDriversResult extends NearbyDriversState {
  readonly retry: () => void;
}

const IDLE: NearbyDriversState = {
  status: 'idle',
  count: undefined,
  error: undefined,
  refreshInSeconds: 0,
};

/**
 * Nearby-driver context for a known pickup. Timing/fetch runs continuously
 * while enabled (authenticated with a pickup); label changes never restart the
 * timer because the controller keys pickup by coordinates only.
 */
export function useNearbyDrivers(
  pickup: ApiPoint | null,
  enabled: boolean,
): NearbyDriversResult {
  const [state, setState] = useState<NearbyDriversState>(IDLE);
  const controllerRef = useRef<NearbyDriversController | null>(null);
  if (controllerRef.current === null) {
    controllerRef.current = createNearbyDriversController({
      now: () => Date.now(),
      setTimeout: (handler, delayMs) => globalThis.setTimeout(handler, delayMs),
      clearTimeout: (handle) =>
        globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>),
      fetch: (point) =>
        riderApi.nearbyDrivers(point).then((body) =>
          normalizeNearbyDriverCount(body.drivers),
        ),
      errorMessage: apiFailureMessage,
      onState: setState,
    });
  }
  const pickupLat = pickup?.lat;
  const pickupLng = pickup?.lng;
  const pickupKey = pickupLat !== undefined && pickupLng !== undefined
    ? `${pickupLat},${pickupLng}`
    : null;

  useEffect(() => {
    const controller = controllerRef.current;
    if (!controller) return;
    if (!enabled || pickupKey === null || pickupLat === undefined || pickupLng === undefined) {
      controller.setPickup(null);
      return;
    }
    controller.setPickup({ lat: pickupLat, lng: pickupLng });
  }, [enabled, pickupKey, pickupLat, pickupLng]);

  useEffect(() => () => {
    controllerRef.current?.stop();
  }, []);

  const retry = useCallback(() => {
    controllerRef.current?.retry();
  }, []);

  return { ...state, retry };
}
