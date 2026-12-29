// Scenario logic shared by MSW handlers and Playwright route interception.
// Keeping it framework-free means a Playwright flow and a unit test exercise
// exactly the same deterministic responses.
import type { ModelRide } from '@ride-hailing/api-client';
import {
  ACCESS_TOKEN,
  COORDS,
  RIDE_ID,
  TIME,
  acceptedRide,
  deviceResponse,
  driverLocation,
  driver,
  driverResponse,  driverRiderInfoResponse,
  earningsSummary,
  errorEnvelope,
  estimateOutageError,
  estimatedRoutePriceResponse,
  etaResponse,
  geocodeResponse,
  heatmapResponse,
  loginResponse,
  nearbyDrivers,
  noDriverRide,
  pendingRide,
  placesResponse,
  priceResponse,
  promotionApplyResponse,
  promotionsResponse,
  queueResponse,
  ratingListResponse,
  receiptResponse,
  registerResponse,
  riderProfileResponse,
  riderResponse,
  rideListResponse,
  rideWithStops,
  roadRoute,
  routeOutageError,
  stubMessage,
  stubResponse,
  straightLineRoute,
  stops,
  tokenPair,
  unknownEtaResponse,
  unauthorizedError,
  validationError,
  withdrawalResponse,
} from '../fixtures/index.js';
import { API_ORIGIN, FARE_CURRENCY } from '../fixtures/index.js';

export type ScenarioName =
  | 'happy'
  | 'estimate-route'
  | 'unknown-eta'
  | 'outage'
  | 'validation'
  | 'no-driver'
  | 'offer-expired'
  | 'unauthorized';

export const SCENARIOS: readonly ScenarioName[] = [
  'happy', 'estimate-route', 'unknown-eta', 'outage', 'validation', 'no-driver', 'offer-expired', 'unauthorized',
];

export interface MockOptions {
  scenario?: ScenarioName;
  /** Token accepted by the mock when a protected endpoint is called. */
  token?: string;
  /** Return 500 for every route not implemented below (default: true). */
  strict?: boolean;
  latencyMs?: number;
  /** Expose features.promotions.enabled=true from GET /api/v1/version. */
  promotionsEnabled?: boolean;
}

export interface MockState {
  ride: ModelRide | null;
  driverLocation: { lat: number; lng: number };
  driverOnline: boolean;
  driverStatus: 'online' | 'offline';
  driverVersion: number;
  requestCount: number;
}

export interface MockRequest {
  method: string;
  url: string;
  headers: Record<string, string> | Headers;
  body?: unknown;
}

export interface MockResponse {
  status: number;
  body: unknown;
  headers?: Record<string, string>;
}

export function createMockState(scenario: ScenarioName = 'happy'): MockState {
  // State starts identical in every scenario; the scenario shapes responses in
  // resolveApiRequest. The argument is kept so both mock entry points share one
  // state-construction signature.
  void scenario;
  return {
    ride: null,
    driverLocation: { lat: COORDS.pickup.lat, lng: COORDS.pickup.lng },
    driverOnline: false,
    driverStatus: 'online',
    driverVersion: 1,
    requestCount: 0,
  };
}

function headerValue(headers: MockRequest['headers'], name: string): string | undefined {
  if (typeof Headers !== 'undefined' && headers instanceof Headers) return headers.get(name) ?? undefined;
  const entry = Object.entries(headers as Record<string, string>).find(([key]) => key.toLowerCase() === name.toLowerCase());
  return entry?.[1];
}

function matchRoute(method: string, path: string, pattern: string): Record<string, string> | null {
  const [expectedMethod, expectedPath] = pattern.split(' ');
  if (expectedMethod !== method || !expectedPath) return null;
  const expected = expectedPath.split('/').filter(Boolean);
  const actual = path.split('/').filter(Boolean);
  if (expected.length !== actual.length) return null;
  const params: Record<string, string> = {};
  for (let index = 0; index < expected.length; index += 1) {
    const piece = expected[index] ?? '';
    const segment = actual[index] ?? '';
    if (piece.startsWith(':')) params[piece.slice(1)] = decodeURIComponent(segment);
    else if (piece !== segment) return null;
  }
  return params;
}

function bodyObject(body: unknown): Record<string, unknown> {
  return body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : {};
}

