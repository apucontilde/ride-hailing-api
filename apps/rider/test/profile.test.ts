import { describe, expect, it } from 'vitest';
import {
  PROFILE_NOT_PROVIDED,
  joinProfileName,
  mergeProfileUpdate,
  profileDisplay,
  profileFromResponse,
  profileUpdateRequest,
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
});
