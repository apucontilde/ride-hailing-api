import type {
  HandlerRiderProfileResponse,
  HandlerRiderResponse,
  HandlerUpdateRiderRequest,
} from '@ride-hailing/api-client';
import {
  expectationFromVersion,
  isConflictFailure,
  nextEntityVersion,
  parseEntityVersion,
  type ConflictFailureLike,
} from '../consistency/version';

export const PROFILE_NOT_PROVIDED = 'Not provided';

export interface RiderProfileView {
  readonly firstName: string;
  readonly lastName: string;
  readonly name: string;
  readonly email: string;
  readonly phone: string;
  readonly role: string;
  readonly photoUrl: string;
  /** Present only when the profile API actually reports a boolean flag. */
  readonly emailVerified?: boolean;
  readonly phoneVerified?: boolean;
}

export interface ProfileUpdateDraft {
  readonly name: string;
  readonly phone: string;
}

function clean(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

export function joinProfileName(firstName: string | undefined, lastName: string | undefined): string {
  return [clean(firstName), clean(lastName)].filter((part) => part.length > 0).join(' ');
}

export function splitProfileName(name: string): { firstName: string; lastName: string } {
  const parts = name.trim().split(/\s+/).filter((part) => part.length > 0);
  return {
    firstName: parts[0] ?? '',
    lastName: parts.slice(1).join(' '),
  };
}

export function profileDisplay(value: string | undefined): string {
  const trimmed = clean(value);
  return trimmed.length > 0 ? trimmed : PROFILE_NOT_PROVIDED;
}

/** Maps GET /rider/me into the fields the profile screen may display or edit. */
function optionalBoolean(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined;
}

export function profileFromResponse(
  response: HandlerRiderProfileResponse | undefined,
): RiderProfileView {
  const firstName = clean(response?.rider?.first_name);
  const lastName = clean(response?.rider?.last_name);
  const rawUser = response?.user as
    | { email_verified?: unknown; phone_verified?: unknown }
    | undefined;
  const emailVerified = optionalBoolean(rawUser?.email_verified);
  const phoneVerified = optionalBoolean(rawUser?.phone_verified);
  return {
    firstName,
    lastName,
    name: joinProfileName(firstName, lastName),
    email: clean(response?.user?.email),
    phone: clean(response?.user?.phone),
    role: clean(response?.user?.role),
    photoUrl: clean(response?.rider?.photo_url),
    ...(emailVerified !== undefined ? { emailVerified } : {}),
    ...(phoneVerified !== undefined ? { phoneVerified } : {}),
  };
}

export type ProfileLoadApplication =
  | { readonly preserve: true; readonly response?: undefined }
  | { readonly preserve: false; readonly response: HandlerRiderProfileResponse };

/**
 * A 304 keeps the already-loaded profile/draft/version; a cache-hit 304 on a
 * fresh screen (or any 200) still materializes the validated cached/body data.
 */
export function resolveProfileLoad(
  hadLoadedProfile: boolean,
  result: { readonly notModified: boolean; readonly data: HandlerRiderProfileResponse },
): ProfileLoadApplication {
  if (result.notModified && hadLoadedProfile) return { preserve: true };
  return { preserve: false, response: result.data };
}

export function profileVersionFromResponse(
  response: HandlerRiderProfileResponse | HandlerRiderResponse | undefined,
): number | undefined {
  return parseEntityVersion(response?.rider?.version);
}

export function profileExpectedVersion(version: number | undefined): number | undefined {
  return expectationFromVersion(version);
}

export function profileNextVersion(
  previous: number | undefined,
  response: HandlerRiderProfileResponse | HandlerRiderResponse | undefined,
): number | undefined {
  return nextEntityVersion(previous, response?.rider?.version);
}

/**
 * A 409 is contextual on the API: only the profile stale-version wording is a
 * profile refresh conflict; other 409s (e.g. idempotency reuse) are unrelated.
 */
export function isProfileStaleConflict(failure: ConflictFailureLike | unknown): boolean {
  return isConflictFailure(failure)
    && /^(?:rider|user) profile was modified; refresh and retry$/i.test(failure.message.trim());
}

/** PUT /rider/me accepts only these account fields; email/role stay API-owned. */
export function profileUpdateRequest(
  draft: ProfileUpdateDraft,
  expectedVersion?: number | undefined,
): HandlerUpdateRiderRequest {
  const { firstName, lastName } = splitProfileName(draft.name);
  const phone = draft.phone.trim();
  const body: HandlerUpdateRiderRequest = { first_name: firstName, last_name: lastName };
  if (phone.length > 0) body.phone = phone;
  const expected = expectationFromVersion(expectedVersion);
  if (expected !== undefined) body.expected_version = expected;
  return body;
}

export function mergeProfileUpdate(
  current: RiderProfileView,
  response: HandlerRiderResponse | undefined,
  request: HandlerUpdateRiderRequest,
): RiderProfileView {
  const firstName = clean(response?.rider?.first_name) || clean(request.first_name);
  const lastName = clean(response?.rider?.last_name) || clean(request.last_name);
  const phone = clean(request.phone) || current.phone;
  return {
    ...current,
    firstName,
    lastName,
    name: joinProfileName(firstName, lastName),
    phone,
  };
}

export interface ProfileSaveApplication {
  readonly profile: RiderProfileView;
  /** Present only when the saved draft is still the latest edit. */
  readonly draft?: ProfileUpdateDraft;
}

/**
 * Applies a confirmed profile save. A newer draft edit that landed while the
 * request was in flight stays untouched, while confirmed non-editable fields
 * still converge to the response.
 */
export function profileSaveApplication(
  current: RiderProfileView,
  response: HandlerRiderResponse | undefined,
  request: HandlerUpdateRiderRequest,
  draftUnchanged: boolean,
): ProfileSaveApplication {
  const merged = mergeProfileUpdate(current, response, request);
  if (draftUnchanged) {
    return { profile: merged, draft: { name: merged.name, phone: merged.phone } };
  }
  return {
    profile: {
      ...current,
      firstName: merged.firstName,
      lastName: merged.lastName,
      email: merged.email,
      role: merged.role,
      photoUrl: merged.photoUrl,
      ...(merged.emailVerified !== undefined ? { emailVerified: merged.emailVerified } : {}),
      ...(merged.phoneVerified !== undefined ? { phoneVerified: merged.phoneVerified } : {}),
    },
  };
}
