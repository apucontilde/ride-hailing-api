import { StorageUnavailableError, type SecureStoreLike, type StorageAdapter } from './types.js';

const SECURE_STORE_SPECIFIER = 'expo-secure-store';

export type SecureStoreLoader = () => Promise<SecureStoreLike>;

let loaderOverride: SecureStoreLoader | undefined;

/** Explicit injection (Metro-friendly) takes precedence over the lazy import. */
export function setSecureStoreLoader(loader?: SecureStoreLoader): void {
  loaderOverride = loader;
}

async function defaultLoader(): Promise<SecureStoreLike> {
  // The variable specifier is deliberate: a web bundler cannot statically
  // resolve it, so the native module never enters the web dependency graph.
  // It is only evaluated after detectPlatform() returned 'native'.
  const specifier = SECURE_STORE_SPECIFIER;
  const loaded = await import(/* @vite-ignore */ specifier) as Partial<SecureStoreLike> | undefined;
  if (
    !loaded
    || typeof loaded.getItemAsync !== 'function'
    || typeof loaded.setItemAsync !== 'function'
    || typeof loaded.deleteItemAsync !== 'function'
  ) {
    throw new StorageUnavailableError('Native secure storage is not available in this runtime.');
  }
  return loaded as SecureStoreLike;
}

export function createSecureStorage(loader?: SecureStoreLoader): StorageAdapter {
  const load = loader ?? loaderOverride ?? defaultLoader;
  let cached: Promise<SecureStoreLike> | undefined;
  const store = (): Promise<SecureStoreLike> => (cached ??= load());

  return {
    kind: 'secure',
    async getItem(key) {
      return (await store()).getItemAsync(key);
    },
    async setItem(key, value) {
      await (await store()).setItemAsync(key, value);
    },
    async removeItem(key) {
      await (await store()).deleteItemAsync(key);
    },
  };
}
