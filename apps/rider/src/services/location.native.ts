import { LocationManager } from '@maplibre/maplibre-react-native';
import type { PositionFix } from './locationTypes';
import type { LocationBackend } from './locationTypes';

interface NativePosition {
  coords: {
    latitude: number;
    longitude: number;
    accuracy?: number | null;
    heading: number | null;
    speed: number | null;
  };
  timestamp?: number;
}

function toFix(position: NativePosition): PositionFix {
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
  try {
    return await LocationManager.requestPermissions();
  } catch {
    return false;
  }
}

export async function currentPosition(): Promise<PositionFix | undefined> {
  try {
    const position = await LocationManager.getCurrentPosition();
    return position ? toFix(position) : undefined;
  } catch {
    return undefined;
  }
}

export const backend: LocationBackend = { ensurePermission, currentPosition };
