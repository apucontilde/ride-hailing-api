/**
 * TypeScript resolution shim only: Metro/Expo pick MapView.web.tsx or
 * MapView.native.tsx by platform, so neither platform evaluates the other's
 * map module or its globals.
 */
export { default } from './MapView.native';
export type { MapViewProps } from './mapTypes';
