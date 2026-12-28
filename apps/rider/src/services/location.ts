/**
 * TypeScript/native resolution shim: Metro picks location.web.ts on web and
 * this native implementation elsewhere.
 */
export { ensurePermission, currentPosition, backend } from './location.native';
export type { PositionFix } from './locationTypes';
