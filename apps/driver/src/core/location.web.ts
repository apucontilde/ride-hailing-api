import type { PositionFix } from './model';
import type { LocationBackend } from './locationTypes';

const POSITION_TIMEOUT_MS = 10_000;

function hasGeolocation(): Geolocation | undefined {
  return typeof navigator !== 'undefined' && typeof navigator.geolocation?.getCurrentPosition === 'function'
    ? navigator.geolocation
    : undefined;
}

function toFix(position: GeolocationPosition): PositionFix {
  return {
    lat: position.coords.latitude,
    lng: position.coords.longitude,
    ...(position.coords.heading === null ? {} : { heading: position.coords.heading }),
    ...(position.coords.speed === null ? {} : { speed: position.coords.speed }),
  };
}

/** Browser geolocation: Playwright/Chrome supplies the e2e position fixes. */
export async function ensurePermission(): Promise<boolean> {
  return hasGeolocation() !== undefined;
}

export async function currentPosition(): Promise<PositionFix | undefined> {
  const geolocation = hasGeolocation();
  if (!geolocation) return undefined;
  return new Promise<PositionFix | undefined>((resolve) => {
    geolocation.getCurrentPosition(
      (position) => resolve(toFix(position)),
      () => resolve(undefined),
      { enableHighAccuracy: true, timeout: POSITION_TIMEOUT_MS, maximumAge: POSITION_TIMEOUT_MS },
    );
  });
}

export async function watchPosition(onFix: (fix: PositionFix) => void): Promise<(() => void) | undefined> {
  const geolocation = hasGeolocation();
  if (!geolocation) return undefined;
  const watchId = geolocation.watchPosition(
    (position) => onFix(toFix(position)),
    () => undefined,
    { enableHighAccuracy: true, maximumAge: POSITION_TIMEOUT_MS },
  );
  return () => geolocation.clearWatch(watchId);
}

export const backend: LocationBackend = { ensurePermission, currentPosition, watchPosition };
