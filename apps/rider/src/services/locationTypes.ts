import type { LatLng } from '@poc/mapkit';

export type PositionFix = LatLng & {
  readonly accuracy?: number;
  readonly heading?: number;
  readonly speed?: number;
  readonly timestamp?: number;
};

export interface LocationBackend {
  ensurePermission(): Promise<boolean>;
  currentPosition(): Promise<PositionFix | undefined>;
}
