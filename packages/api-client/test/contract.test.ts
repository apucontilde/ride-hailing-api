import { describe, expect, it, vi } from 'vitest';
import { ApiClientBase, ApiError, defineOperation } from '../src/client.js';
import {
  ERROR_REGISTRY,
  ERROR_REGISTRY_VERSION,
  isRegisteredErrorCode,
  isRetryableErrorCode,
} from '../src/generated/errors.js';
import { OPERATIONS } from '../src/generated/operations.js';
import { formatCents } from '../src/money.js';
import { hasKnownEta } from '../src/ws.js';
import {
  errorResponseSchema,
  handlerAuditLogEntrySchema,
  handlerCancelRideRequestSchema,
  handlerRideReceiptCancellationSchema,
  handlerAuditLogListResponseSchema,
  handlerEstimateSchema,
  handlerFavoriteListResponseSchema,
  handlerFavoriteRequestSchema,
  handlerFavoriteResponseSchema,
  handlerMessageResponseSchema,
  handlerNavigationRouteResponseSchema,
  handlerPaymentAttemptResponseSchema,
  handlerPaymentMethodListResponseSchema,
  handlerPaymentMethodResponseSchema,
  handlerPreferencesResponseSchema,
  handlerRideReceiptResponseSchema,
  handlerRideRequestSchema,
  handlerTipResponseSchema,
  handlerUpdateRidePaymentMethodRequestSchema,
  handlerUpdateRiderRequestSchema,
  modelFavoriteSchema,
  modelRideSchema,
} from '../src/generated/schemas.js';

