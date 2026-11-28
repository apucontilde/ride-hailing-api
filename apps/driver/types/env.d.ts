/** Expo injects EXPO_PUBLIC_* at build time; keep the type local to this app. */
declare const process: {
  env: Readonly<Record<string, string | undefined>>;
};
