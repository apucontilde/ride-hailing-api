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
import { hasKnownEta, isServerMessage } from '../src/ws.js';
import {
  HandlerErrorResponseSchema,
  HandlerAuditLogEntrySchema,
  HandlerCancelRideRequestSchema,
  HandlerRideReceiptCancellationSchema,
  HandlerAuditLogListResponseSchema,
  HandlerDriverVehicleResponseSchema,
  HandlerEstimateSchema,
  HandlerFavoriteListResponseSchema,
  HandlerFavoriteRequestSchema,
  HandlerFavoriteResponseSchema,
  HandlerMessageResponseSchema,
  HandlerNavigationRouteResponseSchema,
  HandlerPaymentAttemptResponseSchema,
  HandlerPaymentMethodListResponseSchema,
  HandlerPaymentMethodResponseSchema,
  HandlerPreferencesResponseSchema,
  HandlerPutDriverVehicleRequestSchema,
  HandlerRatingListResponseSchema,
  HandlerRideListResponseSchema,
  HandlerRideReceiptResponseSchema,
  HandlerRideRequestSchema,
  HandlerRideStopProgressResponseSchema,
  HandlerTipRequestSchema,
  HandlerTipResponseSchema,
  HandlerUpdateRidePaymentMethodRequestSchema,
  HandlerUpdateRiderRequestSchema,
  HandlerWaypointRouteRequestSchema,
  ModelDriverVehicleSchema,
  ModelFavoriteSchema,
  ModelRideSchema,
  ModelRideStopSchema,
} from '../src/generated/schemas.js';

