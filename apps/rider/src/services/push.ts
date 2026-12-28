/**
 * TypeScript/native resolution shim: Metro picks push.web.ts on web and this
 * native implementation elsewhere.
 */
export { pushAdapter } from './push.native';
