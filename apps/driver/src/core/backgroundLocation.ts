/**
 * TypeScript/native resolution shim: Metro picks backgroundLocation.web.ts on
 * web and this native implementation elsewhere; neither bundle evaluates the
 * other's platform globals.
 */
export {
  arm,
  disarm,
  getLastFix,
  getPermissions,
  openSettings,
  backend,
} from './backgroundLocation.native';
