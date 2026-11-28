import type { PositionFix } from './model';

/** Platform-owned geolocation; screens only see this contract. */
export interface LocationBackend {
  ensurePermission(): Promise<boolean>;
  currentPosition(): Promise<PositionFix | undefined>;
  watchPosition(onFix: (fix: PositionFix) => void): Promise<(() => void) | undefined>;
}
