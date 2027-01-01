/**
 * Small helpers for the Expo-web thin-loop specs.
 *
 * Every locator is a committed `testID` from design/specs/e2e-contract.md,
 * rendered by react-native-web as `[data-testid="..."]`. Do not replace these
 * with text matching: the contract is the source of truth shared with the app
 * agents, and it is what the Maestro flows use on Android.
 *
 * The only non-contract locator is `expectNoRoutePolyline`: the contract names
 * the map host, banner and Retry, but not the drawn geometry element. The helper
 * asserts the map host contains no SVG/[-polyline] geometry at all, which is
 * exactly the error-state rule ("no client straight line, no polyline").
 *
 * Honesty states are injected from packages/test-kit fixtures. cmd/e2eserver's
 * MockNavigationRepo always answers a fixed, non-estimated route and has no
 * switch for a 5xx or the `is_estimate` flag, so a deterministic test needs the
 * committed fixture shapes. Every other request is passed through to the real
 * server (real auth, places, dispatch and WebSocket).
 */

import {
  expect,
  type APIRequestContext,
  type BrowserContext,
  type Locator,
  type Page,
} from '@playwright/test';
import { formatCents, formatMinor, formatMoney } from '@ride-hailing/api-client';
import {
  buildSnappedWaypoints,
  estimatedRoutePriceResponse,
  estimateOutageError,
  priceResponse,
  roadRoute,
  routeOutageError,
  straightLineRoute,
  unknownEtaResponse,
  etaResponse,
  type SnappedWaypointFixture,
} from '@ride-hailing/test-kit';
import { geoDistanceMeters } from './web-geo';

export const API_BASE_URL = process.env.E2E_API_BASE_URL ?? 'http://127.0.0.1:8099';
export const DRIVER_URL = process.env.E2E_DRIVER_URL ?? 'http://127.0.0.1:8091';
export const RIDER_URL = process.env.E2E_RIDER_URL ?? 'http://127.0.0.1:8092';

export const VIEWPORT = { width: 1280, height: 1000 };
export const PASSWORD = 'SecurePass1';

export interface LatLng {
  latitude: number;
  longitude: number;
}

export interface Credentials {
  email: string;
  phone: string;
  password: string;
  role: 'rider' | 'driver';
}

export const HONESTY_LABELS = {
  estimate: 'Estimated · not fully road-routed',
  etaUnavailable: 'ETA unavailable',
  retry: 'Retry',
} as const;

// ---------------------------------------------------------------------------
// Selector helpers (all from the committed contract)
// ---------------------------------------------------------------------------

/** Exact `[data-testid="..."]` locator. */
export function tid(page: Page, id: string): Locator {
  return page.locator(`[data-testid="${id}"]`);
}

/** Prefix form for contract families with a generated suffix (tiers, places). */
export function tidPrefix(page: Page, prefix: string): Locator {
  return page.locator(`[data-testid^="${prefix}"]`);
}

// ---------------------------------------------------------------------------
// Real-server account helpers (the contract has no registration selectors)
// ---------------------------------------------------------------------------

const RUN_MS = Date.now();
let accountSeq = 0;

/** Fresh, all-numeric credentials: e2eserver is in-memory but may be reused. */
export function uniqueCredentials(role: 'rider' | 'driver'): Credentials {
  accountSeq += 1;
  const digits = String(RUN_MS * 100 + accountSeq).slice(-10);
  return {
    email: `e2e.${role}.${RUN_MS}.${accountSeq}@test.com`,
    phone: `+1${digits}`,
    password: PASSWORD,
    role,
  };
}

export async function apiLogin(
  request: APIRequestContext,
  creds: Pick<Credentials, 'email' | 'password'>,
): Promise<{ token: string; userId: string; role: string }> {
  const res = await request.post(`${API_BASE_URL}/api/v1/auth/login`, {
    data: { email: creds.email, password: creds.password },
  });
  if (!res.ok()) {
    throw new Error(`login failed for ${creds.email}: ${res.status()} ${await res.text()}`);
  }
  const body = (await res.json()) as {
    access_token: string;
    user: { id: string; role: string };
  };
  return { token: body.access_token, userId: body.user.id, role: body.user.role };
}

/**
 * Register through the API and log in through the UI afterwards. The Expo
 * contract exposes login testIDs only, so account creation is deliberately a
 * testSetup concern, not a screen assertion.
 */
export async function createAccount(
  request: APIRequestContext,
  creds: Credentials,
): Promise<Credentials> {
  const registered = await request.post(`${API_BASE_URL}/api/v1/auth/register`, {
    data: { email: creds.email, phone: creds.phone, password: creds.password },
  });
  if (!registered.ok()) {
    throw new Error(`register failed for ${creds.email}: ${registered.status()} ${await registered.text()}`);
  }

  if (creds.role === 'driver') {
    const first = await apiLogin(request, creds);
    const promoted = await request.post(`${API_BASE_URL}/api/v1/driver/register`, {
      headers: { Authorization: `Bearer ${first.token}` },
      data: {},
    });
    if (!promoted.ok()) {
      throw new Error(`driver promotion failed: ${promoted.status()} ${await promoted.text()}`);
    }
    // The promotion changes the role in the DB but not in the already-issued
    // JWT, so re-login or /driver/me answers 403.
    await apiLogin(request, creds);
  }
  return creds;
}

// ---------------------------------------------------------------------------
// Browser setup
// ---------------------------------------------------------------------------

/** Grant geolocation for the app's origin and pin a deterministic fix. */
export async function grantAndPinLocation(
  context: BrowserContext,
  origin: string,
  position: LatLng,
): Promise<void> {
  await context.grantPermissions(['geolocation'], { origin });
  await context.setGeolocation(position);
}

export async function openApp(page: Page, url: string, position: LatLng): Promise<void> {
  await grantAndPinLocation(page.context(), url, position);
  await page.goto(url, { waitUntil: 'domcontentloaded' });
}

/** Move the pinned fix to force a new geolocator emission (throttled apps). */
export async function nudgeLocation(context: BrowserContext, position: LatLng): Promise<void> {
  await context.setGeolocation(position);
}

/** Log in using only the committed testIDs and wait for the role's home root. */
export async function login(
  page: Page,
  role: 'rider' | 'driver',
  creds: Credentials,
  afterTestId = role === 'rider' ? 'rider-home' : 'driver-online',
): Promise<void> {
  await expect(tid(page, `${role}-login`)).toBeVisible({ timeout: 60_000 });
  await tid(page, `${role}-login-email`).fill(creds.email);
  await tid(page, `${role}-login-password`).fill(creds.password);
  await tid(page, `${role}-login-submit`).click();
  await expect(tid(page, afterTestId)).toBeVisible({ timeout: 60_000 });
}

// ---------------------------------------------------------------------------
// Ride setup / server synchronisation (not UI assertions)
// ---------------------------------------------------------------------------

