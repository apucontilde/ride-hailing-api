import type { PositionFix, LocationBackend } from './locationTypes';

const POSITION_TIMEOUT_MS = 10_000;

function hasGeolocation(): Geolocation | undefined {
  return typeof navigator !== 'undefined' && typeof navigator.geolocation?.getCurrentPosition === 'function'
    ? navigator.geolocation
    : undefined;
}

function toFix(position: GeolocationPosition): PositionFix {
  const accuracy = typeof position.coords.accuracy === 'number' && Number.isFinite(position.coords.accuracy)
    ? position.coords.accuracy
    : undefined;
  const timestamp = typeof position.timestamp === 'number' && Number.isFinite(position.timestamp)
    ? position.timestamp
    : undefined;
  return {
    lat: position.coords.latitude,
    lng: position.coords.longitude,
    ...(accuracy === undefined ? {} : { accuracy }),
    ...(position.coords.heading === null ? {} : { heading: position.coords.heading }),
    ...(position.coords.speed === null ? {} : { speed: position.coords.speed }),
    ...(timestamp === undefined ? {} : { timestamp }),
  };
}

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
      { enableHighAccuracy: true, timeout: POSITION_TIMEOUT_MS, maximumAge: 0 },
    );
  });
}

export const backend: LocationBackend = { ensurePermission, currentPosition };
