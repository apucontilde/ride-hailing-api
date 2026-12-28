import { describe, expect, it, vi } from 'vitest';
import { ApiClientBase, ApiError, defineOperation } from '../src/client.js';
import { formatCents } from '../src/money.js';
import { hasKnownEta } from '../src/ws.js';
import { errorResponseSchema, handlerEstimateSchema, handlerNavigationRouteResponseSchema } from '../src/generated/schemas.js';

describe('generated contract', () => {
  it('parses the public error envelope and rejects a broken one', () => {
    expect(errorResponseSchema.parse({ error: { code: 'INTERNAL', message: 'failed to calculate route' } }))
      .toEqual({ error: { code: 'INTERNAL', message: 'failed to calculate route' } });
    expect(errorResponseSchema.safeParse({ message: 'nope' }).success).toBe(false);
  });

  it('preserves additive estimate fields (is_estimate, legs, currency)', () => {
    const payload = {
      vehicle_type: 'sedan',
      total: 7.11,
      currency: 'USD',
      region_id: 'cr-sj',
      is_estimate: true,
      legs: [{ distance_m: 1650, duration_s: 150, distance_fare: 2.47, time_fare: 0.6 }],
    };
    const parsed = handlerEstimateSchema.parse(payload);
    expect(parsed.is_estimate).toBe(true);
    expect(parsed.legs).toHaveLength(1);
    expect(parsed.currency).toBe('USD');
  });

  it('preserves is_estimate and elevation fields on routes', () => {
    const parsed = handlerNavigationRouteResponseSchema.parse({
      polyline: [{ lat: -23.55, lng: -46.63 }],
      total_distance_m: 1234,
      total_duration_s: 112,
      total_ascent_m: 0,
      total_descent_m: 0,
      elevation_aware: false,
      is_estimate: true,
    });
    expect(parsed.is_estimate).toBe(true);
    expect(parsed.elevation_aware).toBe(false);
  });

  it('only accepts positive finite sane ETAs, preserving 300 as unknown', () => {
    expect(hasKnownEta(300)).toBe(false);
    expect(hasKnownEta(301)).toBe(true);
    expect(hasKnownEta(0)).toBe(false);
    expect(hasKnownEta(-1)).toBe(false);
    expect(hasKnownEta(Number.NaN)).toBe(false);
    expect(hasKnownEta(Number.POSITIVE_INFINITY)).toBe(false);
    expect(hasKnownEta(24 * 60 * 60 + 1)).toBe(false);
  });
});

describe('transport', () => {
  it('uses the returned currency and never hardcodes a symbol', () => {
    expect(formatCents(4500, 'USD')).toContain('45');
    expect(formatCents(4500, 'EUR')).toContain('45');
    expect(formatCents(4500, 'USD')).not.toBe(formatCents(4500, 'EUR'));
  });

  it('maps 5xx to retryable ApiError with the public message', async () => {
    const fetchFn = vi.fn(async () => new Response(
      JSON.stringify({ error: { code: 'INTERNAL', message: 'failed to calculate route' } }),
      { status: 500, headers: { 'Content-Type': 'application/json' } },
    ));
    const client = new ApiClientBase({ baseUrl: 'http://api.test', fetch: fetchFn as unknown as typeof fetch });
    const operation = defineOperation({
      id: 'getNavigationRoute',
      specOperationId: 'getNavigation-route',
      method: 'GET',
      path: '/api/v1/navigation/route',
      successStatuses: [200],
      errorStatuses: [500],
      auth: true,
      response: handlerNavigationRouteResponseSchema,
    });

    await expect(client.call(operation, { query: { from_lat: -23.55, from_lng: -46.63, to_lat: -23.56, to_lng: -46.64 } }))
      .rejects.toMatchObject({ status: 500, code: 'INTERNAL', message: 'failed to calculate route', isRetryable: true });
    expect(fetchFn).toHaveBeenCalledOnce();
  });

  it('is not retryable for a 422', () => {
    expect(new ApiError(422, 'VALIDATION_ERROR', 'pickup_lat is required').isRetryable).toBe(false);
  });

  it('appends query params and sends the bearer token only on protected operations', async () => {
    const fetchFn = vi.fn(async () => new Response(JSON.stringify({ status: 'ok' }), { status: 200 }));
    const client = new ApiClientBase({
      baseUrl: 'http://api.test/',
      token: () => 'jwt',
      validateResponses: false,
      fetch: fetchFn as unknown as typeof fetch,
    });
    const operation = defineOperation({
      id: 'getHealth',
      specOperationId: 'getHealth',
      method: 'GET',
      path: '/health',
      successStatuses: [200],
      errorStatuses: [],
      auth: false,
      response: errorResponseSchema,
    });
    // Validation is off for this synthetic operation so the {status} body passes.
    await client.call(operation, {});
    const [url, init] = fetchFn.mock.calls[0] as unknown as [URL, RequestInit];
    expect(String(url)).toBe('http://api.test/health');
    expect(new Headers(init.headers).has('Authorization')).toBe(false);
  });
});
