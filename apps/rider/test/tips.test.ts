import { describe, expect, it } from 'vitest';
import { createMemoryStorage, createSessionStore } from '@poc/core';
import type {
  CallArgs,
  HandlerVersionResponse,
  OperationDescriptor,
} from '@ride-hailing/api-client';
import { RiderApi, apiFailureMessage } from '../src/services/api';
import {
  createTipSubmitGate,
  parseTipAmountInput,
  resolveTipsCapability,
  storedTipFromReceipt,
  storedTipFromResponse,
  tipIdempotencyKey,
  tipPresetAmounts,
  tipRequestBodyForCents,
} from '../src/features/tips/tips';

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

interface FetchCall {
  readonly url: string;
  readonly method: string;
  readonly authorization: string | null;
  readonly idempotencyKey: string | null;
  readonly body: unknown;
}

function fakeFetch(
  handler: (call: FetchCall) => Response | Promise<Response>,
): typeof fetch & { readonly calls: FetchCall[] } {
  const calls: FetchCall[] = [];
  const fn = (async (...args: Parameters<typeof fetch>): Promise<Response> => {
    const [input, init] = args;
    const url = typeof input === 'string'
      ? input
      : input instanceof URL
        ? input.toString()
        : input.url;
    const headers = new Headers(init?.headers);
    const rawBody = init?.body;
    const body = typeof rawBody === 'string' ? JSON.parse(rawBody) as unknown : undefined;
    const call: FetchCall = {
      url,
      method: init?.method ?? 'GET',
      authorization: headers.get('Authorization'),
      idempotencyKey: headers.get('Idempotency-Key'),
      body,
    };
    calls.push(call);
    return handler(call);
  }) as typeof fetch & { calls: FetchCall[] };
  Object.assign(fn, { calls });
  return fn;
}

function tipBody(amountCents = 500, currency = 'USD'): Record<string, unknown> {
  return {
    tip: {
      id: 'tip-1',
      ride_id: 'ride-1',
      amount_cents: amountCents,
      currency,
      created_at: '2026-12-28T00:00:00Z',
    },
  };
}

describe('tips capability gating', () => {
  const version = (tips: Record<string, unknown>): HandlerVersionResponse => ({
    version: '0.1.0',
    features: { tips: tips as never },
  });

  it('requires an explicit enabled capability and fails closed on missing data', () => {
    expect(resolveTipsCapability(undefined)).toBe(false);
    expect(resolveTipsCapability(null)).toBe(false);
    expect(resolveTipsCapability({})).toBe(false);
    expect(resolveTipsCapability({ features: {} })).toBe(false);
    expect(resolveTipsCapability(version({ enabled: false }))).toBe(false);
    expect(resolveTipsCapability(version({}))).toBe(false);
    expect(resolveTipsCapability({ features: { tips: null as never } })).toBe(false);
    expect(resolveTipsCapability(version({ enabled: true }))).toBe(true);
  });

  it('ignores stale per-region fields and uses the global enabled flag only', () => {
    const response: HandlerVersionResponse = {
      version: '0.1.0',
      features: {
        tips: {
          enabled: true,
          regions: { 'cr-sj': false },
          region_id: 'cr-sj',
          region_enabled: false,
        } as never,
      },
    };
    expect(resolveTipsCapability(response)).toBe(true);

    const disabled: HandlerVersionResponse = {
      version: '0.1.0',
      features: {
        tips: {
          enabled: false,
          regions: { 'cr-sj': true },
          region_id: 'cr-sj',
          region_enabled: true,
        } as never,
      },
    };
    expect(resolveTipsCapability(disabled)).toBe(false);
  });
});

