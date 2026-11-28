import { detectPlatform } from './platform.js';
import { createMemoryStorage } from './memory.js';
import { createSecureStorage, setSecureStoreLoader } from './secure.js';
import { createWebStorage } from './web.js';
import type {
  PlatformKind,
  RuntimeEnvironment,
  SecureStoreLike,
  StorageAdapter,
  WebStorageLike,
} from './types.js';

export * from './types.js';
export { detectPlatform, REACT_NATIVE_PRODUCT } from './platform.js';
export { createMemoryStorage } from './memory.js';
export { createWebStorage } from './web.js';
export { createSecureStorage, setSecureStoreLoader } from './secure.js';
export type { SecureStoreLoader } from './secure.js';

export interface StorageOptions {
  readonly platform?: PlatformKind;
  readonly env?: RuntimeEnvironment;
  readonly secureStore?: SecureStoreLike;
  readonly webStorage?: WebStorageLike;
}

/** Web -> localStorage; native -> secure store; everything else -> memory. */
export function createStorage(options: StorageOptions = {}): StorageAdapter {
  const platform = options.platform ?? detectPlatform(options.env);
  if (platform === 'web') return createWebStorage(options.webStorage);
  if (platform === 'native') {
    const injected = options.secureStore;
    return createSecureStorage(injected ? () => Promise.resolve(injected) : undefined);
  }
  return createMemoryStorage();
}

let defaultStorage: StorageAdapter | undefined;

export function getDefaultStorage(): StorageAdapter {
  return (defaultStorage ??= createStorage());
}

/** Override (or reset with undefined) for tests and app boot wiring. */
export function setDefaultStorage(storage?: StorageAdapter): void {
  defaultStorage = storage;
}

/** Native apps that prefer an explicit import of expo-secure-store can wire it here. */
export function registerSecureStore(store: SecureStoreLike): void {
  setSecureStoreLoader(() => Promise.resolve(store));
}
