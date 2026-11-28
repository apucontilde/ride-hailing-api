/**
 * TypeScript/native resolution shim: Metro picks location.web.ts on web and
 * this native implementation elsewhere; neither bundle evaluates the other's
 * platform globals.
 */
export { ensurePermission, currentPosition, watchPosition, backend } from './location.native';
