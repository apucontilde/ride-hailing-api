import type {
  HandlerRiderProfileResponse,
  HandlerRiderResponse,
  HandlerUpdateRiderRequest,
} from '@ride-hailing/api-client';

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

/** PUT /rider/me accepts only these account fields; email/role stay API-owned. */
export function profileUpdateRequest(draft: ProfileUpdateDraft): HandlerUpdateRiderRequest {
  const { firstName, lastName } = splitProfileName(draft.name);
  const phone = draft.phone.trim();
  const body: HandlerUpdateRiderRequest = { first_name: firstName, last_name: lastName };
  if (phone.length > 0) body.phone = phone;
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
