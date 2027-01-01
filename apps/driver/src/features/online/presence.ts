import type { LocationFix } from '@poc/core';

export interface DriverPresenceRefreshInput {
  readonly authenticated: boolean;
  readonly online: boolean;
  readonly getFix: () => Promise<LocationFix | undefined>;
  readonly publishForced: (fix: LocationFix) => Promise<boolean>;
  readonly noteForegroundPublish?: () => Promise<void>;
}

/**
 * Force an immediate location publish when the driver returns to the online
 * surface (receipt done / foreground) so the server's dispatch liveness window
 * is re-armed from a real fix. The forced publish bypasses the throttle and
 * stationary skip; on Android it records the attempt against the shared
 * background throttle clock so the native task does not send a duplicate inside
 * the same window. Best-effort: never throws, and does nothing while
 * unauthenticated, offline, or without any fix.
 */
export async function refreshDriverPresence(input: DriverPresenceRefreshInput): Promise<boolean> {
  if (!input.authenticated || !input.online) return false;
  let fix: LocationFix | undefined;
  try {
    fix = await input.getFix();
  } catch {
    fix = undefined;
  }
  if (!fix) return false;
  try {
    const published = await input.publishForced(fix);
    if (published && input.noteForegroundPublish) {
      await input.noteForegroundPublish().catch(() => undefined);
    }
    return published;
  } catch {
    return false;
  }
}
