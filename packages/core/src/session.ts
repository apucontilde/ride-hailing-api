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
  clear(): Promise<void>;
  current(): SessionTokens | null;
  accessToken(): string | undefined;
  refreshToken(): string | undefined;
  /** Synchronous provider compatible with @ride-hailing/api-client config.token. */
  tokenProvider(): () => string | undefined;
}

export function createSessionStore(
  storage: StorageAdapter = getDefaultStorage(),
  key: string = SESSION_STORAGE_KEY,
): SessionStore {
  let cached: SessionTokens | null = null;

  const hydrate = async (): Promise<SessionTokens | null> => {
    try {
      cached = parseSession(await storage.getItem(key));
    } catch {
      cached = null;
    }
    return cached;
  };

  const ready = hydrate();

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
      await storage.setItem(key, serializeSession(session));
    },
    async clear() {
      await ready;
      cached = null;
      await storage.removeItem(key);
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
    tokenProvider() {
      return () => cached?.accessToken;
    },
  };
}
