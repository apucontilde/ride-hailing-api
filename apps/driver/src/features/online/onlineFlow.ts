import { publicMessage } from '../../core/errors';
import {
  driverAvailabilityFrom,
  isStaleDriverStatusConflict,
} from '../../core/profile';

export type DriverAvailabilityStatus = 'online' | 'offline';

export interface OnlineToggleState {
  readonly online: boolean;
  readonly version?: number;
}

export interface OnlineToggleDeps {
  readonly setOnline: (status: DriverAvailabilityStatus, expectedVersion?: number) => Promise<unknown>;
  readonly getDriverMe: () => Promise<unknown>;
  readonly isCurrent?: () => boolean;
}

export type OnlineToggleOutcome =
  | { readonly kind: 'ignored' }
  | { readonly kind: 'confirmed'; readonly online: boolean; readonly version?: number }
  | { readonly kind: 'stale'; readonly online: boolean; readonly version?: number; readonly message: string }
  | { readonly kind: 'error'; readonly online: boolean; readonly version?: number; readonly message: string };

/**
 * PUT /driver/me/status with the last server version. The target status is
 * never applied optimistically: success converges to the returned driver
 * status, and a stale 409 re-reads GET /driver/me to converge online/version
 * before showing the API error and requiring an explicit user retry.
 */
export async function toggleDriverOnline(
  deps: OnlineToggleDeps,
  state: OnlineToggleState,
): Promise<OnlineToggleOutcome> {
  const isCurrent = deps.isCurrent ?? (() => true);
  if (!isCurrent()) return { kind: 'ignored' };
  const target: DriverAvailabilityStatus = state.online ? 'offline' : 'online';
  try {
    const response = await deps.setOnline(target, state.version);
    if (!isCurrent()) return { kind: 'ignored' };
    const availability = driverAvailabilityFrom(response);
    return {
      kind: 'confirmed',
      online: availability.online ?? target === 'online',
      version: availability.version ?? state.version,
    };
  } catch (cause) {
    if (!isCurrent()) return { kind: 'ignored' };
    const message = publicMessage(cause);
    if (!isStaleDriverStatusConflict(cause)) {
      return {
        kind: 'error',
        online: state.online,
        version: state.version,
        message,
      };
    }
    try {
      const refreshed = await deps.getDriverMe();
      if (!isCurrent()) return { kind: 'ignored' };
      const availability = driverAvailabilityFrom(refreshed);
      return {
        kind: 'stale',
        online: availability.online ?? state.online,
        version: availability.version ?? state.version,
        message,
      };
    } catch {
      if (!isCurrent()) return { kind: 'ignored' };
      return {
        kind: 'stale',
        online: state.online,
        version: state.version,
        message,
      };
    }
  }
}

/** Background location is armed only for an authenticated, server-confirmed online driver. */
export function shouldRunBackgroundTracking(authenticated: boolean, online: boolean): boolean {
  return authenticated && online;
}
