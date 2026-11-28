/**
 * TypeScript resolution shim only: Metro/Expo pick MapView.web.tsx or
 * MapView.native.tsx by platform, so neither platform imports the other's map
 * module at runtime.
 */
export { default } from './MapView.native';
export type { MapPoint, RiderMapProps } from './types';
