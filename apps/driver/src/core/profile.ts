import type { HandlerUpdateDriverRequest } from '@ride-hailing/api-client';
import { asRecord, optionalString } from './model';

export interface DriverProfile {
  readonly firstName?: string;
  readonly lastName?: string;
  readonly name?: string;
  readonly email?: string;
  readonly phone?: string;
  readonly status?: string;
  readonly photoUrl?: string;
}

export const NOT_PROVIDED = 'Not provided';

function joinName(firstName: string | undefined, lastName: string | undefined): string | undefined {
  const parts = [firstName, lastName].filter((part): part is string => part !== undefined && part.length > 0);
  return parts.length > 0 ? parts.join(' ') : undefined;
}

/**
 * Read the profile fields returned by GET/PUT /driver/me. The driver payload
 * has first/last names, status, and photo, while email/phone may be absent on
 * the driver record; never invent values for missing fields.
 */
export function profileFrom(value: unknown): DriverProfile {
  const root = asRecord(value);
  const driver = asRecord(root?.driver) ?? root;
  const user = asRecord(root?.user) ?? asRecord(driver?.user);
  const firstName = optionalString(driver?.first_name);
  const lastName = optionalString(driver?.last_name);
  const explicitName = optionalString(driver?.name);
  const email = optionalString(driver?.email) ?? optionalString(user?.email);
  const phone = optionalString(driver?.phone) ?? optionalString(user?.phone);
  const status = optionalString(driver?.status);
  const photoUrl = optionalString(driver?.photo_url);
  return {
    firstName,
    lastName,
    name: explicitName ?? joinName(firstName, lastName),
    email,
    phone,
    status,
    photoUrl,
  };
}

/** PUT /driver/me only accepts the allowed name/photo fields. */
export function driverProfileUpdateFromName(
  name: string,
  photoUrl?: string,
): HandlerUpdateDriverRequest {
  const parts = name.trim().split(/\s+/).filter((part) => part.length > 0);
  const firstName = parts[0] ?? '';
  const lastName = parts.slice(1).join(' ');
  return {
    first_name: firstName,
    last_name: lastName,
    ...(photoUrl === undefined ? {} : { photo_url: photoUrl }),
  };
}
