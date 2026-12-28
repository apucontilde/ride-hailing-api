import { describe, expect, it } from 'vitest';
import { earningsFrom } from '../src/core/receipt';
import {
  earningsAfterWithdrawal,
  newWithdrawKey,
  withdrawableCents,
} from '../src/core/earnings';

describe('driver earnings ledger', () => {
  it('parses integer-cent earnings and keeps an omitted today field undefined', () => {
    expect(earningsFrom({
      earnings: {
        available_cents: 4500,
        month_total_cents: 8100,
        month_trips: 3,
        currency: 'USD',
      },
    })).toMatchObject({
      availableCents: 4500,
      monthTotalCents: 8100,
      monthTrips: 3,
      currency: 'USD',
      todayCents: undefined,
    });
    expect(earningsFrom({ earnings: { today_cents: 1255, currency: 'EUR' } })).toMatchObject({
      todayCents: 1255,
      currency: 'EUR',
    });
  });

  it('offers withdrawal only for a positive available balance', () => {
    expect(withdrawableCents(4500)).toBe(4500);
    expect(withdrawableCents(1)).toBe(1);
    expect(withdrawableCents(0)).toBe(0);
    expect(withdrawableCents(-100)).toBe(0);
    expect(withdrawableCents(undefined)).toBe(0);
    expect(withdrawableCents(Number.NaN)).toBe(0);
  });

  it('generates a fresh idempotency key per confirmation', () => {
    const first = newWithdrawKey();
    const second = newWithdrawKey();
    expect(first).toMatch(/^withdraw-/);
    expect(second).toMatch(/^withdraw-/);
    expect(first).not.toBe(second);
  });

  it('parses the updated ledger summary from a withdrawal response', () => {
    expect(earningsAfterWithdrawal({
      withdrawal: { id: 'w1', amount_cents: -2000, status: 'pending' },
      earnings: { available_cents: 2500, month_total_cents: 8100, currency: 'USD' },
    })).toMatchObject({
      availableCents: 2500,
      monthTotalCents: 8100,
      currency: 'USD',
    });
  });
});