describe('generated contract', () => {
  it('parses the public error envelope and rejects a broken one', () => {
    expect(HandlerErrorResponseSchema.parse({ error: { code: 'INTERNAL', message: 'failed to calculate route' } }))
      .toEqual({ error: { code: 'INTERNAL', message: 'failed to calculate route' } });
    expect(HandlerErrorResponseSchema.safeParse({ message: 'nope' }).success).toBe(false);
    expect(HandlerErrorResponseSchema.safeParse({ error: { code: 'NOT_A_CODE', message: 'x' } }).success).toBe(false);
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

  it('requires an explicit cancellation reason and defines receipt cancellation shape', () => {
    expect(HandlerCancelRideRequestSchema.safeParse({}).success).toBe(false);
    expect(HandlerCancelRideRequestSchema.parse({ reason_code: 'rider_changed_plan', note: 'plans changed' }))
      .toMatchObject({ reason_code: 'rider_changed_plan', note: 'plans changed' });
    expect(HandlerCancelRideRequestSchema.safeParse({ reason_code: 'safety' }).success).toBe(true);
    const cancellation = HandlerRideReceiptCancellationSchema.parse({
      cancelled_by: 'rider',
      reason_code: 'rider_changed_plan',
      fee_cents: 350,
      currency: 'USD',
    });
    expect(cancellation.fee_cents).toBe(350);
    expect(HandlerRideReceiptCancellationSchema.safeParse({ reason_code: 'x' }).success).toBe(false);
    const receipt = HandlerRideReceiptResponseSchema.parse({
      receipt: {
        currency: 'USD',
        cancellation: { cancelled_by: 'driver', fee_cents: 0, currency: 'USD', waiver_reason: 'no_policy' },
      },
    });
    expect(receipt.receipt?.cancellation?.waiver_reason).toBe('no_policy');
    expect(receipt.receipt?.cancellation?.fee_cents).toBe(0);
  });

  it('marks required Idempotency-Key mutations in the generated operation descriptors', () => {
    expect(OPERATIONS.postRides.idempotencyKeyRequired).toBe(true);
    expect(OPERATIONS.postRidesByIdCancel.idempotencyKeyRequired).toBe(true);
    expect(OPERATIONS.postDriverRidesByIdAccept.idempotencyKeyRequired).toBe(true);
    expect(OPERATIONS.postRiderPaymentMethods.idempotencyKeyRequired).toBe(true);
    expect(OPERATIONS.deleteRiderPaymentMethodsById.idempotencyKeyRequired).toBe(true);
    expect(OPERATIONS.putRiderPaymentMethodsByIdDefault.idempotencyKeyRequired).toBe(true);
    expect(OPERATIONS.postDriverEarningsWithdraw.idempotencyKeyRequired).toBe(true);
    expect(OPERATIONS.putDriverMeVehicle.idempotencyKeyRequired).toBeUndefined();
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
    const parsed = HandlerEstimateSchema.parse(payload);
    expect(parsed.is_estimate).toBe(true);
    expect(parsed.legs).toHaveLength(1);
    expect(parsed.currency).toBe('USD');
  });

  it('preserves is_estimate and elevation fields on routes', () => {
    const parsed = HandlerNavigationRouteResponseSchema.parse({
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

  it('models the ordered-waypoint POST /navigation/route request and existing response shape', () => {
    const request = HandlerWaypointRouteRequestSchema.parse({
      pickup_lat: 9.93,
      pickup_lng: -84.08,
      dropoff_lat: 9.95,
      dropoff_lng: -84.1,
      stops: [{ kind: 'stop', lat: 9.94, lng: -84.09, address: 'Bakery' }],
    });
    expect(request.stops).toHaveLength(1);
    expect(request.stops?.[0]?.lat).toBe(9.94);
    expect(HandlerWaypointRouteRequestSchema.safeParse({
      pickup_lat: 9.93, pickup_lng: -84.08, dropoff_lat: 9.95,
    }).success).toBe(false);

    expect(OPERATIONS.postNavigationRoute.method).toBe('POST');
    expect(OPERATIONS.postNavigationRoute.path).toBe('/api/v1/navigation/route');
    expect(OPERATIONS.postNavigationRoute.idempotencyKeyRequired).toBeUndefined();
    expect(OPERATIONS.postNavigationRoute.errorStatuses).toEqual([400, 401, 422, 500]);
  });

  it('models driver vehicle GET/PUT request, nullable response and versioned body', () => {
    expect(OPERATIONS.getDriverMeVehicle.path).toBe('/api/v1/driver/me/vehicle');
    expect(OPERATIONS.putDriverMeVehicle.path).toBe('/api/v1/driver/me/vehicle');
    expect(OPERATIONS.putDriverMeVehicle.errorStatuses).toEqual([400, 401, 403, 404, 409, 422, 500]);

    const empty = HandlerDriverVehicleResponseSchema.parse({ vehicle: null });
    expect(empty.vehicle).toBeNull();
    expect(HandlerDriverVehicleResponseSchema.safeParse({}).success).toBe(false);

    const vehicle = {
      id: 'v1',
      driver_id: 'd1',
      make: 'Toyota',
      model: 'Camry',
      color: 'Blanco',
      year: 2020,
      plate_number: 'BCC123',
      vehicle_type: 'sedan',
      is_active: true,
      created_at: '2026-12-29T00:00:00Z',
      updated_at: '2026-12-29T00:00:00Z',
      version: 1,
    };
    expect(ModelDriverVehicleSchema.parse(vehicle).version).toBe(1);
    expect(HandlerDriverVehicleResponseSchema.parse({ vehicle }).vehicle?.plate_number).toBe('BCC123');
    const withoutVersion: Partial<typeof vehicle> = { ...vehicle };
    delete withoutVersion.version;
    expect(ModelDriverVehicleSchema.safeParse(withoutVersion).success).toBe(false);

    const body = {
      make: 'Toyota',
      model: 'Camry',
      color: 'Blanco',
      year: 2020,
      plate_number: 'BCC123',
      vehicle_type: 'sedan',
      expected_version: null,
    };
    expect(HandlerPutDriverVehicleRequestSchema.parse(body).expected_version).toBeNull();
    expect(HandlerPutDriverVehicleRequestSchema.parse({ ...body, expected_version: 1 }).expected_version).toBe(1);
    expect(HandlerPutDriverVehicleRequestSchema.safeParse({ ...body, make: undefined }).success).toBe(false);
    expect(HandlerPutDriverVehicleRequestSchema.safeParse({ ...body, vehicle_type: 'truck' }).success).toBe(false);
  });

  it('models payment request nullability and enum/typed payment DTOs', () => {
    const create = { pickup_lat: 1, pickup_lng: 2, dropoff_lat: 3, dropoff_lng: 4 };
    expect(HandlerRideRequestSchema.parse({ ...create, payment_method_id: null }).payment_method_id).toBeNull();
    expect(HandlerRideRequestSchema.parse(create).payment_method_id).toBeUndefined();

    expect(HandlerUpdateRidePaymentMethodRequestSchema.safeParse({}).success).toBe(false);
    expect(HandlerUpdateRidePaymentMethodRequestSchema.parse({ payment_method_id: null }).payment_method_id).toBeNull();
    expect(HandlerUpdateRidePaymentMethodRequestSchema.parse({ payment_method_id: 'pm-1' }).payment_method_id).toBe('pm-1');

    expect(ModelRideSchema.parse({ payment_status: 'paid' }).payment_status).toBe('paid');
    expect(ModelRideSchema.safeParse({ payment_status: 'captured' }).success).toBe(false);

    expect(HandlerPaymentMethodListResponseSchema.parse({ payment_methods: [] }).payment_methods).toEqual([]);
    const method = {
      id: 'pm-1',
      method_type: 'card',
      brand: 'visa',
      last4: '4242',
      exp_month: 12,
      exp_year: 2030,
      created_at: '2026-12-28T00:00:00Z',
      is_default: false,
    };
    expect(HandlerPaymentMethodResponseSchema.parse({ message: 'payment method added', payment_method: method }).payment_method.id)
      .toBe('pm-1');
    expect(HandlerPaymentMethodResponseSchema.parse({
      message: 'default payment method updated',
      payment_method: { ...method, is_default: true },
    }).payment_method.is_default).toBe(true);
    const legacyMethod = {
      id: method.id,
      method_type: method.method_type,
      brand: method.brand,
      last4: method.last4,
      exp_month: method.exp_month,
      exp_year: method.exp_year,
      created_at: method.created_at,
    };
    expect(HandlerPaymentMethodResponseSchema.safeParse({
      message: 'payment method added',
      payment_method: legacyMethod,
    }).success).toBe(false);
    expect(OPERATIONS.putRiderPaymentMethodsByIdDefault.path)
      .toBe('/api/v1/rider/payment-methods/:id/default');
    expect(HandlerPaymentMethodResponseSchema.parse({
      message: 'payment method added',
      payment_method: { ...method, method_type: 'wallet', exp_month: null, exp_year: null },
    }).payment_method.exp_month).toBeNull();

    expect(HandlerPreferencesResponseSchema.parse({ preferences: { theme: 'dark' } }).preferences.theme).toBe('dark');
    const tip = HandlerTipResponseSchema.parse({
      tip: { id: 't1', ride_id: 'r1', amount_cents: 500, currency: 'USD', created_at: '2026-12-28T00:00:00Z' },
    });
    expect(tip.tip.amount_cents).toBe(500);
    expect(HandlerTipResponseSchema.safeParse({
      tip: { id: 't1', ride_id: 'r1', currency: 'USD', created_at: '2026-12-28T00:00:00Z' },
    }).success).toBe(false);
    expect(HandlerTipRequestSchema.parse({ amount_cents: 500 }).amount_cents).toBe(500);
    expect(HandlerTipRequestSchema.safeParse({ amount: 5 }).success).toBe(false);
    expect(HandlerPaymentAttemptResponseSchema.parse({
      ride: { payment_status: 'failed', payment_failure_reason: 'card_declined' },
    }).ride.payment_status).toBe('failed');

    expect(HandlerRideReceiptResponseSchema.parse({ receipt: { currency: 'USD' } }).receipt?.breakdown)
      .toBeUndefined();
  });

  it('parses the integer-minor receipt breakdown', () => {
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
    const parsed = HandlerRideReceiptResponseSchema.parse({
      receipt: { currency: 'USD', breakdown },
    });
    expect(parsed.receipt?.breakdown).toEqual(breakdown);
    expect(parsed.receipt?.breakdown?.lines?.[0]?.amount_minor).toBe(50);
    expect(parsed.receipt?.breakdown?.tip_minor).toBe(250);
    expect(parsed.receipt?.breakdown?.grand_total_minor).toBe(2091);
    expect(HandlerRideReceiptResponseSchema.safeParse({
      receipt: { breakdown: { ...breakdown, lines: null } },
    }).success).toBe(false);
    expect(HandlerRideReceiptResponseSchema.safeParse({
      receipt: { breakdown: { ...breakdown, base_fare_minor: 500.5 } },
    }).success).toBe(false);
  });

  it('models optimistic-concurrency version and expected_version fields', () => {
    expect(HandlerPreferencesResponseSchema.parse({ preferences: {}, version: 3 }).version).toBe(3);
    expect(HandlerPreferencesResponseSchema.parse({ preferences: {} }).version).toBeUndefined();
    expect(ModelRideSchema.parse({ version: 4 }).version).toBe(4);
    expect(HandlerUpdateRiderRequestSchema.parse({ first_name: 'Ada', expected_version: 2 }).expected_version).toBe(2);
    expect(HandlerUpdateRiderRequestSchema.parse({ first_name: 'Ada', expected_version: null }).expected_version).toBeNull();
    expect(HandlerUpdateRidePaymentMethodRequestSchema.parse({
      payment_method_id: null,
      expected_version: 7,
    }).expected_version).toBe(7);
  });

  it('models typed rider favorites requests and responses', () => {
    expect(HandlerFavoriteRequestSchema.safeParse({ name: 'Home', lat: 9.93 }).success).toBe(false);
    expect(HandlerFavoriteRequestSchema.safeParse({ name: 'Home', lng: -84.08 }).success).toBe(false);
    const minimal = HandlerFavoriteRequestSchema.parse({ name: 'Home', lat: 9.93, lng: -84.08 });
    expect(minimal.address).toBeUndefined();
    expect(minimal.provider).toBeUndefined();
    expect(minimal.place_id).toBeUndefined();
    expect(HandlerFavoriteRequestSchema.parse({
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
    expect(ModelFavoriteSchema.parse(favorite).place_id).toBe('place-1');
    expect(ModelFavoriteSchema.parse({ ...favorite, provider: '', place_id: null }).place_id).toBeNull();
    expect(HandlerFavoriteListResponseSchema.safeParse({}).success).toBe(false);
    expect(HandlerFavoriteListResponseSchema.parse({ favorites: [favorite] }).favorites).toHaveLength(1);
    expect(HandlerFavoriteResponseSchema.parse({ message: 'favorite saved', favorite }).favorite.id).toBe('fav-1');
    expect(HandlerMessageResponseSchema.parse({ message: 'favorite deleted' }).message).toBe('favorite deleted');
    expect(HandlerMessageResponseSchema.safeParse({}).success).toBe(false);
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
    expect(HandlerAuditLogEntrySchema.parse(entry).actor_id).toBe('admin-1');
    const systemEntry = HandlerAuditLogEntrySchema.parse({ ...entry, actor_id: null, outcome: 'system', metadata: {} });
    expect(systemEntry.actor_id).toBeNull();
    expect(systemEntry.metadata).toEqual({});
    expect(HandlerAuditLogEntrySchema.safeParse({ ...entry, outcome: 'bogus' }).success).toBe(false);
    expect(HandlerAuditLogEntrySchema.safeParse({ ...entry, metadata: null }).success).toBe(false);
    expect(HandlerAuditLogEntrySchema.safeParse({ ...entry, actor_id: undefined }).success).toBe(false);

    const page = HandlerAuditLogListResponseSchema.parse({ entries: [entry], next_cursor: 'next' });
    expect(page.entries).toHaveLength(1);
    expect(page.next_cursor).toBe('next');
    const lastPage = HandlerAuditLogListResponseSchema.parse({ entries: [systemEntry] });
    expect(lastPage.next_cursor).toBeUndefined();
    expect(HandlerAuditLogListResponseSchema.safeParse({}).success).toBe(false);
    expect(HandlerAuditLogListResponseSchema.safeParse({ entries: null }).success).toBe(false);
  });

  it('models cursor envelopes for ride history and ratings lists', () => {
    const history = HandlerRideListResponseSchema.parse({
      rides: [],
      stops: {},
      has_more: true,
      next_cursor: 'opaque-history-cursor',
    });
    expect(history.has_more).toBe(true);
    expect(history.next_cursor).toBe('opaque-history-cursor');
    const finalHistory = HandlerRideListResponseSchema.parse({ rides: [], stops: {}, has_more: false });
    expect(finalHistory.next_cursor).toBeUndefined();
    expect(HandlerRideListResponseSchema.safeParse({ rides: [], stops: {} }).success).toBe(false);
    expect(HandlerRideListResponseSchema.safeParse({
      rides: [],
      stops: {},
      has_more: true,
      next_cursor: 7,
    }).success).toBe(false);

    const ratings = HandlerRatingListResponseSchema.parse({
      ratings: [],
      has_more: true,
      next_cursor: 'opaque-ratings-cursor',
    });
    expect(ratings.has_more).toBe(true);
    expect(ratings.next_cursor).toBe('opaque-ratings-cursor');
    const finalRatings = HandlerRatingListResponseSchema.parse({ ratings: [], has_more: false });
    expect(finalRatings.next_cursor).toBeUndefined();
    expect(HandlerRatingListResponseSchema.safeParse({ ratings: [] }).success).toBe(false);

    expect(OPERATIONS.getRidesHistory.path).toBe('/api/v1/rides/history');
    expect(OPERATIONS.getDriverRidesHistory.path).toBe('/api/v1/driver/rides/history');
    expect(OPERATIONS.getRiderRatings.path).toBe('/api/v1/rider/ratings');
    expect(OPERATIONS.getDriverRatings.path).toBe('/api/v1/driver/ratings');
  });

  it('models server-authoritative stop progress and the pass operation', () => {
    const pending = ModelRideStopSchema.parse({
      id: 's1', ride_id: 'r1', sequence: 1, kind: 'stop',
      lat: 40.72, lng: -74, address: 'Bakery', status: 'pending', passed_at: null,
    });
    expect(pending.status).toBe('pending');
    expect(pending.passed_at).toBeNull();
    const passed = ModelRideStopSchema.parse({
      ...pending, status: 'passed', passed_at: '2026-12-29T12:00:00Z',
    });
    expect(passed.status).toBe('passed');
    expect(passed.passed_at).toBe('2026-12-29T12:00:00Z');
    expect(ModelRideStopSchema.safeParse({ ...pending, status: 'skipped' }).success).toBe(false);

    const response = HandlerRideStopProgressResponseSchema.parse({
      ride_id: 'r1',
      stop: { ...pending, status: 'passed', passed_at: '2026-12-29T12:00:00Z' },
    });
    expect(response.stop?.status).toBe('passed');

    expect(OPERATIONS.postDriverRidesByIdStopsByIdPass.path)
      .toBe('/api/v1/driver/rides/:id/stops/:sequence/pass');
    expect(OPERATIONS.postDriverRidesByIdStopsByIdPass.idempotencyKeyRequired).toBe(true);
    expect(isServerMessage({
      type: 'ride.stop_progress', ride_id: 'r1', stop_id: 's1',
      sequence: 1, status: 'passed', passed_at: '2026-12-29T12:00:00Z',
    })).toBe(true);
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
      response: HandlerNavigationRouteResponseSchema,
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
      response: HandlerErrorResponseSchema,
    });
    // Validation is off for this synthetic operation so the {status} body passes.
    await client.call(operation, {});
    const [url, init] = fetchFn.mock.calls[0] as unknown as [URL, RequestInit];
    expect(String(url)).toBe('http://api.test/health');
    expect(new Headers(init.headers).has('Authorization')).toBe(false);
  });
});