/** Open place search, type a query and pick a result (or the first one). */
export async function selectPlace(
  page: Page,
  options: { query?: string; placeId?: string; alreadyOpen?: boolean } = {},
): Promise<void> {
  if (!options.alreadyOpen) {
    await expect(tid(page, 'rider-place-search')).toBeVisible();
    await tid(page, 'rider-place-search').click();
  }
  const query = tid(page, 'rider-place-query');
  await expect(query).toBeVisible();
  await query.fill(options.query ?? 'E2E');

  const result = options.placeId
    ? tid(page, `rider-place-result-${options.placeId}`)
    : tidPrefix(page, 'rider-place-result-').first();
  await expect(result).toBeVisible({ timeout: 30_000 });
  await result.click();
}

/** Open the Home itinerary editor from the gated Add stop button. */
export async function openItineraryEditor(page: Page): Promise<void> {
  await tid(page, 'rider-stop-add').click();
  await expect(tid(page, 'rider-itinerary-editor')).toBeVisible();
}

/** From the open itinerary editor, navigate to place search and add an intermediate stop. */
export async function addStopFromEditor(page: Page, query: string): Promise<void> {
  await tid(page, 'rider-itinerary-editor-add-stop').click();
  await selectPlace(page, { alreadyOpen: true, query });
  await expect(tid(page, 'rider-itinerary-editor')).toBeVisible();
}

/** Home → place search → quote → confirm. The stable tier selector is a family. */
export async function requestRideThroughUi(
  page: Page,
  options: { tierId?: string; query?: string } = {},
): Promise<void> {
  await expect(tid(page, 'rider-home')).toBeVisible();
  await selectPlace(page, { query: options.query });
  await expect(tid(page, 'rider-quote')).toBeVisible({ timeout: 30_000 });

  const tier = options.tierId
    ? tid(page, `rider-tier-${options.tierId}`)
    : tidPrefix(page, 'rider-tier-').first();
  await expect(tier).toBeVisible();
  await tier.click();
  const review = tid(page, 'rider-request');
  await expect(review).toBeEnabled();
  await review.click();
  await expect(tid(page, 'rider-request-confirm')).toBeVisible();
  await tid(page, 'rider-request-confirm-submit').click();
}

export type ApiRidePaymentMethod = 'cash' | 'card';

export interface ApiRideRequest {
  pickup?: { lat: number; lng: number };
  dropoff?: { lat: number; lng: number };
  stops?: readonly { lat: number; lng: number; address?: string }[];
  /**
   * Explicit payment selection: the API requires exactly one of a saved
   * payment_method_id or payment_method_type `"cash"` (no implicit default).
   * Defaults to explicit Cash.
   */
  paymentMethod?: ApiRidePaymentMethod;
  /** Pre-created saved rider card id; when omitted a card fixture creates one. */
  paymentMethodId?: string;
}

const DEFAULT_API_RIDE_PICKUP = { lat: 40.7128, lng: -74.006 };
const DEFAULT_API_RIDE_DROPOFF = { lat: 40.758, lng: -73.9855 };

/**
 * Create a saved rider card through the real API for explicit card-ride
 * fixtures (driver payment read-only/no-window coverage).
 */
export async function createSavedCardPaymentMethod(
  request: APIRequestContext,
  creds: Credentials,
): Promise<string> {
  const { token } = await apiLogin(request, creds);
  const res = await request.post(`${API_BASE_URL}/api/v1/rider/payment-methods`, {
    headers: {
      Authorization: `Bearer ${token}`,
      'Idempotency-Key': `e2e-card-${Date.now()}-${Math.random()}`,
    },
    data: {
      method_type: 'card',
      brand: 'visa',
      last4: '4242',
      exp_month: 12,
      exp_year: new Date().getFullYear() + 2,
    },
  });
  if (!res.ok()) {
    throw new Error(`card payment-method create failed: ${res.status()} ${await res.text()}`);
  }
  const body = (await res.json()) as { payment_method?: { id?: string } };
  if (!body.payment_method?.id) throw new Error('card payment-method response missing id');
  return body.payment_method.id;
}

/**
 * Create the counterpart's ride through the real API. Used when a spec is
 * driving ONE app's UI and the other role only needs to supply a real ride.
 * Always sends an explicit payment selection (Cash by default, or a saved
 * card for explicit card-ride fixtures).
 */
export async function requestRideViaApi(
  request: APIRequestContext,
  creds: Credentials,
  ride: ApiRideRequest = {},
): Promise<string> {
  const pickup = ride.pickup ?? DEFAULT_API_RIDE_PICKUP;
  const dropoff = ride.dropoff ?? DEFAULT_API_RIDE_DROPOFF;
  const paymentMethod = ride.paymentMethod ?? 'cash';
  let paymentMethodId = ride.paymentMethodId;
  if (paymentMethod === 'cash' && paymentMethodId !== undefined) {
    throw new Error('cash ride cannot carry a saved paymentMethodId');
  }
  if (paymentMethod === 'card' && paymentMethodId === undefined) {
    paymentMethodId = await createSavedCardPaymentMethod(request, creds);
  }
  const paymentSelection = paymentMethod === 'cash'
    ? { payment_method_type: 'cash' as const }
    : { payment_method_id: paymentMethodId as string };

  const { token } = await apiLogin(request, creds);
  const auth = { Authorization: `Bearer ${token}` };
  await request.put(`${API_BASE_URL}/api/v1/geo/rider/location`, {
    headers: auth,
    data: { lat: pickup.lat, lng: pickup.lng },
  });
  const res = await request.post(`${API_BASE_URL}/api/v1/rides`, {
    headers: { ...auth, 'Idempotency-Key': `e2e-ride-${Date.now()}-${Math.random()}` },
    data: {
      pickup_lat: pickup.lat,
      pickup_lng: pickup.lng,
      dropoff_lat: dropoff.lat,
      dropoff_lng: dropoff.lng,
      pickup_address: 'E2E Pickup',
      dropoff_address: 'E2E Destination Plaza',
      vehicle_type: 'sedan',
      ...paymentSelection,
      ...(ride.stops && ride.stops.length > 0
        ? {
          stops: ride.stops.map((stop) => ({
            lat: stop.lat,
            lng: stop.lng,
            ...(stop.address === undefined ? {} : { address: stop.address }),
          })),
        }
        : {}),
    },
  });
  if (!res.ok()) throw new Error(`ride create failed: ${res.status()} ${await res.text()}`);
  const body = (await res.json()) as { ride: { id: string } };
  return body.ride.id;
}

