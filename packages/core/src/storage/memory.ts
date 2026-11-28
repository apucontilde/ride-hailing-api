import type { StorageAdapter } from './types.js';

/** Deterministic adapter for tests and non-browser runtimes. */
export function createMemoryStorage(
  seed: Readonly<Record<string, string>> = {},
): StorageAdapter {
  const entries = new Map<string, string>(Object.entries(seed));
  return {
    kind: 'memory',
    async getItem(key) {
      return entries.get(key) ?? null;
    },
    async setItem(key, value) {
      entries.set(key, value);
    },
    async removeItem(key) {
      entries.delete(key);
    },
  };
}
