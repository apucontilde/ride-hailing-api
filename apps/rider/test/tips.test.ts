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

function tipBody(amount = 5, currency = 'USD'): Record<string, unknown> {
  return {
    tip: {
      id: 'tip-1',
      ride_id: 'ride-1',
      amount,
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

  it('uses the resolved region capability when a region is known', () => {
    const response: HandlerVersionResponse = {
      version: '0.1.0',
      features: {
        tips: {
          enabled: false,
          regions: { 'cr-sj': true },
          region_id: 'cr-sj',
          region_enabled: true,
        },
      },
    };
    expect(resolveTipsCapability(response, 'cr-sj')).toBe(true);
    expect(resolveTipsCapability(response, 'cr-lc')).toBe(false);

    const disabledInRegion: HandlerVersionResponse = {
      version: '0.1.0',
      features: {
        tips: {
          enabled: true,
          regions: { 'cr-sj': false },
          region_id: 'cr-sj',
          region_enabled: false,
        },
      },
    };
    expect(resolveTipsCapability(disabledInRegion, 'cr-sj')).toBe(false);
    expect(resolveTipsCapability(disabledInRegion, 'cr-other')).toBe(true);
    expect(resolveTipsCapability(disabledInRegion)).toBe(true);
  });

  it('falls back to the regions map and global default only when region_enabled is absent', () => {
    const regionsOnly: HandlerVersionResponse = {
      version: '0.1.0',
      features: { tips: { enabled: false, regions: { 'cr-sj': true } } },
    };
    expect(resolveTipsCapability(regionsOnly, 'cr-sj')).toBe(true);
    expect(resolveTipsCapability(regionsOnly, 'cr-lc')).toBe(false);

    const mismatchedRegion: HandlerVersionResponse = {
      version: '0.1.0',
      features: {
        tips: {
          enabled: true,
          region_id: 'other-region',
          region_enabled: false,
        },
      },
    };
    expect(resolveTipsCapability(mismatchedRegion, 'cr-sj')).toBe(true);
  });
});

describe('tip presets and custom validation', () => {
  it('derives percentage presets in cents and labels from the API total and currency', () => {
    const presets = tipPresetAmounts(12.34, 'usd');
    expect(presets).toEqual([
      { percent: 10, cents: 123, amountMajor: 1.23, label: '10% · $1.23' },
      { percent: 15, cents: 185, amountMajor: 1.85, label: '15% · $1.85' },
      { percent: 20, cents: 247, amountMajor: 2.47, label: '20% · $2.47' },
    ]);
  });

  it('never fabricates presets for missing, malformed, or non-positive totals/currency', () => {
    expect(tipPresetAmounts(undefined, 'USD')).toEqual([]);
    expect(tipPresetAmounts(10, undefined)).toEqual([]);
    expect(tipPresetAmounts(10, '')).toEqual([]);
    expect(tipPresetAmounts(10, 'US')).toEqual([]);
    expect(tipPresetAmounts(0, 'USD')).toEqual([]);
    expect(tipPresetAmounts(-5, 'USD')).toEqual([]);
    expect(tipPresetAmounts(Number.NaN, 'USD')).toEqual([]);
    expect(tipPresetAmounts(Number.POSITIVE_INFINITY, 'USD')).toEqual([]);
    expect(tipPresetAmounts(0.01, 'USD')).toEqual([]);
  });

  it('dedupes presets and omits amounts above the backend cap instead of clamping', () => {
    const tiny = tipPresetAmounts(0.02, 'USD');
    expect(tiny).toEqual([]);

    const huge = tipPresetAmounts(200_000, 'USD');
    expect(huge).toEqual([]);
    const nearCap = tipPresetAmounts(60_000, 'USD');
    expect(nearCap.every((preset) => preset.cents <= 1_000_000)).toBe(true);
    expect(nearCap.map((preset) => preset.percent)).toEqual([10, 15]);
  });

  it('validates a positive custom money amount up to 10000', () => {
    expect(parseTipAmountInput('5')).toEqual({ ok: true, cents: 500, amountMajor: 5 });
    expect(parseTipAmountInput(' 5.50 ')).toEqual({ ok: true, cents: 550, amountMajor: 5.5 });
    expect(parseTipAmountInput('.5')).toEqual({ ok: true, cents: 50, amountMajor: 0.5 });
    expect(parseTipAmountInput('10000')).toEqual({ ok: true, cents: 1_000_000, amountMajor: 10_000 });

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

  it('builds the API body in major units from validated cents', () => {
    expect(tipRequestBodyForCents(550)).toEqual({ amount: 5.5 });
    expect(tipRequestBodyForCents(1)).toEqual({ amount: 0.01 });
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

  it('derives the sent state only from API-confirmed tip data', () => {
    expect(storedTipFromResponse(undefined)).toBeUndefined();
    expect(storedTipFromResponse({} as never)).toBeUndefined();
    expect(storedTipFromResponse({ tip: { amount: 0, currency: 'USD' } } as never)).toBeUndefined();
    expect(storedTipFromResponse({ tip: { amount: 5, currency: 'US' } } as never)).toBeUndefined();
    expect(storedTipFromResponse(tipBody(5, 'USD') as never)).toEqual({
      amount: 5,
      currency: 'USD',
      label: '$5.00',
    });

    expect(storedTipFromReceipt(undefined)).toBeUndefined();
    expect(storedTipFromReceipt({ currency: 'USD', tip_amount: null })).toBeUndefined();
    expect(storedTipFromReceipt({ currency: 'USD', tip_amount: 0 })).toBeUndefined();
    expect(storedTipFromReceipt({ currency: '', tip_amount: 5 })).toBeUndefined();
    expect(storedTipFromReceipt({ currency: 'EUR', tip_amount: 3.5 })).toEqual({
      amount: 3.5,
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
    await api.version('cr-sj');
    await api.tip('ride-1', { amount: 5 }, 'tip-key-1');
    await api.preferences();
    await api.updatePreferences({ theme: 'dark' });

    expect(api.calls.map((call) => call.id)).toEqual([
      'getVersion',
      'getVersion',
      'postRidesByIdTip',
      'getRiderMePreferences',
      'putRiderMePreferences',
    ]);
    expect(api.calls[0]?.args).toEqual({});
    expect(api.calls[1]?.args).toEqual({ query: { region_id: 'cr-sj' } });
    expect(api.calls[2]?.args).toEqual({
      body: { amount: 5 },
      path: { id: 'ride-1' },
      headers: { 'Idempotency-Key': 'tip-key-1' },
    });
    expect(api.calls[3]?.args).toEqual({});
    expect(api.calls[4]?.args).toEqual({ body: { theme: 'dark' } });
  });

  it('treats both 201 Created and 200 replay as a stored tip and sends Idempotency-Key', async () => {
    const session = createSessionStore(createMemoryStorage());
    await session.save({ accessToken: 'access', refreshToken: 'refresh' });
    let attempts = 0;
    const fetchMock = fakeFetch((call) => {
      expect(call.url).toContain('/api/v1/rides/ride-1/tip');
      expect(call.method).toBe('POST');
      expect(call.idempotencyKey).toBe('tip-key-1');
      expect(call.body).toEqual({ amount: 5 });
      attempts += 1;
      return attempts === 1 ? jsonResponse(201, tipBody()) : jsonResponse(200, tipBody());
    });
    const api = new RiderApi({ session, fetch: fetchMock });

    const created = await api.tip('ride-1', { amount: 5 }, 'tip-key-1');
    const replayed = await api.tip('ride-1', { amount: 5 }, 'tip-key-1');

    expect(storedTipFromResponse(created)).toEqual({ amount: 5, currency: 'USD', label: '$5.00' });
    expect(storedTipFromResponse(replayed)).toEqual({ amount: 5, currency: 'USD', label: '$5.00' });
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
      await api.tip('ride-1', { amount: 5 }, 'tip-key-1');
    } catch (error) {
      caught = error;
    }
    expect(apiFailureMessage(caught)).toBe('tips are not available');
    expect(storedTipFromResponse(undefined)).toBeUndefined();
  });

  it('reads the feature capability from GET /api/v1/version with optional region query', async () => {
    const fetchMock = fakeFetch((call) => {
      expect(call.url).toContain('/api/v1/version');
      if (call.url.includes('region_id=cr-sj')) {
        return jsonResponse(200, {
          version: '0.1.0',
          features: {
            tips: { enabled: false, region_id: 'cr-sj', region_enabled: true },
          },
        });
      }
      return jsonResponse(200, {
        version: '0.1.0',
        features: { tips: { enabled: false } },
      });
    });
    const api = new RiderApi({ fetch: fetchMock });

    const regional = await api.version('cr-sj');
    const global = await api.version();
    expect(resolveTipsCapability(regional, 'cr-sj')).toBe(true);
    expect(resolveTipsCapability(global)).toBe(false);
    expect(fetchMock.calls).toHaveLength(2);
  });
});