/** Accept a real dispatched offer with the driver's token (UI is covered in driver-core). */
export async function acceptRideAsDriver(
  request: APIRequestContext,
  creds: Credentials,
  rideId: string,
): Promise<void> {
  const { token } = await apiLogin(request, creds);
  const deadline = Date.now() + 10_000;
  let last = '';
  while (Date.now() < deadline) {
    const res = await request.post(`${API_BASE_URL}/api/v1/driver/rides/${rideId}/accept`, {
      headers: {
        Authorization: `Bearer ${token}`,
        'Idempotency-Key': `e2e-accept-${rideId}-${Date.now()}-${Math.random()}`,
      },
    });
    if (res.ok()) return;
    last = `${res.status()} ${await res.text()}`;
    // Dispatch creates the active offer asynchronously after the ride commit.
    if (res.status() !== 404) break;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`accept failed: ${last}`);
}

/**
 * Advance the server-owned trip stages for a companion driver. Arrival is NOT
 * clicked: a fix at the pickup triggers the geofence, then the two explicit
 * status writes are in_progress → completed.
 */
export async function completeRideAsDriver(
  request: APIRequestContext,
  creds: Credentials,
  pickup: LatLng = { latitude: 40.7128, longitude: -74.006 },
  onInProgress?: () => Promise<void>,
): Promise<void> {
  const { token } = await apiLogin(request, creds);
  const auth = { Authorization: `Bearer ${token}` };
  const current = await request.get(`${API_BASE_URL}/api/v1/driver/rides/current`, { headers: auth });
  if (!current.ok()) throw new Error(`driver current ride failed: ${current.status()}`);
  const { ride } = (await current.json()) as { ride: { id: string } | null };
  if (!ride) throw new Error('driver has no current ride to complete');

  // The geofence transition is owned by the server's location hot path.
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    await request.put(`${API_BASE_URL}/api/v1/geo/driver/location`, {
      headers: auth,
      data: { lat: pickup.latitude, lng: pickup.longitude, heading: 0, speed: 0 },
    });
    const check = await request.get(`${API_BASE_URL}/api/v1/driver/rides/${ride.id}`, { headers: auth });
    if (check.ok()) {
      const body = (await check.json()) as { ride: { status: string } };
      if (body.ride.status === 'driver_arrived') break;
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  await waitForRideStatus(request, creds, ['driver_arrived'], 45_000, ride.id);

  for (const status of ['in_progress', 'completed']) {
    const res = await request.put(`${API_BASE_URL}/api/v1/driver/rides/${ride.id}/status`, {
      headers: { ...auth, 'Idempotency-Key': `e2e-status-${ride.id}-${status}-${Date.now()}` },
      data: { status },
    });
    if (!res.ok()) throw new Error(`${status} failed: ${res.status()} ${await res.text()}`);
    // /driver/rides/current filters to active statuses, so a completed ride
    // disappears from it. Poll the ride by id to observe the terminal state.
    await waitForRideStatus(request, creds, [status], 45_000, ride.id);
    // The rider screen leaves the trip stage as soon as `completed` lands, so
    // assertions about the in-progress UI must run before the terminal write.
    if (status === 'in_progress' && onInProgress) await onInProgress();
  }
}

/** Put a companion driver online at a known spot before a rider requests. */
export async function goOnlineAsDriver(
  request: APIRequestContext,
  creds: Credentials,
  position: LatLng,
): Promise<void> {
  const { token } = await apiLogin(request, creds);
  const auth = { Authorization: `Bearer ${token}` };
  const status = await request.put(`${API_BASE_URL}/api/v1/driver/me/status`, {
    headers: auth,
    data: { status: 'online' },
  });
  if (!status.ok()) throw new Error(`driver online failed: ${status.status()} ${await status.text()}`);
  await request.put(`${API_BASE_URL}/api/v1/geo/driver/location`, {
    headers: auth,
    data: { lat: position.latitude, lng: position.longitude, heading: 0, speed: 0 },
  });
}

export interface SocketCompanion {
  readonly close: () => void;
}

/**
 * Dispatch only offers a ride to a driver whose socket is already in the hub.
 * API-only `goOnlineAsDriver` cannot satisfy that, so rider specs keep a real
 * driver WebSocket open for the whole request. The app-level token is passed in
 * the query string because browsers cannot set WebSocket upgrade headers.
 */
export async function connectDriverSocket(
  request: APIRequestContext,
  creds: Credentials,
): Promise<SocketCompanion> {
  const { token } = await apiLogin(request, creds);
  const url = new URL('/ws', API_BASE_URL.replace(/^http/, 'ws'));
  url.searchParams.set('access_token', token);
  const ws = new WebSocket(url.toString());

  await new Promise<void>((resolve, reject) => {
    const timeout = globalThis.setTimeout(() => {
      reject(new Error(`driver socket did not open within 15s for ${creds.email}`));
    }, 15_000);
    ws.onopen = () => {
      globalThis.clearTimeout(timeout);
      resolve();
    };
    ws.onerror = () => {
      globalThis.clearTimeout(timeout);
      reject(new Error(`driver socket failed to open for ${creds.email}`));
    };
  });

  // Keep the connection alive through offer/accept/completion; the server has
  // an app-level 20s ping/pong expectation on long-lived sockets.
  const ping = globalThis.setInterval(() => {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'ping' }));
  }, 10_000);

  return {
    close() {
      globalThis.clearInterval(ping);
      ws.close();
    },
  };
}

