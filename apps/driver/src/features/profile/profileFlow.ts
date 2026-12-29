import type { HandlerUpdateDriverRequest } from '@ride-hailing/api-client';
import { unwrapConditionalRead } from '../../core/conditional';
import { publicMessage } from '../../core/errors';
import { driverProfileUpdateFromName, isStaleDriverProfileConflict } from '../../core/profile';

export type ProfileLoadOutcome =
  | { readonly kind: 'ignored' }
  | { readonly kind: 'loaded'; readonly response: unknown; readonly notModified: boolean }
  | { readonly kind: 'error'; readonly message: string };

export interface ProfileLoadDeps {
  readonly getDriverMe: () => Promise<unknown>;
  readonly isCurrent: () => boolean;
}

/** Existing rendered profile/version wins on a 304; empty state uses cached data. */
export function shouldApplyDriverProfile(notModified: boolean, hasCurrentProfile: boolean): boolean {
  return !notModified || !hasCurrentProfile;
}

/** GET /driver/me with unmount/request-generation guards; never invents state. */
export async function loadDriverProfile(deps: ProfileLoadDeps): Promise<ProfileLoadOutcome> {
  if (!deps.isCurrent()) return { kind: 'ignored' };
  try {
    const raw = await deps.getDriverMe();
    if (!deps.isCurrent()) return { kind: 'ignored' };
    const result = unwrapConditionalRead(raw);
    return { kind: 'loaded', response: result.data, notModified: result.notModified };
  } catch (cause) {
    if (!deps.isCurrent()) return { kind: 'ignored' };
    return { kind: 'error', message: publicMessage(cause) };
  }
}

export type ProfileSaveOutcome =
  | { readonly kind: 'ignored' }
  | { readonly kind: 'saved'; readonly response: unknown }
  | { readonly kind: 'stale'; readonly message: string }
  | { readonly kind: 'error'; readonly message: string };

export interface ProfileSaveDeps {
  readonly updateDriverProfile: (
    body: HandlerUpdateDriverRequest,
    expectedVersion?: number,
  ) => Promise<unknown>;
  readonly isCurrent: () => boolean;
}

export interface ProfileSaveAttempt {
  readonly name: string;
  readonly photoUrl?: string;
  readonly expectedVersion?: number;
}

/**
 * PUT /driver/me with the last server version. A stale 409 surfaces the API
 * message verbatim and is never auto-retried; the screen offers an explicit
 * refresh + explicit retry instead.
 */
export async function saveDriverProfile(
  deps: ProfileSaveDeps,
  attempt: ProfileSaveAttempt,
): Promise<ProfileSaveOutcome> {
  if (!deps.isCurrent()) return { kind: 'ignored' };
  try {
    const response = await deps.updateDriverProfile(
      driverProfileUpdateFromName(attempt.name, attempt.photoUrl, attempt.expectedVersion),
      attempt.expectedVersion,
    );
    if (!deps.isCurrent()) return { kind: 'ignored' };
    return { kind: 'saved', response };
  } catch (cause) {
    if (!deps.isCurrent()) return { kind: 'ignored' };
    const message = publicMessage(cause);
    return isStaleDriverProfileConflict(cause)
      ? { kind: 'stale', message }
      : { kind: 'error', message };
  }
}
