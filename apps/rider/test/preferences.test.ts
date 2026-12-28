import { describe, expect, it } from 'vitest';
import { createMemoryStorage, createSessionStore } from '@poc/core';
import type { CallArgs, OperationDescriptor } from '@ride-hailing/api-client';
import { RiderApi, apiFailureMessage } from '../src/services/api';
import {
  PREFERENCES_MAX_BYTES,
  formatPreferencesInput,
  parsePreferencesInput,
  preferencesFromResponse,
  serializePreferences,
  utf8ByteLength,
} from '../src/features/profile/preferences';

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
      body,
    };
    calls.push(call);
    return handler(call);
  }) as typeof fetch & { calls: FetchCall[] };
  Object.assign(fn, { calls });
  return fn;
}

describe('preferences response parsing', () => {
  it('loads the opaque stored object, including the empty default', () => {
    expect(preferencesFromResponse({ preferences: {} })).toEqual({
      ok: true,
      value: {},
      serialized: '{}',
    });
    const nested = { notifications: { push: true }, theme: 'dark' };
    expect(preferencesFromResponse({ preferences: nested })).toEqual({
      ok: true,
      value: nested,
      serialized: JSON.stringify(nested),
    });
  });

  it('fails instead of fabricating an empty object for malformed responses', () => {
    expect(preferencesFromResponse(undefined)).toEqual({
      ok: false,
      error: 'The server did not return preferences.',
    });
    expect(preferencesFromResponse(null)).toEqual({
      ok: false,
      error: 'The server did not return preferences.',
    });
    expect(preferencesFromResponse({})).toEqual({
      ok: false,
      error: 'The server did not return preferences.',
    });
    expect(preferencesFromResponse({ preferences: [] })).toEqual({
      ok: false,
      error: 'The server did not return preferences.',
    });
    expect(preferencesFromResponse({ preferences: 'dark' })).toEqual({
      ok: false,
      error: 'The server did not return preferences.',
    });
  });

  it('serializes and formats with no invented fields', () => {
    const value = { theme: 'dark', notifications: { push: true } };
    expect(serializePreferences(value)).toBe('{"theme":"dark","notifications":{"push":true}}');
    expect(formatPreferencesInput(value)).toBe(serializePreferences(value));
  });
});

describe('preferences input validation', () => {
  it('accepts valid JSON objects and returns the compact request body', () => {
    expect(parsePreferencesInput(' { "theme": "dark" } ')).toEqual({
      ok: true,
      value: { theme: 'dark' },
      serialized: '{"theme":"dark"}',
    });
    expect(parsePreferencesInput('{}')).toEqual({ ok: true, value: {}, serialized: '{}' });
  });

  it('returns JSON parse errors verbatim', () => {
    const raw = '{"theme": }';
    let expected = '';
    try {
      JSON.parse(raw);
    } catch (error) {
      expected = error instanceof Error ? error.message : '';
    }
    const result = parsePreferencesInput(raw);
    expect(result).toEqual({ ok: false, error: expected });
    expect(expected.length).toBeGreaterThan(0);
  });

  it('rejects non-object JSON values with the backend wording', () => {
    for (const raw of ['[]', 'null', '"dark"', '42', 'true']) {
      expect(parsePreferencesInput(raw)).toEqual({
        ok: false,
        error: 'Preferences must be a JSON object',
      });
    }
  });

  it('enforces the 16 KiB UTF-8 body limit on the serialized object', () => {
    const exactPrefix = '{"v":""}';
    const exactChars = PREFERENCES_MAX_BYTES - exactPrefix.length;
    const exact = `{"v":"${'x'.repeat(exactChars)}"}`;
    expect(utf8ByteLength(exact)).toBe(PREFERENCES_MAX_BYTES);
    expect(parsePreferencesInput(exact).ok).toBe(true);

    const over = `{"v":"${'x'.repeat(exactChars + 1)}"}`;
    expect(parsePreferencesInput(over)).toEqual({
      ok: false,
      error: 'Preferences must be 16 KiB or less',
    });

    const multibytePrefix = '{"v":""}';
    const multibyte = `{"v":"${'€'.repeat(Math.ceil((PREFERENCES_MAX_BYTES - multibytePrefix.length) / 3))}"}`;
    expect(parsePreferencesInput(multibyte)).toEqual({
      ok: false,
      error: 'Preferences must be 16 KiB or less',
    });
  });

  it('counts UTF-8 bytes across ASCII and multibyte code points', () => {
    expect(utf8ByteLength('')).toBe(0);
    expect(utf8ByteLength('abc')).toBe(3);
    expect(utf8ByteLength('é')).toBe(2);
    expect(utf8ByteLength('€')).toBe(3);
    expect(utf8ByteLength('😀')).toBe(4);
    expect(utf8ByteLength('aé€😀')).toBe(10);
  });
});

describe('preferences API facade', () => {
  it('routes GET/PUT through the generated operation descriptors', async () => {
    class RecordingApi extends RiderApi {
      readonly calls: Array<{ id: string; args: CallArgs }> = [];
      override async call<T>(operation: OperationDescriptor<T>, args: CallArgs = {}): Promise<T> {
        this.calls.push({ id: operation.id, args });
        return {} as T;
      }
    }
    const api = new RecordingApi();

    await api.preferences();
    await api.updatePreferences({ theme: 'dark', notifications: { push: true } });

    expect(api.calls).toEqual([
      { id: 'getRiderMePreferences', args: {} },
      {
        id: 'putRiderMePreferences',
        args: { body: { theme: 'dark', notifications: { push: true } } },
      },
    ]);
  });

  it('loads and saves the persisted object through authenticated requests', async () => {
    const session = createSessionStore(createMemoryStorage());
    await session.save({ accessToken: 'access', refreshToken: 'refresh' });
    const fetchMock = fakeFetch((call) => {
      expect(call.authorization).toBe('Bearer access');
      expect(call.url).toContain('/api/v1/rider/me/preferences');
      if (call.method === 'GET') {
        return jsonResponse(200, { preferences: { theme: 'dark' } });
      }
      expect(call.method).toBe('PUT');
      expect(call.body).toEqual({ theme: 'light' });
      return jsonResponse(200, { preferences: call.body });
    });
    const api = new RiderApi({ session, fetch: fetchMock });

    const loaded = await api.preferences();
    const saved = await api.updatePreferences({ theme: 'light' });

    expect(loaded.preferences).toEqual({ theme: 'dark' });
    expect(saved.preferences).toEqual({ theme: 'light' });
  });

  it('surfaces API failure messages verbatim on load and save', async () => {
    const session = createSessionStore(createMemoryStorage());
    await session.save({ accessToken: 'access', refreshToken: 'refresh' });
    const fetchMock = fakeFetch((call) => {
      if (call.method === 'GET') {
        return jsonResponse(500, {
          error: { code: 'INTERNAL', message: 'failed to load preferences' },
        });
      }
      return jsonResponse(422, {
        error: { code: 'VALIDATION_ERROR', message: 'Preferences must be 16 KiB or less' },
      });
    });
    const api = new RiderApi({ session, fetch: fetchMock });

    let loadError: unknown;
    try {
      await api.preferences();
    } catch (error) {
      loadError = error;
    }
    expect(apiFailureMessage(loadError)).toBe('failed to load preferences');

    let saveError: unknown;
    try {
      await api.updatePreferences({ theme: 'dark' });
    } catch (error) {
      saveError = error;
    }
    expect(apiFailureMessage(saveError)).toBe('Preferences must be 16 KiB or less');
  });
});