describe('tip presets and custom validation', () => {
  it('derives percentage presets in minor units and labels from breakdown total/currency/exponent', () => {
    const presets = tipPresetAmounts(1234, 'usd', 2);
    expect(presets).toEqual([
      { percent: 10, cents: 123, label: '10% · $1.23' },
      { percent: 15, cents: 185, label: '15% · $1.85' },
      { percent: 20, cents: 247, label: '20% · $2.47' },
    ]);
  });

  it('never fabricates presets for missing, malformed, or non-positive totals/currency/exponent', () => {
    expect(tipPresetAmounts(undefined, 'USD', 2)).toEqual([]);
    expect(tipPresetAmounts(1000, undefined, 2)).toEqual([]);
    expect(tipPresetAmounts(1000, '', 2)).toEqual([]);
    expect(tipPresetAmounts(1000, 'US', 2)).toEqual([]);
    expect(tipPresetAmounts(1000, 'USD', -1)).toEqual([]);
    expect(tipPresetAmounts(1000, 'USD', 1.5)).toEqual([]);
    expect(tipPresetAmounts(0, 'USD', 2)).toEqual([]);
    expect(tipPresetAmounts(-5, 'USD', 2)).toEqual([]);
    expect(tipPresetAmounts(Number.NaN, 'USD', 2)).toEqual([]);
    expect(tipPresetAmounts(Number.POSITIVE_INFINITY, 'USD', 2)).toEqual([]);
    expect(tipPresetAmounts(12.34, 'USD', 2)).toEqual([]);
    expect(tipPresetAmounts(1, 'USD', 2)).toEqual([]);
  });

  it('dedupes presets and omits amounts above the backend cap instead of clamping', () => {
    const tiny = tipPresetAmounts(2, 'USD', 2);
    expect(tiny).toEqual([]);

    const huge = tipPresetAmounts(20_000_000, 'USD', 2);
    expect(huge).toEqual([]);
    const nearCap = tipPresetAmounts(6_000_000, 'USD', 2);
    expect(nearCap.every((preset) => preset.cents <= 1_000_000)).toBe(true);
    expect(nearCap.map((preset) => preset.percent)).toEqual([10, 15]);
  });

  it('validates a positive custom money amount up to 10000', () => {
    expect(parseTipAmountInput('5')).toEqual({ ok: true, cents: 500 });
    expect(parseTipAmountInput(' 5.50 ')).toEqual({ ok: true, cents: 550 });
    expect(parseTipAmountInput('.5')).toEqual({ ok: true, cents: 50 });
    expect(parseTipAmountInput('10000')).toEqual({ ok: true, cents: 1_000_000 });
    expect(parseTipAmountInput('500', 0)).toEqual({ ok: true, cents: 500 });
    expect(parseTipAmountInput('5.5', 0)).toMatchObject({ ok: false });
    expect(parseTipAmountInput('5.555', 3)).toEqual({ ok: true, cents: 5555 });

    expect(parseTipAmountInput('')).toMatchObject({ ok: false });
    expect(parseTipAmountInput('   ')).toMatchObject({ ok: false });
    expect(parseTipAmountInput('0')).toMatchObject({ ok: false });
    expect(parseTipAmountInput('0.00')).toMatchObject({ ok: false });
    expect(parseTipAmountInput('-1')).toMatchObject({ ok: false });
    expect(parseTipAmountInput('abc')).toMatchObject({ ok: false });
    expect(parseTipAmountInput('5.555')).toMatchObject({ ok: false });
    expect(parseTipAmountInput('1,000')).toMatchObject({ ok: false });
    expect(parseTipAmountInput('10000.01')).toEqual({
      ok: false,
      error: 'Amount must not exceed 10000',
    });
  });

  it('builds the API body in integer amount_cents from validated minor units', () => {
    expect(tipRequestBodyForCents(550)).toEqual({ amount_cents: 550 });
    expect(tipRequestBodyForCents(1)).toEqual({ amount_cents: 1 });
  });
});

describe('tip idempotency and honesty helpers', () => {
  it('reuses one idempotency key per ride and generates a new one for another ride', () => {
    let counter = 0;
    const generate = (): string => `key-${String(++counter)}`;
    const first = tipIdempotencyKey(undefined, 'ride-1', generate);
    expect(first).toEqual({ rideId: 'ride-1', key: 'key-1' });
    const retry = tipIdempotencyKey(first, 'ride-1', generate);
    expect(retry).toBe(first);
    expect(counter).toBe(1);
    const otherRide = tipIdempotencyKey(retry, 'ride-2', generate);
    expect(otherRide).toEqual({ rideId: 'ride-2', key: 'key-2' });
  });

  it('locks concurrent submits until released', () => {
    const gate = createTipSubmitGate();
    expect(gate.tryLock()).toBe(true);
    expect(gate.tryLock()).toBe(false);
    gate.release();
    expect(gate.tryLock()).toBe(true);
    gate.release();
  });

  it('derives the sent state only from API-confirmed integer amount_cents data', () => {
    expect(storedTipFromResponse(undefined)).toBeUndefined();
    expect(storedTipFromResponse({} as never)).toBeUndefined();
    expect(storedTipFromResponse({ tip: { amount_cents: 0, currency: 'USD' } } as never)).toBeUndefined();
    expect(storedTipFromResponse({ tip: { amount_cents: 5, currency: 'US' } } as never)).toBeUndefined();
    expect(storedTipFromResponse({ tip: { amount: 5, currency: 'USD' } } as never)).toBeUndefined();
    expect(storedTipFromResponse(tipBody(500, 'USD') as never)).toEqual({
      amountCents: 500,
      currency: 'USD',
      label: '$5.00',
    });

    expect(storedTipFromReceipt(undefined)).toBeUndefined();
    expect(storedTipFromReceipt({} as never)).toBeUndefined();
    expect(storedTipFromReceipt({
      breakdown: { currency: 'USD', minor_unit_exponent: 2, tip_minor: 0 },
    })).toBeUndefined();
    expect(storedTipFromReceipt({
      breakdown: { currency: '', minor_unit_exponent: 2, tip_minor: 500 },
    })).toBeUndefined();
    expect(storedTipFromReceipt({
      breakdown: { currency: 'USD', minor_unit_exponent: -1, tip_minor: 500 },
    })).toBeUndefined();
    expect(storedTipFromReceipt({
      breakdown: { currency: 'EUR', minor_unit_exponent: 2, tip_minor: 350 },
    })).toEqual({
      amountCents: 350,
      currency: 'EUR',
      label: '€3.50',
    });
  });
});