/** Poll the driver profile until the online toggle has reached the server. */
export async function waitForDriverOnline(
  request: APIRequestContext,
  creds: Credentials,
  timeout = 30_000,
): Promise<void> {
  const { token } = await apiLogin(request, creds);
  const deadline = Date.now() + timeout;
  let lastStatus = '';
  while (Date.now() < deadline) {
    const res = await request.get(`${API_BASE_URL}/api/v1/driver/me`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (res.ok()) {
      const { driver } = (await res.json()) as { driver: { status: string } };
      if (driver.status === 'online') return;
      lastStatus = driver.status;
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`driver ${creds.email} never went online (last status ${lastStatus})`);
}

/**
 * Dispatch only finds a driver with a fresh driver_positions row. Polling the
 * server's own read endpoint beats sleeping a guessed interval.
 */
export async function waitForDriverLocation(
  request: APIRequestContext,
  creds: Credentials,
  timeout = 30_000,
  expected?: LatLng,
): Promise<void> {
  const { token, userId } = await apiLogin(request, creds);
  const auth = { Authorization: `Bearer ${token}` };
  const deadline = Date.now() + timeout;
  let lastStatus = 0;
  while (Date.now() < deadline) {
    const res = await request.get(`${API_BASE_URL}/api/v1/drivers/${userId}/location`, { headers: auth });
    lastStatus = res.status();
    if (res.ok()) {
      if (!expected) return;
      const body = (await res.json()) as { lat?: unknown; lng?: unknown };
      if (typeof body.lat === 'number' && typeof body.lng === 'number') {
        const distance = geoDistanceMeters(
          { latitude: body.lat, longitude: body.lng },
          expected,
        );
        if (distance <= 10) return;
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(
    expected
      ? `driver ${creds.email} never pushed the expected location within ${timeout}ms (last GET /drivers/:id/location ${lastStatus})`
      : `no location push for ${creds.email} within ${timeout}ms (last GET /drivers/:id/location ${lastStatus})`,
  );
}

/** Synchronise on a ride status without asserting it through the network. */
export async function waitForRideStatus(
  request: APIRequestContext,
  creds: Credentials,
  statuses: string[],
  timeout = 45_000,
  rideId?: string,
): Promise<{ id: string; status: string }> {
  const { token } = await apiLogin(request, creds);
  // "current" deliberately excludes completed rides. A companion driving the
  // trip to completion must poll by id, or the terminal status is invisible.
  const path = rideId
    ? creds.role === 'driver'
      ? `/api/v1/driver/rides/${rideId}`
      : `/api/v1/rides/${rideId}`
    : creds.role === 'driver'
      ? '/api/v1/driver/rides/current'
      : '/api/v1/rides/current';
  const deadline = Date.now() + timeout;
  let last = 'none';
  while (Date.now() < deadline) {
    const res = await request.get(`${API_BASE_URL}${path}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (res.ok()) {
      const body = (await res.json()) as { ride: { id: string; status: string } | null };
      if (body.ride) {
        last = body.ride.status;
        if (statuses.includes(last)) return { id: body.ride.id, status: last };
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`ride never reached ${statuses.join('|')} (last ${last})`);
}

/** Fetch the authoritative receipt after completion (integer minor money from the API). */
export async function fetchReceipt(
  request: APIRequestContext,
  creds: Credentials,
): Promise<{ totalMinor: number; currency: string; minorUnitExponent: number }> {
  const { token } = await apiLogin(request, creds);
  const auth = { Authorization: `Bearer ${token}` };
  const history = await request.get(`${API_BASE_URL}/api/v1/rides/history`, { headers: auth });
  if (!history.ok()) throw new Error(`rides/history failed: ${history.status()}`);
  const { rides } = (await history.json()) as { rides: Array<{ id: string; status: string }> };
  const ride = rides.find((r) => r.status === 'completed') ?? rides[0];
  if (!ride) throw new Error('no completed ride in history');

  const res = await request.get(`${API_BASE_URL}/api/v1/rides/${ride.id}/receipt`, { headers: auth });
  if (!res.ok()) throw new Error(`receipt failed: ${res.status()}`);
  const body = (await res.json()) as {
    receipt: {
      breakdown: {
        currency: string;
        minor_unit_exponent: number;
        grand_total_minor: number;
      };
    };
  };
  const { breakdown } = body.receipt;
  return {
    totalMinor: breakdown.grand_total_minor,
    currency: breakdown.currency,
    minorUnitExponent: breakdown.minor_unit_exponent,
  };
}

export interface DriverEarningsFixture {
  availableCents: number;
  currency: string;
  pendingCents: number;
  cashPendingCents: number;
  cashConfirmedCents: number;
  cashTotalCents: number;
}

/** Fetch the driver's earnings ledger (integer cents, unlike ride money). */
export async function fetchEarnings(
  request: APIRequestContext,
  creds: Credentials,
): Promise<DriverEarningsFixture> {
  const { token } = await apiLogin(request, creds);
  const res = await request.get(`${API_BASE_URL}/api/v1/driver/me/earnings`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok()) throw new Error(`earnings failed: ${res.status()}`);
  const body = (await res.json()) as {
    earnings: {
      available_cents: number;
      currency: string;
      pending_cents?: number;
      cash_pending_cents?: number;
      cash_confirmed_cents?: number;
      cash_total_cents?: number;
    };
  };
  const earnings = body.earnings;
  return {
    availableCents: earnings.available_cents,
    currency: earnings.currency,
    pendingCents: earnings.pending_cents ?? 0,
    cashPendingCents: earnings.cash_pending_cents ?? 0,
    cashConfirmedCents: earnings.cash_confirmed_cents ?? 0,
    cashTotalCents: earnings.cash_total_cents ?? 0,
  };
}

export interface DriverPaymentRideFixture {
  id: string;
  status: string;
  paymentStatus?: string;
  paymentMethodType?: string;
  paymentPaidAt?: string | null;
  version?: number;
}

/** Read the assigned driver's authoritative ride detail/payment snapshot. */
export async function fetchDriverRide(
  request: APIRequestContext,
  creds: Credentials,
  rideId: string,
): Promise<DriverPaymentRideFixture> {
  const { token } = await apiLogin(request, creds);
  const res = await request.get(`${API_BASE_URL}/api/v1/driver/rides/${rideId}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok()) throw new Error(`driver ride failed: ${res.status()}`);
  const body = (await res.json()) as {
    ride: {
      id: string;
      status: string;
      payment_status?: string;
      payment_method_type?: string;
      payment_paid_at?: string | null;
      version?: number;
    };
  };
  return {
    id: body.ride.id,
    status: body.ride.status,
    ...(body.ride.payment_status === undefined ? {} : { paymentStatus: body.ride.payment_status }),
    ...(body.ride.payment_method_type === undefined
      ? {}
      : { paymentMethodType: body.ride.payment_method_type }),
    ...(body.ride.payment_paid_at === undefined
      ? {}
      : { paymentPaidAt: body.ride.payment_paid_at }),
    ...(body.ride.version === undefined ? {} : { version: body.ride.version }),
  };
}

export interface DriverHistoryPaymentRideFixture {
  id: string;
  status: string;
  payment_status?: string;
  payment_method_type?: string;
  version?: number;
}

/** Read the driver's history page rows for payment-state assertions. */
export async function fetchDriverHistory(
  request: APIRequestContext,
  creds: Credentials,
): Promise<DriverHistoryPaymentRideFixture[]> {
  const { token } = await apiLogin(request, creds);
  const res = await request.get(`${API_BASE_URL}/api/v1/driver/rides/history`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok()) throw new Error(`driver history failed: ${res.status()}`);
  const body = (await res.json()) as {
    rides?: Array<{
      id: string;
      status: string;
      payment_status?: string;
      payment_method_type?: string;
      version?: number;
    }>;
  };
  return (body.rides ?? []).map((ride) => ({
    id: ride.id,
    status: ride.status,
    ...(ride.payment_status === undefined ? {} : { payment_status: ride.payment_status }),
    ...(ride.payment_method_type === undefined
      ? {}
      : { payment_method_type: ride.payment_method_type }),
    ...(ride.version === undefined ? {} : { version: ride.version }),
  }));
}

export interface DriverStalePendingPaymentFixture {
  /** Stale pending GET responses served after the successful confirm POST. */
  readonly stats: { readonly detail: number; readonly history: number; readonly confirm: number };
}

function markDriverRideStalePending(
  ride: Record<string, unknown>,
  staleVersion: number,
): Record<string, unknown> {
  return {
    ...ride,
    payment_status: 'pending',
    payment_method_type: 'cash',
    payment_paid_at: null,
    version: staleVersion,
  };
}

/**
 * Deterministic stale-pending GET fixture for the confirmed-payment
 * non-regression path. It intercepts the driver's payment-received POST,
 * lets it hit the real e2eserver, and only after a 200 response rewrites the
 * follow-up driver detail/history GETs into a stale pending snapshot (older
 * version) so the client's monotonic merge must keep `Payment received`.
 * Every other request passes through untouched.
 */
export async function installDriverStalePendingPaymentFixture(
  page: Page,
  rideId: string,
  staleVersion: number,
): Promise<DriverStalePendingPaymentFixture> {
  let armed = false;
  const stats = { detail: 0, history: 0, confirm: 0 };
  const confirmPath = `/api/v1/driver/rides/${rideId}/payment/received`;
  const detailPath = `/api/v1/driver/rides/${rideId}`;
  const historyPath = '/api/v1/driver/rides/history';

  await page.route('**/api/v1/driver/**', async (route) => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    if (request.method() === 'POST' && pathname === confirmPath) {
      const response = await route.fetch();
      if (response.status() === 200) {
        armed = true;
        stats.confirm += 1;
      }
      await route.fulfill({ response });
      return;
    }
    if (!armed || request.method() !== 'GET' || (pathname !== detailPath && pathname !== historyPath)) {
      await route.continue();
      return;
    }
    const response = await route.fetch();
    if (response.status() !== 200) {
      await route.fulfill({ response });
      return;
    }
    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      await route.fulfill({ response });
      return;
    }
    const root = payload as Record<string, unknown>;
    let stale: unknown = payload;
    if (pathname === detailPath && root.ride && typeof root.ride === 'object') {
      stale = {
        ...root,
        ride: markDriverRideStalePending(root.ride as Record<string, unknown>, staleVersion),
      };
      stats.detail += 1;
    } else if (pathname === historyPath && Array.isArray(root.rides)) {
      stale = {
        ...root,
        rides: (root.rides as unknown[]).map((entry) =>
          entry && typeof entry === 'object'
            && (entry as Record<string, unknown>).id === rideId
            ? markDriverRideStalePending(entry as Record<string, unknown>, staleVersion)
            : entry),
      };
      stats.history += 1;
    }
    const headers = { ...response.headers() };
    delete headers['content-length'];
    delete headers['content-encoding'];
    delete headers.etag;
    await route.fulfill({
      status: 200,
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify(stale),
    });
  });

  return { stats };
}

// ---------------------------------------------------------------------------
// Deterministic honesty fixtures (test-kit, scoped to one Page)
// ---------------------------------------------------------------------------

export type FixtureScenario =
  | 'ready'
  | 'estimate'
  | 'outage'
  | 'unknown-eta'
  | 'offer-snapshot'
  | 'offer-missing';

/**
 * Contract-driven `ride.offer` snapshot fixture. cmd/e2eserver may still send
 * only `ride_id`; these values mirror the locked API payload so the driver
 * offer card can be exercised deterministically before API integration lands.
 */
export const OFFER_SNAPSHOT_FIXTURE = {
  offer_timeout_seconds: 30,
  pickup_area_label: 'Escazú',
  dropoff_area_label: 'San José centro',
  pickup_distance_m: 820,
  pickup_eta_seconds: 165,
  trip_distance_m: 5400,
  trip_eta_seconds: 780,
  stops_count: 1,
  payout_amount_minor: 1054,
  currency: 'USD',
  minor_unit_exponent: 2,
} as const;

const OFFER_PAYLOAD_KEYS = [
  'expires_at',
  'offer_timeout_seconds',
  'pickup_area_label',
  'dropoff_area_label',
  'pickup_distance_m',
  'pickup_eta_seconds',
  'trip_distance_m',
  'trip_eta_seconds',
  'stops_count',
  'payout_amount_minor',
  'currency',
  'minor_unit_exponent',
  'eta_seconds',
  'expires_in_seconds',
  'countdown_seconds',
  'pickup',
  'dropoff',
  'pickup_address',
  'dropoff_address',
  'pickup_lat',
  'pickup_lng',
  'dropoff_lat',
  'dropoff_lng',
  'fare',
  'estimate',
  'total_fare',
  'fare_currency',
] as const;

function offerSnapshotFields(includeEta: boolean): Record<string, unknown> {
  const nowMs = Date.now();
  return {
    expires_at: new Date(nowMs + OFFER_SNAPSHOT_FIXTURE.offer_timeout_seconds * 1000).toISOString(),
    offer_timeout_seconds: OFFER_SNAPSHOT_FIXTURE.offer_timeout_seconds,
    pickup_area_label: OFFER_SNAPSHOT_FIXTURE.pickup_area_label,
    dropoff_area_label: OFFER_SNAPSHOT_FIXTURE.dropoff_area_label,
    pickup_distance_m: OFFER_SNAPSHOT_FIXTURE.pickup_distance_m,
    ...(includeEta ? { pickup_eta_seconds: OFFER_SNAPSHOT_FIXTURE.pickup_eta_seconds } : {}),
    trip_distance_m: OFFER_SNAPSHOT_FIXTURE.trip_distance_m,
    ...(includeEta ? { trip_eta_seconds: OFFER_SNAPSHOT_FIXTURE.trip_eta_seconds } : {}),
    stops_count: OFFER_SNAPSHOT_FIXTURE.stops_count,
    payout_amount_minor: OFFER_SNAPSHOT_FIXTURE.payout_amount_minor,
    currency: OFFER_SNAPSHOT_FIXTURE.currency,
    minor_unit_exponent: OFFER_SNAPSHOT_FIXTURE.minor_unit_exponent,
  };
}

/**
 * Override ONLY the route/price/ETA endpoints and, for offer contract scenarios,
 * rewrite the live WS `ride.offer` payload. Auth, places, rides, dispatch and
 * every other socket event still hit cmd/e2eserver, so a spec cannot pass on a
 * mocked loop.
 */
export async function installFixtureScenario(page: Page, scenario: FixtureScenario): Promise<void> {
  const routeBody = scenario === 'outage' ? routeOutageError
    : scenario === 'estimate' ? straightLineRoute : roadRoute;
  const priceBody = scenario === 'outage' ? estimateOutageError
    : scenario === 'estimate' ? estimatedRoutePriceResponse : priceResponse;
  const etaBody = scenario === 'unknown-eta' ? unknownEtaResponse : etaResponse;

  await page.route('**/api/v1/**', async (route) => {
    const { pathname } = new URL(route.request().url());
    let status = 200;
    let body: unknown;
    if (pathname.endsWith('/navigation/route')) {
      body = routeBody;
      status = scenario === 'outage' ? 500 : 200;
    } else if (pathname.endsWith('/estimates/price')) {
      body = priceBody;
      status = scenario === 'outage' ? 500 : 200;
    } else if (pathname.endsWith('/estimates/eta') || pathname.endsWith('/geo/eta')) {
      body = etaBody;
    } else {
      await route.continue();
      return;
    }
    await route.fulfill({
      status,
      contentType: 'application/json',
      body: JSON.stringify(body),
    });
  });

  // Contract scenarios intercept the real socket and rewrite only ride.offer
  // (plus legacy ride.updated eta_seconds for unknown-eta); dispatch, auth and
  // every other event stay live. Regex, not a glob: the app may append `?token`.
  if (scenario === 'unknown-eta' || scenario === 'offer-snapshot' || scenario === 'offer-missing') {
    await page.routeWebSocket(/\/ws(?:[?#]|$)/, (ws) => {
      const server = ws.connectToServer();
      server.onMessage((message) => {
        const raw = typeof message === 'string' ? message : message.toString();
        try {
          const payload = JSON.parse(raw) as Record<string, unknown>;
          if (payload.type === 'ride.offer') {
            // The hub wraps event fields in `data`; rewrite there, not on the
            // envelope, or the app's normalization drops the injected value.
            const data = payload.data;
            const target = typeof data === 'object' && data !== null
              ? data as Record<string, unknown>
              : payload;
            for (const key of OFFER_PAYLOAD_KEYS) delete target[key];
            if (scenario !== 'offer-missing') {
              Object.assign(target, offerSnapshotFields(scenario !== 'unknown-eta'));
            }
          } else if (payload.type === 'ride.updated' && scenario === 'unknown-eta') {
            const data = payload.data;
            const target = typeof data === 'object' && data !== null
              ? data as Record<string, unknown>
              : payload;
            target.eta_seconds = unknownEtaResponse.eta_seconds;
          }
          ws.send(JSON.stringify(payload));
        } catch {
          ws.send(raw);
        }
      });
    });
  }
}

// ---------------------------------------------------------------------------
// Driver road-snap fixtures (resolved road-edge-snap plans)
// ---------------------------------------------------------------------------

export interface DriverRouteWaypoint {
  readonly lat: number;
  readonly lng: number;
}

export interface DriverWaypointRouteBody {
  readonly pickup_lat: number;
  readonly pickup_lng: number;
  readonly dropoff_lat: number;
  readonly dropoff_lng: number;
  readonly stops?: ReadonlyArray<{ readonly lat: number; readonly lng: number }>;
}

export interface DriverSnappedRouteResponse {
  readonly polyline: DriverRouteWaypoint[];
  readonly snapped_waypoints: SnappedWaypointFixture[];
  readonly total_distance_m: number;
  readonly total_duration_s: number;
  readonly total_ascent_m: number;
  readonly total_descent_m: number;
  readonly elevation_aware: boolean;
  readonly is_estimate: boolean;
}

/**
 * Deterministic road projection for driver ready fixtures. It is deliberately
 * distinct from the raw request pin so the request/response seam proves raw
 * inputs vs snapped display endpoints independently of the shared e2eserver
 * mock's identity snap. The driver route request's `pickup_lat/lng` is the raw
 * driver origin (not the rider pickup).
 */
export function driverSnappedPoint(point: DriverRouteWaypoint): DriverRouteWaypoint {
  return { lat: point.lat + 0.0004, lng: point.lng + 0.0002 };
}

/** Canonical ordered raw route points: pickup, stops..., dropoff. */
function driverRawPoints(body: DriverWaypointRouteBody): DriverRouteWaypoint[] {
  return [
    { lat: body.pickup_lat, lng: body.pickup_lng },
    ...(body.stops ?? []).map((stop) => ({ lat: stop.lat, lng: stop.lng })),
    { lat: body.dropoff_lat, lng: body.dropoff_lng },
  ];
}

/**
 * Deterministic off-chord road bend between two consecutive snapped waypoints.
 * The offset is capped relative to the segment so short city blocks still get
 * visible curvature without any bend coinciding with a raw request pin.
 */
function driverRoadBend(
  from: DriverRouteWaypoint,
  to: DriverRouteWaypoint,
  fraction: number,
  side: number,
): DriverRouteWaypoint {
  const dLat = to.lat - from.lat;
  const dLng = to.lng - from.lng;
  const length = Math.hypot(dLat, dLng);
  if (length === 0) return { ...from };
  const offset = Math.min(0.0009, length * 0.18) * side;
  const scale = offset / length;
  return {
    lat: from.lat + dLat * fraction + dLng * scale,
    lng: from.lng + dLng * fraction - dLat * scale,
  };
}

/** Raw-only ordered waypoints for a raw-pin estimate (no snapped fields). */
export function driverEstimateWaypoints(body: DriverWaypointRouteBody): SnappedWaypointFixture[] {
  return buildSnappedWaypoints(driverRawPoints(body).map((raw) => ({ raw })));
}

/**
 * Ordered pickup, stops..., dropoff raw+snapped waypoints using the shared
 * test-kit fixture shape (`raw_lat`/`raw_lng` plus `snapped_lat`/`snapped_lng`).
 */
export function driverReadyWaypoints(body: DriverWaypointRouteBody): SnappedWaypointFixture[] {
  return buildSnappedWaypoints(
    driverRawPoints(body).map((raw) => ({
      raw,
      snapped: driverSnappedPoint(raw),
    })),
  );
}

/**
 * Ready road route fixture: snapped endpoints plus realistic multi-bend
 * road-following geometry through every ordered snapped stop. The polyline
 * still starts/ends at the snapped endpoints, preserves stop order, never
 * contains a raw request pin, and never duplicates the destination.
 */
export function buildDriverReadyRoute(body: DriverWaypointRouteBody): DriverSnappedRouteResponse {
  const waypoints = driverReadyWaypoints(body);
  const roadWaypoints: DriverRouteWaypoint[] = [];
  for (const waypoint of waypoints) {
    if (
      waypoint.snapped_lat === undefined
      || waypoint.snapped_lat === null
      || waypoint.snapped_lng === undefined
      || waypoint.snapped_lng === null
    ) continue;
    const point = { lat: waypoint.snapped_lat, lng: waypoint.snapped_lng };
    const previous = roadWaypoints[roadWaypoints.length - 1];
    if (!previous || previous.lat !== point.lat || previous.lng !== point.lng) {
      roadWaypoints.push(point);
    }
  }
  const rawKeys = new Set(driverRawPoints(body).map((point) => `${point.lat},${point.lng}`));
  const polyline: DriverRouteWaypoint[] = [];
  const pushPoint = (point: DriverRouteWaypoint): void => {
    const previous = polyline[polyline.length - 1];
    if (!previous || previous.lat !== point.lat || previous.lng !== point.lng) {
      polyline.push(point);
    }
  };
  const pushBend = (
    from: DriverRouteWaypoint,
    to: DriverRouteWaypoint,
    fraction: number,
    side: number,
  ): void => {
    let candidate = driverRoadBend(from, to, fraction, side);
    let attempt = 1;
    while (rawKeys.has(`${candidate.lat},${candidate.lng}`)) {
      attempt += 1;
      candidate = driverRoadBend(from, to, fraction, side * attempt);
    }
    pushPoint(candidate);
  };
  roadWaypoints.forEach((waypoint, index) => {
    pushPoint(waypoint);
    const next = roadWaypoints[index + 1];
    if (!next) return;
    // Two opposite-side bends per leg create a curved, multi-bend road shape.
    pushBend(waypoint, next, 0.3, 1);
    pushBend(waypoint, next, 0.65, -1);
  });
  return {
    polyline,
    snapped_waypoints: waypoints,
    total_distance_m: 2094,
    total_duration_s: 190,
    total_ascent_m: 0,
    total_descent_m: 0,
    elevation_aware: false,
    is_estimate: false,
  };
}

interface ValidSnapPair {
  readonly lat: number;
  readonly lng: number;
}

function validSnapPair(lat: unknown, lng: unknown): ValidSnapPair | undefined {
  if (typeof lat !== 'number' || typeof lng !== 'number') return undefined;
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return undefined;
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return undefined;
  if (lat === 0 && lng === 0) return undefined;
  return { lat, lng };
}

function enrichDriverRide(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  const ride: Record<string, unknown> = { ...(value as Record<string, unknown>) };
  for (const prefix of ['pickup', 'dropoff'] as const) {
    const lat = ride[`${prefix}_lat`];
    const lng = ride[`${prefix}_lng`];
    if (typeof lat === 'number' && typeof lng === 'number' && Number.isFinite(lat) && Number.isFinite(lng)) {
      const snapped = driverSnappedPoint({ lat, lng });
      ride[`${prefix}_snapped_lat`] = snapped.lat;
      ride[`${prefix}_snapped_lng`] = snapped.lng;
    }
  }
  return ride;
}

function enrichDriverStop(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  const stop: Record<string, unknown> = { ...(value as Record<string, unknown>) };
  const lat = stop.lat;
  const lng = stop.lng;
  if (typeof lat === 'number' && typeof lng === 'number' && Number.isFinite(lat) && Number.isFinite(lng)) {
    const snapped = driverSnappedPoint({ lat, lng });
    stop.snapped_lat = snapped.lat;
    stop.snapped_lng = snapped.lng;
  }
  return stop;
}

function enrichDriverRidePayload(payload: unknown): unknown {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return payload;
  const next: Record<string, unknown> = { ...(payload as Record<string, unknown>) };
  if (next.ride && typeof next.ride === 'object') next.ride = enrichDriverRide(next.ride);
  if (Array.isArray(next.stops)) next.stops = next.stops.map(enrichDriverStop);
  if (next.stop && typeof next.stop === 'object') next.stop = enrichDriverStop(next.stop);
  return next;
}

function enrichDriverRideUpdatedFrame(payload: Record<string, unknown>): Record<string, unknown> {
  if (payload.type !== 'ride.updated') return payload;
  const data = payload.data;
  if (!data || typeof data !== 'object' || Array.isArray(data)) return payload;
  const nextData: Record<string, unknown> = { ...(data as Record<string, unknown>) };
  let changed = false;
  for (const key of ['pickup', 'dropoff'] as const) {
    const place = nextData[key];
    if (!place || typeof place !== 'object' || Array.isArray(place)) continue;
    const placeRecord: Record<string, unknown> = { ...(place as Record<string, unknown>) };
    const lat = placeRecord.lat;
    const lng = placeRecord.lng;
    if (typeof lat === 'number' && typeof lng === 'number' && Number.isFinite(lat) && Number.isFinite(lng)) {
      const snapped = driverSnappedPoint({ lat, lng });
      placeRecord.snapped_lat = snapped.lat;
      placeRecord.snapped_lng = snapped.lng;
      nextData[key] = placeRecord;
      changed = true;
    }
  }
  return changed ? { ...payload, data: nextData } : payload;
}

/**
 * Deterministic driver-ready snap fixture: intercepts route requests and
 * fulfills a ready snapped route (raw request body stays raw), enriches driver
 * ride/stop/pass responses with additive snapped fields, and injects additive
 * snapped fields on WS `ride.updated` pickup/dropoff PlaceInfo (including a
 * destination-change dropoff). Every other request/message passes through to
 * cmd/e2eserver.
 */
export async function installDriverSnappedRouteFixture(page: Page): Promise<void> {
  await page.route('**/api/v1/**', async (route) => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    if (
      request.method() === 'POST'
      && pathname === '/api/v1/navigation/route'
    ) {
      const body = request.postDataJSON() as DriverWaypointRouteBody;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(buildDriverReadyRoute(body)),
      });
      return;
    }
    const isDriverRide = pathname === '/api/v1/driver/rides/current'
      || pathname.startsWith('/api/v1/driver/rides/');
    if (!isDriverRide) {
      await route.continue();
      return;
    }
    const response = await route.fetch();
    if (response.status() !== 200) {
      await route.fulfill({ response });
      return;
    }
    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      await route.fulfill({ response });
      return;
    }
    const headers = { ...response.headers() };
    delete headers['content-length'];
    delete headers['content-encoding'];
    await route.fulfill({
      status: response.status(),
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify(enrichDriverRidePayload(payload)),
    });
  });

  await page.routeWebSocket(/\/ws(?:[?#]|$)/, (ws) => {
    const server = ws.connectToServer();
    server.onMessage((message) => {
      const raw = typeof message === 'string' ? message : message.toString();
      try {
        const payload = JSON.parse(raw) as Record<string, unknown>;
        const next = enrichDriverRideUpdatedFrame(payload);
        ws.send(next === payload ? raw : JSON.stringify(next));
      } catch {
        ws.send(raw);
      }
    });
  });
}

export interface DriverCurrentRideSnapshot {
  readonly ride?: {
    readonly pickup_snapped_lat?: unknown;
    readonly pickup_snapped_lng?: unknown;
  } | null;
}

/**
 * Arrival/near-pickup geofence movement targets the ride's snapped pickup when
 * the API provides a valid pair, falling back to the raw pickup when absent or
 * malformed. The server owns the geofence; this only picks where the driver
 * fix moves.
 */
export function driverArrivalPointFromRide(
  body: DriverCurrentRideSnapshot | null | undefined,
  fallbackPickup: LatLng,
): { readonly point: LatLng; readonly snapped: boolean } {
  const snapped = validSnapPair(
    body?.ride?.pickup_snapped_lat,
    body?.ride?.pickup_snapped_lng,
  );
  if (snapped) {
    return {
      point: { latitude: snapped.lat, longitude: snapped.lng },
      snapped: true,
    };
  }
  return { point: fallbackPickup, snapped: false };
}

/** Read the authoritative active ride and resolve the arrival target (snapped else raw). */
export async function driverPickupApproachPoint(
  request: APIRequestContext,
  driver: Credentials,
  fallbackPickup: LatLng,
): Promise<{ readonly point: LatLng; readonly snapped: boolean }> {
  try {
    const { token } = await apiLogin(request, driver);
    const res = await request.get(`${API_BASE_URL}/api/v1/driver/rides/current`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok()) return { point: fallbackPickup, snapped: false };
    const body = (await res.json()) as DriverCurrentRideSnapshot;
    return driverArrivalPointFromRide(body, fallbackPickup);
  } catch {
    return { point: fallbackPickup, snapped: false };
  }
}

// ---------------------------------------------------------------------------
// Honesty + money assertions
// ---------------------------------------------------------------------------

/** The hosted OpenFreeMap style and its map canvas must render on web. */
export async function expectMapAttribution(page: Page): Promise<void> {
  await expect(page.getByText(/OpenFreeMap|OpenMapTiles|OpenStreetMap/i).first()).toBeVisible({ timeout: 30_000 });
  const map = page.locator('.maplibregl-map').first();
  await expect(map).toBeVisible();
  await expect(map).toHaveCSS('position', 'relative');
  const canvas = page.locator('.maplibregl-canvas').first();
  await expect(canvas).toBeVisible();
  await expect(canvas).toHaveCSS('position', 'absolute');
  const { width, height } = await map.evaluate((element) => {
    const { width: mapWidth, height: mapHeight } = element.getBoundingClientRect();
    return { width: mapWidth, height: mapHeight };
  });
  expect(width).toBeGreaterThan(300);
  expect(height).toBeGreaterThan(300);
}

/** `is_estimate: true` is a SUCCESS state: API geometry under an explicit banner. */
export async function expectEstimateBanner(page: Page, role: 'rider' | 'driver'): Promise<void> {
  const banner = tid(page, `${role}-route-banner`);
  await expect(banner).toBeVisible({ timeout: 30_000 });
  await expect(banner).toContainText(HONESTY_LABELS.estimate);
  await expect(tid(page, `${role}-route-retry`)).toHaveCount(0);
}

/**
 * Error state: API message + Retry, and no geometry whatsoever. There is no
 * polyline testID in the contract, so the check is structural and deliberately
 * strict: no SVG polyline and no `*-polyline` testID inside the map host.
 */
export async function expectRouteError(page: Page, role: 'rider' | 'driver'): Promise<void> {
  const retry = tid(page, `${role}-route-retry`);
  await expect(retry).toBeVisible({ timeout: 30_000 });
  await expect(retry).toContainText(HONESTY_LABELS.retry);
  await expect(tid(page, `${role}-route-banner`)).toHaveCount(0);
  await expectNoRoutePolyline(page, role);
}

export async function expectNoRoutePolyline(page: Page, role: 'rider' | 'driver'): Promise<void> {
  const map = tid(page, role === 'rider' ? 'rider-home-map' : 'driver-map');
  await expect(map).toBeVisible();
  await expect(
    map.locator('[data-testid$="-polyline"], svg polyline, svg path[data-route]'),
  ).toHaveCount(0);
}

/** `eta_seconds === 300` must never be rendered as a number or a countdown. */
export async function expectEtaUnavailable(page: Page, role: 'rider' | 'driver'): Promise<void> {
  const eta = tid(page, `${role}-eta-unavailable`);
  await expect(eta).toBeVisible({ timeout: 30_000 });
  await expect(eta).toContainText(HONESTY_LABELS.etaUnavailable);
  await expect(eta).not.toContainText(/\b300\b/);
}

/**
 * The offer card has no permanent ETA-unavailable state: an unknown/omitted
 * server ETA hides the pickup/trip ETA rows and never shows the legacy sentinel.
 */
export async function expectOfferEtaHidden(page: Page): Promise<void> {
  const offer = tid(page, 'driver-offer');
  await expect(offer).toBeVisible({ timeout: 45_000 });
  await expect(tid(page, 'driver-eta-unavailable')).toHaveCount(0);
  await expect(tid(page, 'driver-offer-pickup-eta')).toHaveCount(0);
  await expect(tid(page, 'driver-offer-trip-eta')).toHaveCount(0);
  await expect(offer).not.toContainText(/\b300\b/);
}

function normalize(text: string): string {
  return text.replace(/[\u00a0\u202f]/g, ' ').replace(/\s+/g, ' ').trim();
}

/**
 * Currency comes from the API; never hardcode `$` or round to whole units.
 * Uses the same shared formatter as the apps (@poc/api-client in the contract).
 */
export function formatApiMoney(currency: string, majorUnits: number): string {
  return normalize(formatMoney(majorUnits, currency, 'en-US'));
}

/** Earnings are integer cents; rides/estimates are major units; receipts are minor units. */
export function formatApiCents(currency: string, cents: number): string {
  return normalize(formatCents(cents, currency, 'en-US'));
}

export function formatApiMinor(currency: string, minorUnits: number, exponent: number): string {
  return normalize(formatMinor(minorUnits, currency, exponent, 'en-US'));
}

// ---------------------------------------------------------------------------
// Shared web geolocation primitives (plan [e2e]_web_location_injection)
// ---------------------------------------------------------------------------

export {
  destinationPoint,
  geoDistanceMeters,
  holdLocation,
  interpolateGreatCircle,
  moveLocation,
  nudgePosition,
  openRolePair,
  normalizeOrigin,
  pinLocation,
  pinPageLocation,
  validatePosition,
} from './web-geo';
export type {
  GeoOptions,
  GeoPosition,
  HoldOptions,
  MoveOptions,
  NudgeOptions,
  PageGeolocation,
  RolePage,
  RolePair,
  RolePairOptions,
  RoleTarget,
} from './web-geo';

/**
 * Assert the visible money string equals the API amount rendered with the API
 * currency. Pass `cents` for the driver earnings ledger, `minorUnits` +
 * `minorUnitExponent` for receipts, and `majorUnits` for rides/estimates.
 */
export async function expectMoney(
  locator: Locator,
  expected: {
    currency: string;
    majorUnits?: number;
    cents?: number;
    minorUnits?: number;
    minorUnitExponent?: number;
  },
): Promise<void> {
  await expect(locator).toBeVisible();
  let formatted: string;
  if (expected.cents !== undefined) {
    formatted = formatApiCents(expected.currency, expected.cents);
  } else if (expected.minorUnits !== undefined) {
    formatted = formatApiMinor(
      expected.currency,
      expected.minorUnits,
      expected.minorUnitExponent ?? 2,
    );
  } else if (expected.majorUnits !== undefined) {
    formatted = formatApiMoney(expected.currency, expected.majorUnits);
  } else {
    throw new Error('expectMoney needs majorUnits, minorUnits or cents');
  }

  const actual = normalize(await locator.innerText());
  expect(actual, `money: expected ${formatted} in ${JSON.stringify(actual)}`).toContain(formatted);
  expect(actual, `money must keep fractional units: ${JSON.stringify(actual)}`).toMatch(/\d[.,]\d{2}\b/);
}
