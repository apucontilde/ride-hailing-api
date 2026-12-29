import { getDefaultStorage } from './storage/index.js';
import type { StorageAdapter } from './storage/types.js';

export const SESSION_STORAGE_KEY = 'poc.session.v1';

export interface SessionTokens {
  readonly accessToken: string;
  readonly refreshToken: string;
}

export type SessionErrorCode = 'MISSING' | 'MALFORMED';

export class SessionError extends Error {
  readonly code: SessionErrorCode;

  constructor(code: SessionErrorCode, message: string) {
    super(message);
    this.name = 'SessionError';
    this.code = code;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function decodeBase64Url(value: string): string | null {
  try {
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
    const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
    const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
    const bytes: number[] = [];
    let buffer = 0;
    let bits = 0;
    for (const char of padded) {
      if (char === '=') break;
      const digit = alphabet.indexOf(char);
      if (digit < 0) return null;
      buffer = (buffer << 6) | digit;
      bits += 6;
      if (bits >= 8) {
        bits -= 8;
        bytes.push((buffer >> bits) & 0xff);
      }
    }
    const percent = bytes.map((byte) => `%${byte.toString(16).padStart(2, '0')}`).join('');
    return decodeURIComponent(percent);
  } catch {
    return null;
  }
}

/**
 * Stable in-memory cache partition for an access token: the JWT `sub` claim
 * when available (so rotating tokens keeps the same user scope), otherwise
 * the token itself. Never persisted; only used to partition in-memory caches.
 */
export function sessionAccountKey(accessToken: string | null | undefined): string | null {
  if (typeof accessToken !== 'string') return null;
  const token = accessToken.trim();
  if (token.length === 0) return null;
  const parts = token.split('.');
  const payloadPart = parts[1];
  if (parts.length === 3 && payloadPart) {
    const payload = decodeBase64Url(payloadPart);
    if (payload !== null) {
      try {
        const claims: unknown = JSON.parse(payload);
        if (isRecord(claims)) {
          for (const field of ['sub', 'user_id', 'uid']) {
            const value = claims[field];
            if (typeof value === 'string' && value.trim().length > 0) {
              return `user:${value.trim()}`;
            }
          }
        }
      } catch {
        // Fall through to the opaque-token scope.
      }
    }
  }
  return `token:${token}`;
}

/** Never throws: a malformed or absent session is indistinguishable to callers. */
export function parseSession(raw: string | null | undefined): SessionTokens | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (
      isRecord(parsed)
      && typeof parsed.accessToken === 'string'
      && parsed.accessToken.length > 0
      && typeof parsed.refreshToken === 'string'
      && parsed.refreshToken.length > 0
    ) {
      return { accessToken: parsed.accessToken, refreshToken: parsed.refreshToken };
    }
  } catch {
    // A corrupt value is treated as signed out; the raw text is never surfaced.
  }
  return null;
}

export function serializeSession(session: SessionTokens): string {
  return JSON.stringify({
    accessToken: session.accessToken,
    refreshToken: session.refreshToken,
  });
}

export interface SessionStore {
  /** First read from storage, started at creation. Apps await this at boot. */
  readonly ready: Promise<SessionTokens | null>;
  hydrate(): Promise<SessionTokens | null>;
  read(): Promise<SessionTokens | null>;
  require(): Promise<SessionTokens>;
  save(session: SessionTokens): Promise<void>;
  /**
   * Save rotated tokens for the same account (401 refresh). Cache partitions
   * keyed by the account stay valid instead of looking like an account switch.
   */
  replaceTokens?(session: SessionTokens): Promise<void>;
  clear(): Promise<void>;
  current(): SessionTokens | null;
  accessToken(): string | undefined;
  refreshToken(): string | undefined;
  /** Stable in-memory account/session partition; null when signed out. */
  accountKey?(): string | null;
  /** Observe session transitions (sign-in, refresh, sign-out). */
  subscribe?(listener: () => void): () => void;
  /** Synchronous provider compatible with @ride-hailing/api-client config.token. */
  tokenProvider(): () => string | undefined;
}

export function createSessionStore(
  storage: StorageAdapter = getDefaultStorage(),
  key: string = SESSION_STORAGE_KEY,
): SessionStore {
  let cached: SessionTokens | null = null;
  let accountKey: string | null = null;
  const listeners = new Set<() => void>();

  const notify = (): void => {
    for (const listener of [...listeners]) {
      try {
        listener();
      } catch {
        // One observer failure must not break session persistence.
      }
    }
  };

  const hydrate = async (): Promise<SessionTokens | null> => {
    try {
      cached = parseSession(await storage.getItem(key));
    } catch {
      cached = null;
    }
    accountKey = cached ? sessionAccountKey(cached.accessToken) : null;
    notify();
    return cached;
  };

  const ready = hydrate();
  const persist = async (session: SessionTokens): Promise<void> => {
    await ready;
    await storage.setItem(key, serializeSession(session));
  };

  return {
    ready,
    hydrate,
    async read() {
      await ready;
      return cached;
    },
    async require() {
      const session = await ready;
      if (!session) throw new SessionError('MISSING', 'No active session.');
      return session;
    },
    async save(session) {
      // Hydration starts at creation; let it settle before writing so a late
      // storage read cannot overwrite a session saved during boot.
      await ready;
      cached = session;
      accountKey = sessionAccountKey(session.accessToken);
      await persist(session);
      notify();
    },
    async replaceTokens(session) {
      await ready;
      cached = session;
      if (accountKey === null) accountKey = sessionAccountKey(session.accessToken);
      await persist(session);
      notify();
    },
    async clear() {
      await ready;
      cached = null;
      accountKey = null;
      await storage.removeItem(key);
      notify();
    },
    current() {
      return cached;
    },
    accessToken() {
      return cached?.accessToken;
    },
    refreshToken() {
      return cached?.refreshToken;
    },
    accountKey() {
      return accountKey;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    tokenProvider() {
      return () => cached?.accessToken;
    },
  };
}
