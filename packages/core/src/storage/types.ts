/** Platform/storage ports. No native module is imported from this package graph. */

export type PlatformKind = 'web' | 'native' | 'unknown';
export type StorageKind = PlatformKind | 'memory' | 'secure';

export interface WebStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface StorageAdapter {
  readonly kind: StorageKind;
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
}

/** The subset of expo-secure-store we use. Injection point for native apps/tests. */
export interface SecureStoreLike {
  getItemAsync(key: string): Promise<string | null>;
  setItemAsync(key: string, value: string): Promise<void>;
  deleteItemAsync(key: string): Promise<void>;
}

export interface RuntimeEnvironment {
  readonly navigator?: { readonly product?: string };
  readonly localStorage?: WebStorageLike;
  readonly window?: unknown;
  readonly document?: unknown;
}

export class StorageUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StorageUnavailableError';
  }
}
