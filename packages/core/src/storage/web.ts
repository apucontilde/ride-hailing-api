import { StorageUnavailableError, type StorageAdapter, type WebStorageLike } from './types.js';

export function createWebStorage(storage?: WebStorageLike): StorageAdapter {
  const target = storage ?? (globalThis as { localStorage?: WebStorageLike }).localStorage;
  if (!target) throw new StorageUnavailableError('Web storage is not available in this runtime.');
  return {
    kind: 'web',
    async getItem(key) {
      return target.getItem(key);
    },
    async setItem(key, value) {
      target.setItem(key, value);
    },
    async removeItem(key) {
      target.removeItem(key);
    },
  };
}
