import { describe, expect, it } from 'vitest';
import { driverProfileUpdateFromName, profileFrom } from '../src/core/profile';

describe('driver profile parsing', () => {
  it('reads name, status, email and phone when the API provides them', () => {
    expect(profileFrom({
      driver: {
        first_name: 'Ada',
        last_name: 'Lovelace',
        email: 'ada@example.com',
        phone: '+15550100',
        status: 'online',
        photo_url: 'https://example.com/ada.png',
      },
    })).toEqual({
      firstName: 'Ada',
      lastName: 'Lovelace',
      name: 'Ada Lovelace',
      email: 'ada@example.com',
      phone: '+15550100',
      status: 'online',
      photoUrl: 'https://example.com/ada.png',
    });
  });

  it('reads additive user contact fields and leaves absent fields undefined', () => {
    expect(profileFrom({
      driver: { first_name: 'Grace', status: 'offline' },
      user: { email: 'grace@example.com', phone: '+15550101' },
    })).toMatchObject({
      name: 'Grace',
      email: 'grace@example.com',
      phone: '+15550101',
      status: 'offline',
    });
    expect(profileFrom({ driver: {} })).toEqual({
      firstName: undefined,
      lastName: undefined,
      name: undefined,
      email: undefined,
      phone: undefined,
      status: undefined,
      photoUrl: undefined,
    });
    expect(profileFrom(undefined).name).toBeUndefined();
  });

  it('maps the editable full name onto the allowed PUT fields only', () => {
    expect(driverProfileUpdateFromName('  Ada  King Lovelace  ', 'https://example.com/a.png')).toEqual({
      first_name: 'Ada',
      last_name: 'King Lovelace',
      photo_url: 'https://example.com/a.png',
    });
    expect(driverProfileUpdateFromName('')).toEqual({
      first_name: '',
      last_name: '',
    });
  });
});
