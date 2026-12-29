import type { ConditionalCacheEntry, ConditionalCacheStore } from '@ride-hailing/api-client';
import { sessionAccountKey, type SessionStore } from './session.js';

/**
 * Deterministic key shape for conditional GET entries: authenticated
 * user/session partition + operation id + concrete URL/query.
 */
export function buildConditionalCacheKey(scope: string, operationId: string, url: string): string {
  return JSON.stringify([scope, operationId, url]);
}

export interface SessionConditionalCacheOptions {
  /** Session store whose account partition scopes and clears this cache. */
  readonly session?: SessionStore;
  /** Optional explicit partition provider; return null when unauthenticated. */
  readonly scope?: () => string | null;
}

export interface SessionConditionalCache extends ConditionalCacheStore {
  /** Number of entries currently retained after syncing the account scope. */
  readonly size: number;
  /** Current authenticated partition, or null when signed out. */
  readonly scope: () => string | null;
  /** Build the URL/query-scoped key for an operation, or null when signed out. */
  keyFor(operationId: string, url: string): string | null;
  clear(): void;
  /** Detach the session subscription and clear entries. */
  dispose(): void;
}

/**
 * Small in-memory ETag/validated-body cache shared by rider and driver.
 * Entries are scoped per authenticated account and cleared automatically on
 * sign-out/account switch (never persisted to disk by default).
 */
export function createSessionConditionalCache(
  options: SessionConditionalCacheOptions = {},
): SessionConditionalCache {
  const entries = new Map<string, ConditionalCacheEntry>();
  let lastScope: string | null | undefined;

  const scope = (): string | null => {
    if (options.scope) {
      const value = options.scope();
      return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
    }
    const session = options.session;
    if (!session) return null;
    const key = session.accountKey?.() ?? sessionAccountKey(session.accessToken());
    return key && key.trim().length > 0 ? key : null;
  };

  const sync = (): string | null => {
    const current = scope();
    if (current !== lastScope) {
      entries.clear();
      lastScope = current;
    }
    return current;
  };

  let unsubscribe: (() => void) | null = null;
  if (options.session?.subscribe) {
    unsubscribe = options.session.subscribe(() => {
      sync();
    });
  }

  return {
    get size() {
      sync();
      return entries.size;
    },
    scope,
    keyFor(operationId, url) {
      const current = sync();
      if (current === null) return null;
      return buildConditionalCacheKey(current, operationId, url);
    },
    get(key) {
      if (sync() === null) return undefined;
      return entries.get(key);
    },
    set(key, entry) {
      if (sync() === null) return;
      entries.set(key, entry);
    },
    delete(key) {
      if (sync() === null) return;
      entries.delete(key);
    },
    clear() {
      entries.clear();
    },
    dispose() {
      unsubscribe?.();
      unsubscribe = null;
      entries.clear();
    },
  };
}
