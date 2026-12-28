import { ApiError } from '@ride-hailing/api-client';
import { describe, expect, it } from 'vitest';
import { toApiFailure, toErrorEnvelope, loginFailureMessage, INVALID_CREDENTIALS_MESSAGE } from '../src/api.js';
import { isRetryable, withRetry } from '../src/retry.js';
import { createSessionStore, parseSession } from '../src/session.js';
import { createStorage, detectPlatform } from '../src/storage/index.js';
import { createMemoryStorage } from '../src/storage/memory.js';
import {
  RideSocketService,
  buildWsUrl,
  type SocketLike,
  type SocketTimers,
} from '../src/ws.js';

class FakeSocket implements SocketLike {
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  onclose: ((event: unknown) => void) | null = null;
  closed = false;
  readonly sent: string[] = [];

  send(data: string): void {
    this.sent.push(data);
  }

  close(): void {
    this.closed = true;
  }
}

describe('storage platform detection', () => {
  it('never needs a native module for web detection', () => {
    expect(detectPlatform({ navigator: { product: 'ReactNative' } })).toBe('native');
    expect(detectPlatform({
      localStorage: {
        getItem: () => null,
        setItem: () => undefined,
        removeItem: () => undefined,
      },
    })).toBe('web');
    expect(detectPlatform({})).toBe('unknown');
  });

  it('selects the injected adapter for each platform', async () => {
    const web = createStorage({
      platform: 'web',
      webStorage: {
        getItem: () => 'value',
        setItem: () => undefined,
        removeItem: () => undefined,
      },
    });
    expect(web.kind).toBe('web');
    expect(await web.getItem('key')).toBe('value');

    const secure = createStorage({
      platform: 'native',
      secureStore: {
        getItemAsync: async () => 'secret',
        setItemAsync: async () => undefined,
        deleteItemAsync: async () => undefined,
      },
    });
    expect(secure.kind).toBe('secure');
    expect(await secure.getItem('key')).toBe('secret');
  });
});

describe('sessions', () => {
  it('treats a malformed value as signed out', () => {
    expect(parseSession('{not json')).toBeNull();
    expect(parseSession(JSON.stringify({ accessToken: 'a' }))).toBeNull();
    expect(parseSession(JSON.stringify({ accessToken: 'a', refreshToken: 'r' })))
      .toEqual({ accessToken: 'a', refreshToken: 'r' });
  });

  it('exposes a synchronous token provider for the generated client', async () => {
    const store = createSessionStore(createMemoryStorage());
    await store.save({ accessToken: 'first', refreshToken: 'refresh' });
    const token = store.tokenProvider();
    expect(token()).toBe('first');
    await store.clear();
    expect(token()).toBeUndefined();
  });
});

describe('error contract and retry', () => {
  it('keeps only the public envelope fields', () => {
    const apiError = new ApiError(500, 'INTERNAL', 'failed to calculate route', { sql: 'secret' });
    const failure = toApiFailure(apiError);
    expect(failure.message).toBe('failed to calculate route');
    expect(toErrorEnvelope(failure)).toEqual({
      error: { code: 'INTERNAL', message: 'failed to calculate route' },
    });
    expect(JSON.stringify(toErrorEnvelope(failure))).not.toContain('secret');
  });

  it('normalizes bad credentials to one shared message for both apps', () => {
    expect(loginFailureMessage(new ApiError(401, 'UNAUTHORIZED', 'invalid credentials')))
      .toBe(INVALID_CREDENTIALS_MESSAGE);
    expect(loginFailureMessage(new ApiError(500, 'INTERNAL', 'failed to reach the service')))
      .toBe('failed to reach the service');
  });

  it('retries 5xx but never 4xx', async () => {
    expect(isRetryable(new ApiError(500, 'INTERNAL', 'outage'))).toBe(true);
    expect(isRetryable(new ApiError(422, 'VALIDATION_ERROR', 'fixable'))).toBe(false);
    let attempts = 0;
    const result = await withRetry(async () => {
      attempts += 1;
      if (attempts === 1) throw new ApiError(503, 'INTERNAL', 'outage');
      return 'ok';
    }, { maxAttempts: 3, baseDelayMs: 1, maxDelayMs: 1, delay: async () => undefined });
    expect(result).toBe('ok');
    expect(attempts).toBe(2);
  });
});

describe('websocket service', () => {
  it('builds an authenticated ws URL from an http origin', () => {
    expect(buildWsUrl('http://localhost:8080/api/v1', 'jwt'))
      .toBe('ws://localhost:8080/ws?access_token=jwt');
  });

  it('heartbeats, dispatches typed events and reconnects after a drop', () => {
    const sockets: FakeSocket[] = [];
    const timers: SocketTimers = {
      setInterval: () => 1,
      clearInterval: () => undefined,
      setTimeout: () => 2,
      clearTimeout: () => undefined,
    };
    const service = new RideSocketService({
      baseUrl: 'http://localhost:8080',
      tokenProvider: () => 'jwt',
      socketFactory: () => {
        const socket = new FakeSocket();
        sockets.push(socket);
        return socket;
      },
      timers,
    });
    const updates: string[] = [];
    service.on('ride.updated', (message) => updates.push(String(message.status)));
    service.connect();
    sockets[0]?.onopen?.();
    expect(JSON.parse(sockets[0]?.sent[0] ?? '{}')).toEqual({ type: 'ping' });

    sockets[0]?.onmessage?.({ data: JSON.stringify({ type: 'ride.updated', status: 'accepted' }) });
    // The live hub wraps payloads as `{type, data}`; both shapes must dispatch.
    sockets[0]?.onmessage?.({
      data: JSON.stringify({ type: 'ride.updated', data: { status: 'in_progress' } }),
    });
    expect(updates).toEqual(['accepted', 'in_progress']);

    // Inbound and outbound frames share the hub's envelope: a flat ride_id is
    // ignored by the Go hub, so the accept must nest it under `data`.
    expect(service.acceptRide('ride-1')).toBe(true);
    expect(JSON.parse(sockets[0]?.sent.at(-1) ?? '{}')).toEqual({
      type: 'ride.accept',
      data: { ride_id: 'ride-1' },
    });

    sockets[0]?.onclose?.({});
    expect(service.getStatus()).toBe('reconnecting');
    service.stop();
    expect(sockets[0]?.closed).toBe(true);
  });
});
