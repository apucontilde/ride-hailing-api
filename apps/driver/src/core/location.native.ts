import { LocationManager } from '@maplibre/maplibre-react-native';
import type { PositionFix } from './model';
import type { LocationBackend } from './locationTypes';

interface NativePosition {
  coords: { latitude: number; longitude: number; heading: number | null; speed: number | null };
}

function toFix(position: NativePosition): PositionFix {
  return {
    lat: position.coords.latitude,
    lng: position.coords.longitude,
    ...(position.coords.heading === null ? {} : { heading: position.coords.heading }),
    ...(position.coords.speed === null ? {} : { speed: position.coords.speed }),
  };
}

/** MapLibre RN's location module owns the native permission + update hot path. */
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

export async function watchPosition(onFix: (fix: PositionFix) => void): Promise<(() => void) | undefined> {
  const listener = (position: NativePosition): void => onFix(toFix(position));
  try {
    LocationManager.addListener(listener);
    LocationManager.start();
    return () => {
      LocationManager.stop();
      LocationManager.removeListener(listener);
    };
  } catch {
    LocationManager.removeListener(listener);
    return undefined;
  }
}

export const backend: LocationBackend = { ensurePermission, currentPosition, watchPosition };
