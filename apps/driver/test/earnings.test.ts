import { describe, expect, it } from 'vitest';
import { earningsFrom } from '../src/core/receipt';
import {
  CASH_EARNINGS_PAID_NOTE,
  CASH_EARNINGS_SUPPORTING_COPY,
  cashEarningsFrom,
  earningsAfterWithdrawal,
  hasCashEarnings,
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

  it('parses the complete consistent Cash split including zero values', () => {
    expect(cashEarningsFrom({
      earnings: {
        currency: 'USD',
        cash_pending_cents: 1250,
        cash_confirmed_cents: 750,
        cash_total_cents: 2000,
      },
    })).toEqual({
      currency: 'USD',
      pendingCents: 1250,
      confirmedCents: 750,
      totalCents: 2000,
    });
    expect(earningsFrom({
      earnings: {
        currency: 'USD',
        today_cents: 2000,
        available_cents: 4500,
        month_total_cents: 8100,
        cash_pending_cents: 0,
        cash_confirmed_cents: 0,
        cash_total_cents: 0,
      },
    })).toMatchObject({
      todayCents: 2000,
      availableCents: 4500,
      cash: {
        currency: 'USD',
        pendingCents: 0,
        confirmedCents: 0,
        totalCents: 0,
      },
    });
    expect(hasCashEarnings({ cash: { currency: 'USD', pendingCents: 0, confirmedCents: 0, totalCents: 0 } })).toBe(true);
    expect(hasCashEarnings({})).toBe(false);
  });

  it('is all-or-nothing: hides partial, malformed, negative, decimal, inconsistent or currency-less Cash', () => {
    const valid = {
      currency: 'USD',
      cash_pending_cents: 100,
      cash_confirmed_cents: 200,
      cash_total_cents: 300,
    };
    const cases: Array<Record<string, unknown>> = [
      {},
      { cash_pending_cents: 100, cash_confirmed_cents: 200, cash_total_cents: 300 },
      { currency: '  ', cash_pending_cents: 100, cash_confirmed_cents: 200, cash_total_cents: 300 },
      { currency: 'USD', cash_pending_cents: 100, cash_confirmed_cents: 200 },
      { currency: 'USD', cash_pending_cents: 100, cash_total_cents: 100 },
      { currency: 'USD', cash_confirmed_cents: 0, cash_total_cents: 0 },
      { currency: 'USD', cash_pending_cents: -1, cash_confirmed_cents: 1, cash_total_cents: 0 },
      { currency: 'USD', cash_pending_cents: 1.5, cash_confirmed_cents: 1, cash_total_cents: 2.5 },
      { currency: 'USD', cash_pending_cents: '100', cash_confirmed_cents: 200, cash_total_cents: 300 },
      { currency: 'USD', cash_pending_cents: 100, cash_confirmed_cents: 200, cash_total_cents: 301 },
      { currency: 'USD', cash_pending_cents: Number.MAX_SAFE_INTEGER, cash_confirmed_cents: 1, cash_total_cents: Number.MAX_SAFE_INTEGER + 1 },
    ];
    for (const earnings of cases) {
      expect(cashEarningsFrom({ earnings }), JSON.stringify(earnings)).toBeUndefined();
      expect(earningsFrom({ earnings })).not.toHaveProperty('cash');
    }
    expect(cashEarningsFrom({ earnings: valid })).toEqual({
      currency: 'USD',
      pendingCents: 100,
      confirmedCents: 200,
      totalCents: 300,
    });
    expect(cashEarningsFrom(undefined)).toBeUndefined();
  });

  it('keeps withdrawal limited to platform available balance and carries the Cash split on updated summaries', () => {
    const parsed = earningsAfterWithdrawal({
      earnings: {
        currency: 'USD',
        available_cents: 2500,
        cash_pending_cents: 0,
        cash_confirmed_cents: 2000,
        cash_total_cents: 2000,
      },
    });
    expect(parsed.cash).toEqual({
      currency: 'USD',
      pendingCents: 0,
      confirmedCents: 2000,
      totalCents: 2000,
    });
    expect(withdrawableCents(parsed.availableCents)).toBe(2500);
    // Withdraw eligibility is computed only from platform availableCents; Cash never adds to it.
    const onlyCash = earningsAfterWithdrawal({
      earnings: {
        currency: 'USD',
        available_cents: 0,
        cash_pending_cents: 0,
        cash_confirmed_cents: 2000,
        cash_total_cents: 2000,
      },
    });
    expect(onlyCash.cash?.totalCents).toBe(2000);
    expect(withdrawableCents(onlyCash.availableCents)).toBe(0);
  });

  it('exposes the approved exact Cash earnings supporting copy', () => {
    expect(CASH_EARNINGS_SUPPORTING_COPY).toBe(
      'Pay the driver directly. The app only records that payment was received.',
    );
    expect(CASH_EARNINGS_PAID_NOTE).toBe('Paid directly — not part of Available/withdrawable.');
  });
});
