import type { LatLng } from '@poc/mapkit';

export type PositionFix = LatLng & {
  readonly heading?: number;
  readonly speed?: number;
};

export interface LocationBackend {
  ensurePermission(): Promise<boolean>;
  currentPosition(): Promise<PositionFix | undefined>;
}