describe('tips API facade', () => {
  it('routes version, tip, and preferences through the generated descriptors', async () => {
    class RecordingApi extends RiderApi {
      readonly calls: Array<{ id: string; args: CallArgs }> = [];
      override async call<T>(operation: OperationDescriptor<T>, args: CallArgs = {}): Promise<T> {
        this.calls.push({ id: operation.id, args });
        return {} as T;
      }
    }
    const api = new RecordingApi();

    await api.version();
    await api.tip('ride-1', { amount_cents: 500 }, 'tip-key-1');
    await api.preferences();
    await api.updatePreferences({ theme: 'dark' });

    expect(api.calls.map((call) => call.id)).toEqual([
      'getVersion',
      'postRidesByIdTip',
      'getRiderMePreferences',
      'putRiderMePreferences',
    ]);
    expect(api.calls[0]?.args).toEqual({});
    expect(api.calls[1]?.args).toEqual({
      body: { amount_cents: 500 },
      path: { id: 'ride-1' },
      headers: { 'Idempotency-Key': 'tip-key-1' },
    });
    expect(api.calls[2]?.args).toEqual({});
    expect(api.calls[3]?.args).toEqual({ body: { theme: 'dark' } });
  });

  it('treats both 201 Created and 200 replay as a stored tip and sends Idempotency-Key', async () => {
    const session = createSessionStore(createMemoryStorage());
    await session.save({ accessToken: 'access', refreshToken: 'refresh' });
    let attempts = 0;
    const fetchMock = fakeFetch((call) => {
      expect(call.url).toContain('/api/v1/rides/ride-1/tip');
      expect(call.method).toBe('POST');
      expect(call.idempotencyKey).toBe('tip-key-1');
      expect(call.body).toEqual({ amount_cents: 500 });
      attempts += 1;
      return attempts === 1 ? jsonResponse(201, tipBody()) : jsonResponse(200, tipBody());
    });
    const api = new RiderApi({ session, fetch: fetchMock });

    const created = await api.tip('ride-1', { amount_cents: 500 }, 'tip-key-1');
    const replayed = await api.tip('ride-1', { amount_cents: 500 }, 'tip-key-1');

    expect(storedTipFromResponse(created)).toEqual({
      amountCents: 500,
      currency: 'USD',
      label: '$5.00',
    });
    expect(storedTipFromResponse(replayed)).toEqual({
      amountCents: 500,
      currency: 'USD',
      label: '$5.00',
    });
    expect(attempts).toBe(2);
  });

  it('shows the public failure message verbatim and never returns a tip on failure', async () => {
    const session = createSessionStore(createMemoryStorage());
    await session.save({ accessToken: 'access', refreshToken: 'refresh' });
    const fetchMock = fakeFetch(() => jsonResponse(404, {
      error: { code: 'NOT_FOUND', message: 'tips are not available' },
    }));
    const api = new RiderApi({ session, fetch: fetchMock });

    let caught: unknown;
    try {
      await api.tip('ride-1', { amount_cents: 500 }, 'tip-key-1');
    } catch (error) {
      caught = error;
    }
    expect(apiFailureMessage(caught)).toBe('tips are not available');
    expect(storedTipFromResponse(undefined)).toBeUndefined();
  });

  it('reads the global feature capability from GET /api/v1/version without a region query', async () => {
    const fetchMock = fakeFetch(() => jsonResponse(200, {
      version: '0.1.0',
      features: { tips: { enabled: true } },
    }));
    const api = new RiderApi({ fetch: fetchMock });

    const response = await api.version();
    expect(resolveTipsCapability(response)).toBe(true);
    expect(fetchMock.calls).toHaveLength(1);
    expect(fetchMock.calls[0]?.url).not.toContain('region_id');
  });
});
