import type { PlatformKind, RuntimeEnvironment } from './types.js';

/** React Native sets navigator.product to this value; web browsers do not. */
export const REACT_NATIVE_PRODUCT = 'ReactNative';

/**
 * Detect the runtime without importing `react-native`, `expo-secure-store` or
 * any other native module. Unknown runtimes (SSR, Node) get memory storage.
 */
export function detectPlatform(
  env: RuntimeEnvironment = globalThis as unknown as RuntimeEnvironment,
): PlatformKind {
  if (env.navigator?.product === REACT_NATIVE_PRODUCT) return 'native';
  if (env.localStorage !== undefined) return 'web';
  if (env.window !== undefined && env.document !== undefined) return 'web';
  return 'unknown';
}
