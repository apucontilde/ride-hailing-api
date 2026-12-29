import { describe, expect, it } from 'vitest';
import {
  driverAvailabilityFrom,
  driverProfileUpdateFromName,
  parseVersion,
  profileFrom,
} from '../src/core/profile';

describe('driver profile parsing', () => {
  it('reads name, status, contact fields, and version when the API provides them', () => {
    expect(profileFrom({
      driver: {
        first_name: 'Ada',
        last_name: 'Lovelace',
        email: 'ada@example.com',
        phone: '+15550100',
        status: 'online',
        photo_url: 'https://example.com/ada.png',
        version: 4,
      },
    })).toEqual({
      firstName: 'Ada',
      lastName: 'Lovelace',
      name: 'Ada Lovelace',
      email: 'ada@example.com',
      phone: '+15550100',
      status: 'online',
      photoUrl: 'https://example.com/ada.png',
      version: 4,
    });
  });

  it('reads additive user contact fields and leaves absent fields undefined', () => {
    expect(profileFrom({
      driver: { first_name: 'Grace', status: 'offline', version: 2 },
      user: { email: 'grace@example.com', phone: '+15550101' },
    })).toMatchObject({
      name: 'Grace',
      email: 'grace@example.com',
      phone: '+15550101',
      status: 'offline',
      version: 2,
    });
    expect(profileFrom({ driver: {} })).toEqual({
      firstName: undefined,
      lastName: undefined,
      name: undefined,
      email: undefined,
      phone: undefined,
      status: undefined,
      photoUrl: undefined,
      version: undefined,
    });
    expect(profileFrom(undefined).name).toBeUndefined();
  });

  it('parses only non-negative integer versions', () => {
    expect(parseVersion(0)).toBe(0);
    expect(parseVersion(7)).toBe(7);
    for (const malformed of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, '3', null, undefined, {}]) {
      expect(parseVersion(malformed)).toBeUndefined();
    }
    expect(profileFrom({ driver: { version: -2 } }).version).toBeUndefined();
    expect(profileFrom({ driver: { version: '9' } }).version).toBeUndefined();
  });

  it('derives authoritative availability and version from profile/status payloads', () => {
    expect(driverAvailabilityFrom({ driver: { status: 'online', version: 5 } })).toEqual({
      status: 'online',
      online: true,
      version: 5,
    });
    expect(driverAvailabilityFrom({ driver: { status: 'offline', version: 0 } })).toEqual({
      status: 'offline',
      online: false,
      version: 0,
    });
    expect(driverAvailabilityFrom({ driver: {} })).toEqual({
      status: undefined,
      online: undefined,
      version: undefined,
    });
    expect(driverAvailabilityFrom(undefined)).toEqual({
      status: undefined,
      online: undefined,
      version: undefined,
    });
  });

  it('maps the editable full name onto allowed PUT fields plus optional expectation', () => {
    expect(driverProfileUpdateFromName('  Ada  King Lovelace  ', 'https://example.com/a.png', 3)).toEqual({
      first_name: 'Ada',
      last_name: 'King Lovelace',
      photo_url: 'https://example.com/a.png',
      expected_version: 3,
    });
    expect(driverProfileUpdateFromName('')).toEqual({
      first_name: '',
      last_name: '',
    });
  });
});
