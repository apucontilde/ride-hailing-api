import { describe, expect, it } from 'vitest';
import {
  PROFILE_NOT_PROVIDED,
  isProfileStaleConflict,
  joinProfileName,
  mergeProfileUpdate,
  profileDisplay,
  profileExpectedVersion,
  profileFromResponse,
  profileNextVersion,
  profileSaveApplication,
  profileUpdateRequest,
  profileVersionFromResponse,
  resolveProfileLoad,
  splitProfileName,
} from '../src/features/profile/profile';

describe('rider profile mapping', () => {
  it('reads account and rider fields from GET /rider/me', () => {
    const profile = profileFromResponse({
      user: { email: ' rider@example.com ', phone: '+15550100', role: 'rider' },
      rider: { first_name: 'Alex', last_name: 'Rivera', photo_url: 'https://example.com/a.png' },
    });

    expect(profile).toMatchObject({
      firstName: 'Alex',
      lastName: 'Rivera',
      name: 'Alex Rivera',
      email: 'rider@example.com',
      phone: '+15550100',
      role: 'rider',
    });
  });

  it('shows explicit Not provided for absent or blank fields', () => {
    const profile = profileFromResponse({ user: { email: '   ' }, rider: {} });
    expect(profile.name).toBe('');
    expect(profileDisplay(profile.name)).toBe(PROFILE_NOT_PROVIDED);
    expect(profileDisplay(profile.email)).toBe(PROFILE_NOT_PROVIDED);
    expect(profileDisplay(profile.phone)).toBe(PROFILE_NOT_PROVIDED);
    expect(profileDisplay(profile.role)).toBe(PROFILE_NOT_PROVIDED);
    expect(profileDisplay(undefined)).toBe('Not provided');
  });

  it('reflects verification flags only when the profile API reports booleans', () => {
    const verified = profileFromResponse({
      user: {
        email: 'rider@example.com',
        role: 'rider',
        email_verified: true,
        phone_verified: false,
      },
      rider: {},
    });
    expect(verified.emailVerified).toBe(true);
    expect(verified.phoneVerified).toBe(false);

    const absent = profileFromResponse({
      user: { email: 'rider@example.com', role: 'rider' },
      rider: {},
    });
    expect(absent.emailVerified).toBeUndefined();
    expect(absent.phoneVerified).toBeUndefined();

    const malformed = profileFromResponse({
      user: {
        email: 'rider@example.com',
        role: 'rider',
        email_verified: 'yes',
        phone_verified: 1,
      } as never,
      rider: {},
    });
    expect(malformed.emailVerified).toBeUndefined();
    expect(malformed.phoneVerified).toBeUndefined();
  });

  it('joins and splits the display name without losing extra name parts', () => {
    expect(joinProfileName(' Ana', ' Maria Lopez ')).toBe('Ana Maria Lopez');
    expect(joinProfileName(undefined, '')).toBe('');
    expect(splitProfileName('  Ana   Maria Lopez ')).toEqual({
      firstName: 'Ana',
      lastName: 'Maria Lopez',
    });
    expect(splitProfileName('Solo')).toEqual({ firstName: 'Solo', lastName: '' });
    expect(splitProfileName('   ')).toEqual({ firstName: '', lastName: '' });
  });

  it('sends only editable fields and never email or role', () => {
    const body = profileUpdateRequest({ name: 'Alex Rivera', phone: ' +15550101 ' });
    expect(body).toEqual({
      first_name: 'Alex',
      last_name: 'Rivera',
      phone: '+15550101',
    });
    expect('email' in body).toBe(false);
    expect('role' in body).toBe(false);
    expect(profileUpdateRequest({ name: 'Alex', phone: '  ' })).toEqual({
      first_name: 'Alex',
      last_name: '',
    });
  });

  it('merges the PUT response without dropping API-owned email and role', () => {
    const current = profileFromResponse({
      user: { email: 'rider@example.com', phone: '+15550100', role: 'rider' },
      rider: { first_name: 'Alex', last_name: 'Rivera' },
    });
    const request = profileUpdateRequest({ name: 'Alexis Rivera', phone: '+15550199' });
    const merged = mergeProfileUpdate(
      current,
      { rider: { first_name: 'Alexis', last_name: 'Rivera' } },
      request,
    );

    expect(merged).toMatchObject({
      name: 'Alexis Rivera',
      email: 'rider@example.com',
      phone: '+15550199',
      role: 'rider',
    });
  });

  it('tracks server versions and builds profile expectations only from a loaded version', () => {
    expect(profileVersionFromResponse({ rider: { version: 3 } })).toBe(3);
    expect(profileVersionFromResponse({ rider: { version: -1 } })).toBeUndefined();
    expect(profileVersionFromResponse({ rider: { version: 1.5 } })).toBeUndefined();
    expect(profileVersionFromResponse({})).toBeUndefined();

    expect(profileExpectedVersion(3)).toBe(3);
    expect(profileExpectedVersion(0)).toBeUndefined();
    expect(profileExpectedVersion(undefined)).toBeUndefined();
    expect(profileNextVersion(3, { rider: { version: 4 } })).toBe(4);
    // Malformed/missing response versions never overwrite the confirmed version.
    expect(profileNextVersion(3, { rider: { version: '4' } as never })).toBe(3);
    expect(profileNextVersion(3, {})).toBe(3);
    expect(profileUpdateRequest({ name: 'Alex Rivera', phone: '+1555' }, 3)).toEqual({
      first_name: 'Alex',
      last_name: 'Rivera',
      phone: '+1555',
      expected_version: 3,
    });
    expect('expected_version' in profileUpdateRequest({ name: 'Alex', phone: '' }, 0)).toBe(false);
  });

  it('applies a confirmed save to the draft only while no newer edit landed mid-flight', () => {
    const current = profileFromResponse({
      user: { email: 'rider@example.com', phone: '+15550100', role: 'rider' },
      rider: { first_name: 'Alex', last_name: 'Rivera', version: 2 },
    });
    const request = profileUpdateRequest({ name: 'Alexis Rivera', phone: '+15550199' }, 2);
    const response = {
      rider: { first_name: 'Alexis', last_name: 'Rivera', phone: '+15550199', version: 3 },
    };
    const applied = profileSaveApplication(current, response, request, true);
    expect(applied.draft).toEqual({ name: 'Alexis Rivera', phone: '+15550199' });
    expect(applied.profile).toMatchObject({
      name: 'Alexis Rivera',
      email: 'rider@example.com',
      role: 'rider',
    });

    const newerDraft = profileSaveApplication(current, response, request, false);
    expect(newerDraft.draft).toBeUndefined();
    expect(newerDraft.profile).toMatchObject({
      email: 'rider@example.com',
      role: 'rider',
    });
  });

  it('preserves a loaded profile on 304 but materializes cached data on a fresh screen', () => {
    const data = {
      user: { email: 'rider@example.com', role: 'rider' },
      rider: { first_name: 'Alex', last_name: 'Rivera', version: 4 },
    };
    expect(resolveProfileLoad(true, { notModified: true, data })).toEqual({ preserve: true });
    expect(resolveProfileLoad(true, { notModified: false, data })).toEqual({
      preserve: false,
      response: data,
    });
    // A fresh ProfileScreen mount can receive a 304 from the session cache;
    // it must still render the validated cached profile.
    expect(resolveProfileLoad(false, { notModified: true, data })).toEqual({
      preserve: false,
      response: data,
    });
  });

  it('classifies only the profile stale-version conflict wording as a profile conflict', () => {
    expect(isProfileStaleConflict({
      status: 409,
      code: 'CONFLICT',
      message: 'rider profile was modified; refresh and retry',
    })).toBe(true);
    expect(isProfileStaleConflict({
      status: 409,
      code: 'CONFLICT',
      message: 'user profile was modified; refresh and retry',
    })).toBe(true);
    expect(isProfileStaleConflict({
      status: 409,
      code: 'IDEMPOTENCY_KEY_REUSED',
      message: 'Idempotency-Key was already used.',
    })).toBe(false);
    expect(isProfileStaleConflict({
      status: 409,
      code: 'CONFLICT',
      message: 'preferences were modified; refresh and retry',
    })).toBe(false);
    expect(isProfileStaleConflict({ status: 422, code: 'VALIDATION_ERROR', message: 'bad' })).toBe(false);
  });
});