function haversineMeters(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const toRad = (degrees: number) => degrees * Math.PI / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 6_371_000 * 2 * Math.asin(Math.min(1, Math.sqrt(h)));
}

const PUBLIC = new Set([
  'GET /health',
  'GET /health/ready',
  'GET /api/v1/version',
  'POST /api/v1/auth/register',
  'POST /api/v1/auth/login',
  'POST /api/v1/auth/refresh',
  'POST /api/v1/auth/forgot-password',
  'POST /api/v1/auth/reset-password',
  'POST /api/v1/auth/social',
]);

const ok = (body: unknown, status = 200): MockResponse => ({ status, body });

function advance(state: MockState, status: string, extra: Partial<ModelRide> = {}): void {
  const current = state.ride ?? pendingRide;
  state.ride = {
    ...current,
    status,
    version: (current.version ?? 1) + 1,
    updated_at: TIME.completedAt,
    ...extra,
  };
}

function conditionalEtag(body: unknown): string {
  const text = JSON.stringify(body) ?? '';
  let hash = 2166136261;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return `"mock-${text.length}-${(hash >>> 0).toString(16)}"`;
}

function matchesIfNoneMatch(header: string, etag: string): boolean {
  const normalize = (value: string): string => value.trim().replace(/^W\//i, '');
  const target = normalize(etag);
  return header.split(',').some((candidate) => {
    const token = candidate.trim();
    return token === '*' || normalize(token) === target;
  });
}

function isConditionalGetRoute(method: string, path: string): boolean {
  if (method !== 'GET') return false;
  return [
    /^\/api\/v1\/rider\/me$/,
    /^\/api\/v1\/driver\/me$/,
    /^\/api\/v1\/driver\/me\/earnings$/,
    /^\/api\/v1\/rider\/ratings$/,
    /^\/api\/v1\/driver\/ratings$/,
    /^\/api\/v1\/rides\/history$/,
    /^\/api\/v1\/driver\/rides\/history$/,
    /^\/api\/v1\/rides\/[^/]+$/,
    /^\/api\/v1\/rides\/[^/]+\/receipt$/,
    /^\/api\/v1\/driver\/rides\/(?!current$|history$|queue$)[^/]+$/,
  ].some((pattern) => pattern.test(path)) && !/^\/api\/v1\/rides\/current$/.test(path);
}

export function resolveApiRequest(request: MockRequest, state: MockState, options: MockOptions = {}): MockResponse {
  const method = request.method.toUpperCase();
  const url = new URL(request.url, API_ORIGIN);
  const path = url.pathname.replace(/\/+$/, '') || '/';
  const response = resolveApiRequestBase(request, state, options);
  if (!isConditionalGetRoute(method, path)) return response;

  if (response.status === 200 && response.body !== undefined) {
    const etag = conditionalEtag(response.body);
    const headers = {
      ...(response.headers ?? {}),
      ETag: etag,
      'Cache-Control': 'private, no-cache',
    };
    const ifNoneMatch = headerValue(request.headers, 'If-None-Match');
    if (ifNoneMatch && matchesIfNoneMatch(ifNoneMatch, etag)) {
      return { status: 304, body: undefined, headers };
    }
    return { ...response, headers };
  }
  if (response.status >= 400) {
    return {
      ...response,
      headers: { ...(response.headers ?? {}), 'Cache-Control': 'no-store' },
    };
  }
  return response;
}

function resolveApiRequestBase(request: MockRequest, state: MockState, options: MockOptions = {}): MockResponse {
  const scenario = options.scenario ?? 'happy';
  const url = new URL(request.url, API_ORIGIN);
  const path = url.pathname.replace(/\/+$/, '') || '/';
  const method = request.method.toUpperCase();
  const match = (pattern: string) => matchRoute(method, path, pattern);
  state.requestCount += 1;

  const authorized = headerValue(request.headers, 'authorization') === `Bearer ${options.token ?? ACCESS_TOKEN}`;
  if (scenario === 'unauthorized' && !PUBLIC.has(`${method} ${path}`) && !authorized) {
    return ok(unauthorizedError, 401);
  }

  const body = bodyObject(request.body);

  // Public + platform -------------------------------------------------------
  if (match('GET /health')) return ok({ status: 'ok' });
  if (match('GET /health/ready')) return ok({ status: 'ready', checks: { database: 'ok', redis: 'not_configured' } });
  if (match('GET /api/v1/version')) {
    return ok({
      version: 'poc-fixture',
      commit: 'fixture',
      ...(options.promotionsEnabled === true
        ? { features: { promotions: { enabled: true } } }
        : {}),
    });
  }

  // Auth --------------------------------------------------------------------
  if (match('POST /api/v1/auth/register')) return ok(registerResponse, 201);
  if (match('POST /api/v1/auth/login')) return ok(loginResponse);
  if (match('POST /api/v1/auth/refresh')) return ok(tokenPair);
  if (match('POST /api/v1/auth/logout')) return ok(stubMessage);
  if (match('POST /api/v1/auth/forgot-password')) return ok(stubMessage);
  if (match('POST /api/v1/auth/reset-password')) return ok(stubMessage);

  // Rider core loop ---------------------------------------------------------
  if (match('GET /api/v1/rider/me')) return ok(riderProfileResponse);
  if (match('PUT /api/v1/rider/me') || match('PUT /api/v1/rider/me/status')) return ok(riderResponse);
  if (match('GET /api/v1/rider/me/preferences')) {
    return ok({ preferences: { language: 'en' }, version: 1 });
  }
  if (match('PUT /api/v1/rider/me/preferences')) {
    return ok({ preferences: body, version: 2 });
  }
  if (match('DELETE /api/v1/rider/me')) return ok(stubMessage);
  if (match('GET /api/v1/rider/ratings')) return ok(ratingListResponse);

  if (match('POST /api/v1/rides')) {
    if (scenario === 'validation') return ok(validationError, 422);
    state.ride = scenario === 'no-driver' ? noDriverRide : pendingRide;
    return ok(rideWithStops(state.ride), 201);
  }
  if (match('GET /api/v1/rides/current')) return ok({ ride: state.ride, stops: state.ride ? stops : [] });
  if (match('GET /api/v1/rides/history')) return ok(rideListResponse);
  if (match('GET /api/v1/rides/:id/receipt')) return ok(receiptResponse);
  if (match('PUT /api/v1/rides/:id/destination')) {
    if (!state.ride) return ok(errorEnvelope('NOT_FOUND', 'ride not found'), 404);
    advance(state, state.ride.status ?? 'pending', {
      dropoff_lat: typeof body.lat === 'number' ? body.lat : state.ride.dropoff_lat,
      dropoff_lng: typeof body.lng === 'number' ? body.lng : state.ride.dropoff_lng,
      dropoff_address: typeof body.address === 'string' ? body.address : state.ride.dropoff_address,
    });
    return ok(rideWithStops(state.ride));
  }
  if (match('PUT /api/v1/rides/:id/payment')) {
    if (!state.ride) return ok(errorEnvelope('NOT_FOUND', 'ride not found'), 404);
    advance(state, state.ride.status ?? 'pending', {
      payment_method_id: typeof body.payment_method_id === 'string' ? body.payment_method_id : null,
      payment_status: 'pending',
    });
    return ok({ ride: state.ride });
  }
  if (match('POST /api/v1/rides/:id/cancel')) {
    if (!state.ride) return ok(errorEnvelope('NOT_FOUND', 'ride not found'), 404);
    if ('detail' in body) return ok(errorEnvelope('VALIDATION_ERROR', 'Invalid detail'), 422);
    if (typeof body.reason_code !== 'string' || body.reason_code.trim() === '') {
      return ok(errorEnvelope('VALIDATION_ERROR', 'Cancellation reason is required'), 422);
    }
    advance(state, 'cancelled');
    return ok({ ride: state.ride });
  }
  if (match('POST /api/v1/rides/:id/rate')) return ok(stubMessage);
  if (match('GET /api/v1/rides/:id')) {
    const params = match('GET /api/v1/rides/:id');
    if (!state.ride || (params?.id && params.id !== RIDE_ID && params.id !== state.ride.id)) {
      return ok(errorEnvelope('NOT_FOUND', 'ride not found'), 404);
    }
    return ok(rideWithStops(state.ride));
  }

  // Driver core loop --------------------------------------------------------
  const driverProfileResponse = () => ({
    driver: {
      ...driver,
      status: state.driverStatus,
      version: state.driverVersion,
    },
  });
  if (match('POST /api/v1/driver/register')) return ok(driverResponse, 201);
  if (match('GET /api/v1/driver/me')) return ok(driverProfileResponse());
  if (match('PUT /api/v1/driver/me')) {
    const expected = typeof body.expected_version === 'number' ? body.expected_version : undefined;
    if (expected !== undefined && expected !== state.driverVersion) {
      return ok(errorEnvelope('CONFLICT', 'driver profile was modified; refresh and retry'), 409);
    }
    state.driverVersion += 1;
    return ok(driverProfileResponse());
  }
  if (match('PUT /api/v1/driver/me/status')) {
    const expected = typeof body.expected_version === 'number' ? body.expected_version : undefined;
    if (expected !== undefined && expected !== state.driverVersion) {
      return ok(errorEnvelope('CONFLICT', 'driver profile was modified; refresh and retry'), 409);
    }
    if (body.status === 'online' || body.status === 'offline') {
      state.driverStatus = body.status;
      state.driverOnline = body.status === 'online';
    }
    state.driverVersion += 1;
    return ok(driverProfileResponse());
  }
  if (match('GET /api/v1/driver/me/earnings')) return ok(earningsSummary);
  if (match('GET /api/v1/driver/ratings')) return ok(ratingListResponse);
  if (match('POST /api/v1/driver/earnings/withdraw')) {
    if (scenario === 'validation') return ok(errorEnvelope('VALIDATION_ERROR', 'amount_cents is below the minimum'), 422);
    return ok(withdrawalResponse);
  }
  if (match('GET /api/v1/driver/rides/current')) return ok({ ride: state.ride });
  if (match('GET /api/v1/driver/rides/history')) return ok(rideListResponse);
  if (match('POST /api/v1/driver/rides/:id/accept')) {
    if (!state.ride) return ok(errorEnvelope('NOT_FOUND', 'ride not found'), 404);
    advance(state, 'accepted', { driver_id: acceptedRide.driver_id, accepted_at: TIME.acceptedAt });
    return ok({ ride: state.ride });
  }
  if (match('POST /api/v1/driver/rides/:id/decline')) {
    return ok(stubMessage);
  }
  if (match('POST /api/v1/driver/rides/:id/cancel')) {
    if ('detail' in body) return ok(errorEnvelope('VALIDATION_ERROR', 'Invalid detail'), 422);
    if (typeof body.reason_code !== 'string' || body.reason_code.trim() === '') {
      return ok(errorEnvelope('VALIDATION_ERROR', 'Cancellation reason is required'), 422);
    }
    return ok(stubMessage);
  }
  if (match('PUT /api/v1/driver/rides/:id/status')) {
    if (!state.ride) return ok(errorEnvelope('NOT_FOUND', 'ride not found'), 404);
    advance(state, typeof body.status === 'string' ? body.status : state.ride.status ?? 'accepted');
    return ok({ ride: state.ride });
  }
  if (match('POST /api/v1/driver/rides/:id/rate')) return ok(stubMessage);
  if (match('GET /api/v1/drivers/:id/location')) return ok(driverLocation);

  // Geo + routing -----------------------------------------------------------
  if (match('PUT /api/v1/geo/driver/location') || match('PUT /api/v1/geo/driver/location/batch')) {
    state.driverOnline = true;
    const fixes = Array.isArray(body.locations) ? body.locations : [body];
    for (const fix of fixes) {
      const item = bodyObject(fix);
      if (typeof item.lat === 'number' && typeof item.lng === 'number') {
        state.driverLocation = { lat: item.lat, lng: item.lng };
      }
    }
    // The server owns accepted -> driver_arrived via the arrival geofence.
    if (state.ride?.status === 'accepted'
      && haversineMeters(state.driverLocation, COORDS.pickup) <= 80) {
      advance(state, 'driver_arrived', { driver_arrived_at: TIME.arrivedAt });
    }
    return ok({ status: 'ok' });
  }
  if (match('PUT /api/v1/geo/rider/location')) return ok({ status: 'ok' });
  if (match('GET /api/v1/geo/nearby-drivers')) return ok(nearbyDrivers);
  if (match('GET /api/v1/navigation/route')) {
    if (scenario === 'outage') return ok(routeOutageError, 500);
    return ok(scenario === 'estimate-route' ? straightLineRoute : roadRoute);
  }
  if (match('GET /api/v1/estimates/eta') || match('GET /api/v1/geo/eta')) {
    return ok(scenario === 'unknown-eta' ? unknownEtaResponse : etaResponse);
  }
  if (match('POST /api/v1/estimates/price')) {
    if (scenario === 'outage') return ok(estimateOutageError, 500);
    if (scenario === 'validation') return ok(validationError, 422);
    return ok(scenario === 'estimate-route' ? estimatedRoutePriceResponse : priceResponse);
  }
  if (match('GET /api/v1/places/autocomplete')) return ok(placesResponse);

  // Skip list: deterministic stubs, never real-looking functionality ---------
  if (match('GET /api/v1/rider/payment-methods') || match('POST /api/v1/rider/payment-methods')
    || match('DELETE /api/v1/rider/payment-methods/:id')) return ok(stubResponse);
  if (match('POST /api/v1/rides/:id/tip')) return ok(stubResponse);
  if (match('GET /api/v1/promotions')) return ok(promotionsResponse);
  if (match('POST /api/v1/promotions/apply')) {
    const code = typeof body.code === 'string' ? body.code.trim() : '';
    if (code.length === 0) return ok(errorEnvelope('VALIDATION_ERROR', 'Code is required'), 422);
    if (code.toUpperCase() !== 'WELCOME10') {
      return ok(errorEnvelope('NOT_FOUND', 'promotion not found'), 404);
    }
    const rideId = typeof body.ride_id === 'string' && body.ride_id.trim().length > 0
      ? body.ride_id.trim()
      : undefined;
    if (rideId !== undefined) {
      if (!state.ride || state.ride.id !== rideId) {
        return ok(errorEnvelope('NOT_FOUND', 'ride not found'), 404);
      }
      if (!['pending', 'accepted', 'driver_arrived', 'in_progress'].includes(state.ride.status ?? '')) {
        return ok(errorEnvelope('CONFLICT', 'promotion can no longer be applied to this ride'), 409);
      }
    }
    const fareCents = typeof body.fare_cents === 'number' && Number.isInteger(body.fare_cents)
      && body.fare_cents > 0
      ? body.fare_cents
      : 711;
    const response = promotionApplyResponse({
      redeemed: rideId !== undefined,
      baseFareCents: fareCents,
      discountCents: 100,
      currency: typeof body.currency === 'string' && body.currency.trim().length > 0
        ? body.currency.trim().toUpperCase()
        : FARE_CURRENCY,
    });
    if (rideId !== undefined) {
      advance(state, state.ride?.status ?? 'pending');
    }
    return ok(response);
  }
  if (match('GET /api/v1/places/geocode')) return ok(geocodeResponse);
  if (match('GET /api/v1/places/details')) return ok(placesResponse);
  if (match('GET /api/v1/geo/isochrone')) return ok(stubResponse);
  if (match('GET /api/v1/heatmap')) return ok(heatmapResponse);
  if (match('POST /api/v1/auth/social') || match('POST /api/v1/auth/verify-email')
    || match('POST /api/v1/auth/verify-phone')) return ok(stubMessage);
  if (match('POST /api/v1/device-tokens')) return ok(deviceResponse);
  if (match('DELETE /api/v1/device-tokens/:token')) return ok(stubMessage);
  if (match('GET /api/v1/driver/rides/queue')) return ok(queueResponse);
  if (match('GET /api/v1/driver/rides/:id')) {
    const params = match('GET /api/v1/driver/rides/:id');
    if (!state.ride || (params?.id && params.id !== RIDE_ID && params.id !== state.ride.id)) {
      return ok(errorEnvelope('NOT_FOUND', 'ride not found'), 404);
    }
    return ok(rideWithStops(state.ride));
  }
  if (match('GET /api/v1/driver/rides/:id/rider')) return ok(driverRiderInfoResponse);

  if (match('POST /api/v1/sos')) return ok(stubMessage);
  if (match('POST /api/v1/feedback')) return ok({
    message: 'feedback submitted',
    feedback: { id: 'feedback-fixture-1', type: 'app_issue', message: 'fixture', created_at: TIME.createdAt },
  });
  if (match('GET /ws')) return ok(stubMessage);

  if (options.strict === false) return { status: 204, body: undefined };
  return ok(errorEnvelope('INTERNAL', `unmocked request: ${method} ${path}`), 500);
}

// Cumulative request counts make assertions about "no extra polls" possible.
export function requestCount(state: MockState): number {
  return state.requestCount;
}
