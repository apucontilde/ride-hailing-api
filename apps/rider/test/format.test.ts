import { describe, expect, it } from 'vitest';
import {
  formatApiCents,
  formatApiMoney,
  tierIdFor,
  tierLabelFor,
} from '../src/features/ride/format';

describe('API money formatting', () => {
  it('formats major units with the API currency', () => {
    expect(formatApiMoney(7.11, 'USD')).toBe('$7.11');
    expect(formatApiMoney(8.4, 'EUR')).toBe('€8.40');
  });

  it('rejects a missing or malformed currency instead of inventing a symbol', () => {
    expect(formatApiMoney(7.11, undefined)).toBe('Price unavailable');
    expect(formatApiMoney(7.11, 'dollars')).toBe('Price unavailable');
    expect(formatApiMoney(Number.NaN, 'USD')).toBe('Price unavailable');
  });

  it('keeps the cents path distinct from major units', () => {
    expect(formatApiCents(1250, 'USD')).toBe('$12.50');
    expect(formatApiCents(undefined, 'USD')).toBe('Amount unavailable');
  });
});

describe('price tier labels', () => {
  it('derives stable ids from the API vehicle type', () => {
    expect(tierIdFor('Sedan', 0)).toBe('sedan');
    expect(tierIdFor('SUV Sport', 1)).toBe('suv-sport');
    expect(tierIdFor(undefined, 2)).toBe('tier-3');
  });

  it('never upgrades a price tier into a vehicle promise', () => {
    expect(tierLabelFor('Sedan', 0)).toBe('Sedan');
    expect(tierLabelFor(undefined, 1)).toBe('Price tier 2');
  });
});
