import type { HandlerUpdateDriverRequest } from '@ride-hailing/api-client';
import { toApiFailure } from '@poc/core';
import { asRecord, optionalString, parseVersion } from './model';

export { parseVersion } from './model';

export interface DriverProfile {
  readonly firstName?: string;
  readonly lastName?: string;
  readonly name?: string;
  readonly email?: string;
  readonly phone?: string;
  readonly status?: string;
  readonly photoUrl?: string;
  /** Additive optimistic-concurrency version from GET/PUT /driver/me. */
  readonly version?: number;
}

export interface DriverAvailability {
  readonly status?: string;
  readonly online?: boolean;
  readonly version?: number;
}

export const NOT_PROVIDED = 'Not provided';

const DRIVER_PROFILE_CONFLICT_MESSAGE = 'driver profile was modified; refresh and retry';

function joinName(firstName: string | undefined, lastName: string | undefined): string | undefined {
  const parts = [firstName, lastName].filter((part): part is string => part !== undefined && part.length > 0);
  return parts.length > 0 ? parts.join(' ') : undefined;
}

/**
 * Read driver availability + version from GET/PUT /driver/me and
 * PUT /driver/me/status. Missing/malformed status or version stays absent
 * rather than inventing online state or an expectation.
 */
export function driverAvailabilityFrom(value: unknown): DriverAvailability {
  const root = asRecord(value);
  const driver = asRecord(root?.driver) ?? root;
  const status = optionalString(driver?.status);
  const version = parseVersion(driver?.version)
    ?? (driver === root ? undefined : parseVersion(root?.version));
  return {
    status,
    online: status === undefined ? undefined : status === 'online',
    version,
  };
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
  const version = parseVersion(driver?.version)
    ?? (driver === root ? undefined : parseVersion(root?.version));
  return {
    firstName,
    lastName,
    name: explicitName ?? joinName(firstName, lastName),
    email,
    phone,
    status,
    photoUrl,
    version,
  };
}

/** PUT /driver/me only accepts the allowed name/photo fields plus optional expectation. */
export function driverProfileUpdateFromName(
  name: string,
  photoUrl?: string,
  expectedVersion?: number,
): HandlerUpdateDriverRequest {
  const parts = name.trim().split(/\s+/).filter((part) => part.length > 0);
  const firstName = parts[0] ?? '';
  const lastName = parts.slice(1).join(' ');
  return {
    first_name: firstName,
    last_name: lastName,
    ...(photoUrl === undefined ? {} : { photo_url: photoUrl }),
    ...(expectedVersion === undefined ? {} : { expected_version: expectedVersion }),
  };
}

/**
 * A 409 is contextual: only the documented driver profile/status stale-version
 * message is an optimistic-concurrency conflict. Ride state conflicts share the
 * same status/code and must not be classified as stale versions.
 */
function isStaleDriverVersionConflict(error: unknown): boolean {
  const failure = toApiFailure(error);
  if (failure.status !== 409 || failure.code !== 'CONFLICT') return false;
  return failure.message.trim().toLowerCase() === DRIVER_PROFILE_CONFLICT_MESSAGE;
}

export function isStaleDriverProfileConflict(error: unknown): boolean {
  return isStaleDriverVersionConflict(error);
}

export function isStaleDriverStatusConflict(error: unknown): boolean {
  return isStaleDriverVersionConflict(error);
}