describe('generated contract', () => {
  it('parses the public error envelope and rejects a broken one', () => {
    expect(errorResponseSchema.parse({ error: { code: 'INTERNAL', message: 'failed to calculate route' } }))
      .toEqual({ error: { code: 'INTERNAL', message: 'failed to calculate route' } });
    expect(errorResponseSchema.safeParse({ message: 'nope' }).success).toBe(false);
    expect(errorResponseSchema.safeParse({ error: { code: 'NOT_A_CODE', message: 'x' } }).success).toBe(false);
  });

  it('exposes the versioned error registry shared with Go/OpenAPI', () => {
    expect(ERROR_REGISTRY_VERSION).toBe('1.0');
    for (const code of ['BAD_REQUEST', 'VALIDATION_ERROR', 'UNAUTHORIZED', 'FORBIDDEN', 'NOT_FOUND', 'CONFLICT', 'IDEMPOTENCY_KEY_REUSED', 'RATE_LIMITED', 'RATE_LIMIT_UNAVAILABLE', 'PAYMENT_UNAVAILABLE', 'INTERNAL']) {
      expect(isRegisteredErrorCode(code)).toBe(true);
      expect(ERROR_REGISTRY[code as keyof typeof ERROR_REGISTRY].httpStatus).toBeGreaterThanOrEqual(400);
    }
    expect(isRegisteredErrorCode('NOT_A_CODE')).toBe(false);
    expect(ERROR_REGISTRY.PAYMENT_UNAVAILABLE.retryable).toBe(false);
    expect(ERROR_REGISTRY.INTERNAL.retryable).toBe(true);
    expect(ERROR_REGISTRY.RATE_LIMITED.retryable).toBe(true);
    expect(isRetryableErrorCode('PAYMENT_UNAVAILABLE')).toBe(false);
    expect(isRetryableErrorCode('NOT_A_CODE')).toBeUndefined();
  });

  it('defines optional cancellation request and receipt cancellation shapes', () => {
    expect(handlerCancelRideRequestSchema.parse({})).toEqual({});
    expect(handlerCancelRideRequestSchema.parse({ reason_code: 'rider_changed_plan', note: 'plans changed' }).note).toBe('plans changed');
    expect(handlerCancelRideRequestSchema.parse({ reason_code: 'safety', detail: 'alias' }).detail).toBe('alias');
    const cancellation = handlerRideReceiptCancellationSchema.parse({
      cancelled_by: 'rider',
      reason_code: 'rider_changed_plan',
      fee_cents: 350,
      currency: 'USD',
    });
    expect(cancellation.fee_cents).toBe(350);
    expect(handlerRideReceiptCancellationSchema.safeParse({ reason_code: 'x' }).success).toBe(false);
    const receipt = handlerRideReceiptResponseSchema.parse({
      receipt: { total: 12.5, cancellation: { cancelled_by: 'driver', fee_cents: 0, currency: 'USD', waiver_reason: 'no_policy' } },
    });
    expect(receipt.receipt?.cancellation?.waiver_reason).toBe('no_policy');
  });

  it('marks required Idempotency-Key mutations in the generated operation descriptors', () => {
    expect(OPERATIONS.postRides.idempotencyKeyRequired).toBe(true);
    expect(OPERATIONS.postRidesByIdCancel.idempotencyKeyRequired).toBe(true);
    expect(OPERATIONS.postDriverRidesByIdAccept.idempotencyKeyRequired).toBe(true);
    expect(OPERATIONS.postRiderPaymentMethods.idempotencyKeyRequired).toBe(true);
    expect(OPERATIONS.deleteRiderPaymentMethodsById.idempotencyKeyRequired).toBe(true);
    expect(OPERATIONS.postDriverEarningsWithdraw.idempotencyKeyRequired).toBe(true);
    expect(OPERATIONS.postPromotionsApply.idempotencyKeyRequired).toBeUndefined();
    expect(OPERATIONS.getRidesHistory.idempotencyKeyRequired).toBeUndefined();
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

  it('models payment request nullability and enum/typed payment DTOs', () => {
    const create = { pickup_lat: 1, pickup_lng: 2, dropoff_lat: 3, dropoff_lng: 4 };
    expect(handlerRideRequestSchema.parse({ ...create, payment_method_id: null }).payment_method_id).toBeNull();
    expect(handlerRideRequestSchema.parse(create).payment_method_id).toBeUndefined();

    expect(handlerUpdateRidePaymentMethodRequestSchema.safeParse({}).success).toBe(false);
    expect(handlerUpdateRidePaymentMethodRequestSchema.parse({ payment_method_id: null }).payment_method_id).toBeNull();
    expect(handlerUpdateRidePaymentMethodRequestSchema.parse({ payment_method_id: 'pm-1' }).payment_method_id).toBe('pm-1');

    expect(modelRideSchema.parse({ payment_status: 'paid' }).payment_status).toBe('paid');
    expect(modelRideSchema.safeParse({ payment_status: 'captured' }).success).toBe(false);

    expect(handlerPaymentMethodListResponseSchema.parse({ payment_methods: [] }).payment_methods).toEqual([]);
    const method = {
      id: 'pm-1',
      method_type: 'card',
      brand: 'visa',
      last4: '4242',
      exp_month: 12,
      exp_year: 2030,
      created_at: '2026-12-28T00:00:00Z',
    };
    expect(handlerPaymentMethodResponseSchema.parse({ message: 'payment method added', payment_method: method }).payment_method.id)
      .toBe('pm-1');
    expect(handlerPaymentMethodResponseSchema.parse({
      message: 'payment method added',
      payment_method: { ...method, method_type: 'wallet', exp_month: null, exp_year: null },
    }).payment_method.exp_month).toBeNull();

    expect(handlerPreferencesResponseSchema.parse({ preferences: { theme: 'dark' } }).preferences.theme).toBe('dark');
    expect(handlerTipResponseSchema.parse({
      tip: { id: 't1', ride_id: 'r1', amount: 5, currency: 'USD', created_at: '2026-12-28T00:00:00Z' },
    }).tip.amount).toBe(5);
    expect(handlerPaymentAttemptResponseSchema.parse({
      ride: { payment_status: 'failed', payment_failure_reason: 'card_declined' },
    }).ride.payment_status).toBe('failed');

    expect(handlerRideReceiptResponseSchema.parse({ receipt: { total: 12.5, tip_amount: 5 } }).receipt.tip_amount).toBe(5);
    expect(handlerRideReceiptResponseSchema.parse({ receipt: { total: 12.5 } }).receipt.tip_amount).toBeUndefined();
  });

  it('parses the additive integer-minor receipt breakdown', () => {
    const breakdown = {
      currency: 'USD',
      minor_unit_exponent: 2,
      base_fare_minor: 500,
      distance_fare_minor: 750,
      time_fare_minor: 378,
      subtotal_minor: 1628,
      tax_minor: 163,
      tax_added_minor: 163,
      tax_included_minor: 0,
      fees_minor: 50,
      discount_minor: 0,
      total_minor: 1841,
      tip_minor: 250,
      grand_total_minor: 2091,
      lines: [
        {
          rule_id: 'r-fee',
          code: 'platform_fee',
          name: 'Platform',
          kind: 'fee',
          jurisdiction: 'CR',
          currency: 'USD',
          rate_type: 'fixed_minor',
          rate_bps: 0,
          fixed_minor: 50,
          taxable_base: 'subtotal',
          inclusive: false,
          rounding_mode: 'half_up',
          amount_minor: 50,
        },
      ],
    };
    const parsed = handlerRideReceiptResponseSchema.parse({
      receipt: { total: 18.41, currency: 'USD', breakdown },
    });
    expect(parsed.receipt?.breakdown).toEqual(breakdown);
    expect(parsed.receipt?.breakdown?.lines?.[0]?.amount_minor).toBe(50);
    expect(handlerRideReceiptResponseSchema.safeParse({
      receipt: { breakdown: { ...breakdown, lines: null } },
    }).success).toBe(false);
  });

  it('models optimistic-concurrency version and expected_version fields', () => {
    expect(handlerPreferencesResponseSchema.parse({ preferences: {}, version: 3 }).version).toBe(3);
    expect(handlerPreferencesResponseSchema.parse({ preferences: {} }).version).toBeUndefined();
    expect(modelRideSchema.parse({ version: 4 }).version).toBe(4);
    expect(handlerUpdateRiderRequestSchema.parse({ first_name: 'Ada', expected_version: 2 }).expected_version).toBe(2);
    expect(handlerUpdateRiderRequestSchema.parse({ first_name: 'Ada', expected_version: null }).expected_version).toBeNull();
    expect(handlerUpdateRidePaymentMethodRequestSchema.parse({
      payment_method_id: null,
      expected_version: 7,
    }).expected_version).toBe(7);
  });

  it('models typed rider favorites requests and responses', () => {
    expect(handlerFavoriteRequestSchema.safeParse({ name: 'Home', lat: 9.93 }).success).toBe(false);
    expect(handlerFavoriteRequestSchema.safeParse({ name: 'Home', lng: -84.08 }).success).toBe(false);
    const minimal = handlerFavoriteRequestSchema.parse({ name: 'Home', lat: 9.93, lng: -84.08 });
    expect(minimal.address).toBeUndefined();
    expect(minimal.provider).toBeUndefined();
    expect(minimal.place_id).toBeUndefined();
    expect(handlerFavoriteRequestSchema.parse({
      name: 'Home',
      address: '1 Main St',
      lat: 9.93,
      lng: -84.08,
      provider: 'google',
      place_id: null,
    }).place_id).toBeNull();

    const favorite = {
      id: 'fav-1',
      name: 'Home',
      lat: 9.93,
      lng: -84.08,
      address: '1 Main St',
      provider: 'google',
      place_id: 'place-1',
      created_at: '2026-12-28T00:00:00Z',
      updated_at: '2026-12-28T00:00:00Z',
    };
    expect(modelFavoriteSchema.parse(favorite).place_id).toBe('place-1');
    expect(modelFavoriteSchema.parse({ ...favorite, provider: '', place_id: null }).place_id).toBeNull();
    expect(handlerFavoriteListResponseSchema.safeParse({}).success).toBe(false);
    expect(handlerFavoriteListResponseSchema.parse({ favorites: [favorite] }).favorites).toHaveLength(1);
    expect(handlerFavoriteResponseSchema.parse({ message: 'favorite saved', favorite }).favorite.id).toBe('fav-1');
    expect(handlerMessageResponseSchema.parse({ message: 'favorite deleted' }).message).toBe('favorite deleted');
    expect(handlerMessageResponseSchema.safeParse({}).success).toBe(false);
  });

  it('models admin audit-log entries, nullable actor_id, sanitized metadata and cursor envelope', () => {
    const entry = {
      id: 'log-1',
      actor_id: 'admin-1',
      actor_role: 'admin',
      actor_scope: 'audit:read',
      action: 'payment.refund.create',
      resource_type: 'payment',
      resource_id: 'pay-1',
      request_id: 'req-1',
      outcome: 'success',
      metadata: { amount_cents: 100 },
      created_at: '2026-12-28T00:00:00Z',
    };
    expect(handlerAuditLogEntrySchema.parse(entry).actor_id).toBe('admin-1');
    const systemEntry = handlerAuditLogEntrySchema.parse({ ...entry, actor_id: null, outcome: 'system', metadata: {} });
    expect(systemEntry.actor_id).toBeNull();
    expect(systemEntry.metadata).toEqual({});
    expect(handlerAuditLogEntrySchema.safeParse({ ...entry, outcome: 'bogus' }).success).toBe(false);
    expect(handlerAuditLogEntrySchema.safeParse({ ...entry, metadata: null }).success).toBe(false);
    expect(handlerAuditLogEntrySchema.safeParse({ ...entry, actor_id: undefined }).success).toBe(false);

    const page = handlerAuditLogListResponseSchema.parse({ entries: [entry], next_cursor: 'next' });
    expect(page.entries).toHaveLength(1);
    expect(page.next_cursor).toBe('next');
    const lastPage = handlerAuditLogListResponseSchema.parse({ entries: [systemEntry] });
    expect(lastPage.next_cursor).toBeUndefined();
    expect(handlerAuditLogListResponseSchema.safeParse({}).success).toBe(false);
    expect(handlerAuditLogListResponseSchema.safeParse({ entries: null }).success).toBe(false);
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

  it('drives retryability from the generated error registry', () => {
    expect(new ApiError(503, 'PAYMENT_UNAVAILABLE', 'payment processing is unavailable').isRetryable).toBe(false);
    expect(new ApiError(503, 'INTERNAL', 'failed to retry payment').isRetryable).toBe(true);
    expect(new ApiError(503, 'RATE_LIMIT_UNAVAILABLE', 'rate limiter temporarily unavailable').isRetryable).toBe(true);
    expect(new ApiError(429, 'RATE_LIMITED', 'too many requests').isRetryable).toBe(true);
    expect(new ApiError(409, 'IDEMPOTENCY_KEY_REUSED', 'idempotency key was already used').isRetryable).toBe(false);
    // Unregistered future codes keep the historical status-based fallback.
    expect(new ApiError(503, 'FUTURE_UNAVAILABLE', 'x').isRetryable).toBe(true);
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
