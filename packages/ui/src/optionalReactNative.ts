import * as ReactNative from 'react-native';

/**
 * Reads an optional React Native export without making mocks/tests without it
 * fail at import time. Real native and react-native-web runtimes expose these
 * exports; unit mocks often only provide the view primitives they render.
 */
export function optionalReactNativeExport<T>(name: string): T | undefined {
  if (!(name in ReactNative)) return undefined;
  try {
    return (ReactNative as unknown as Record<string, unknown>)[name] as T;
  } catch {
    return undefined;
  }
}
