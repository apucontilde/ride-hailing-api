/**
 * Driver thin loop on Expo web, driven through the committed testID contract.
 *
 * Real path: cmd/e2eserver + /ws. The driver UI does login → online → offer →
 * trip stages → receipt/earnings/rating. The rider companion creates one real
 * ride through the API; the rider UI itself is covered in rider-core.spec.ts.
 * Arrival is NOT clicked: moving the pinned fix to the ride's server-snapped
 * pickup (raw pickup fallback when absent/malformed) makes the server geofence
 * emit `driver_arrived`, exactly as the flow spec requires.
 *
 * Fixture path: `unknown-eta` rewrites `eta_seconds` on the real /ws offer
 * (keeping the socket live) from the packages/test-kit fixture value. Payment
 * flows send explicit Cash/card rides to the real e2eserver payment/earnings
 * wiring; the Cash confirmation scenario additionally rewrites only the
 * post-confirm driver detail/history GETs to an older pending snapshot to prove
 * monotonic non-regression.
 *
 * These selectors are locked in design/specs/e2e-contract.md and exercised by
 * this suite: online toggle, offer sheet/accept, trip stage/start/complete and
 * the receipt/earnings/rate controls. The app never renders an "arrived"
 * button — arrival is server-owned. A selector rename must update the contract
 * first.
 */

import { expect, test, type Browser, type BrowserContext, type Page, type Request, type Response } from '@playwright/test';
import {
  API_BASE_URL,
  DRIVER_URL,
  OFFER_SNAPSHOT_FIXTURE,
  VIEWPORT,
  apiLogin,
  createAccount,
  driverArrivalPointFromRide,
  driverEstimateWaypoints,
  driverPickupApproachPoint,
  driverReadyWaypoints,
  driverSnappedPoint,
  expectMapAttribution,
  expectMoney,
  expectOfferEtaHidden,
  expectRouteError,
  fetchDriverHistory,
  fetchDriverRide,
  fetchEarnings,
  fetchReceipt,
  installDriverSnappedRouteFixture,
  installDriverStalePendingPaymentFixture,
  installFixtureScenario,
  login,
  nudgeLocation,
  openApp,
  requestRideViaApi,
  tid,
  uniqueCredentials,
  waitForDriverLocation,
  waitForDriverOnline,
  waitForRideStatus,
  type Credentials,
  type LatLng,
} from '../helpers';

const PICKUP: LatLng = { latitude: 40.7128, longitude: -74.006 };
const DRIVER_SPOT: LatLng = { latitude: 40.713, longitude: -74.006 };
// Inside dispatch's 500 m search radius but outside the 80 m arrival gate, so
// accepting an offer starts enroute and only the later pickup fix arrives.
const DISPATCH_SPOT: LatLng = { latitude: 40.7155, longitude: -74.006 };
// Kept well outside the rider specs' dispatch radius so this test's delivered
// fixture cannot become a stale dispatch candidate for the shared e2eserver.
const LOCATOR_DRIVER_SPOT: LatLng = { latitude: 40.8, longitude: -74.2 };

interface WaypointRouteBody {
  readonly pickup_lat: number;
  readonly pickup_lng: number;
  readonly dropoff_lat: number;
  readonly dropoff_lng: number;
  readonly stops?: ReadonlyArray<{ readonly lat: number; readonly lng: number }>;
}

interface RoutePoint {
  readonly lat: number;
  readonly lng: number;
}

function polylineThroughBody(body: WaypointRouteBody): RoutePoint[] {
  const candidates: RoutePoint[] = [
    { lat: body.pickup_lat, lng: body.pickup_lng },
    ...(body.stops ?? []).map((stop) => ({ lat: stop.lat, lng: stop.lng })),
    { lat: body.dropoff_lat, lng: body.dropoff_lng },
  ];
  return candidates.filter((point, index) =>
    index === 0 || point.lat !== candidates[index - 1]?.lat || point.lng !== candidates[index - 1]?.lng);
}

function pointIndexIn(polyline: readonly RoutePoint[], lat: number, lng: number): number {
  return polyline.findIndex(
    (point) => Math.abs(point.lat - lat) < 1e-9 && Math.abs(point.lng - lng) < 1e-9,
  );
}

interface SnappedWaypoint {
  readonly raw_lat: number;
  readonly raw_lng: number;
  readonly snapped_lat?: number | null;
  readonly snapped_lng?: number | null;
}

interface CapturedRouteResponse {
  readonly body: WaypointRouteBody;
  readonly polyline: RoutePoint[];
  readonly snapped_waypoints?: readonly SnappedWaypoint[];
  readonly is_estimate?: boolean;
}

/**
 * Ready route fixture assertion: request body stays raw (driver origin,
 * pending stops, destination), response polyline starts/ends at snapped road
 * projections, and additive snapped_waypoints is the ordered pickup/stops/
 * dropoff raw+snapped array matching the emitted API shape (array order is
 * canonical; entries carry only raw/snapped coordinates).
 */
function expectReadyRouteFixture(
  entry: CapturedRouteResponse | undefined,
  expectedRaw: {
    readonly pickup: RoutePoint;
    readonly stops: readonly RoutePoint[];
    readonly dropoff: RoutePoint;
  },
): void {
  expect(entry).toBeDefined();
  if (!entry) return;
  expect(entry.is_estimate).toBe(false);
  expect(entry.body.pickup_lat).toBe(expectedRaw.pickup.lat);
  expect(entry.body.pickup_lng).toBe(expectedRaw.pickup.lng);
  expect(entry.body.dropoff_lat).toBe(expectedRaw.dropoff.lat);
  expect(entry.body.dropoff_lng).toBe(expectedRaw.dropoff.lng);
  expect((entry.body.stops ?? []).map((stop) => ({ lat: stop.lat, lng: stop.lng })))
    .toEqual(expectedRaw.stops);

  const waypoints = entry.snapped_waypoints ?? [];
  expect(waypoints).toEqual(driverReadyWaypoints(entry.body));
  const expectedRawPoints = [expectedRaw.pickup, ...expectedRaw.stops, expectedRaw.dropoff];
  expect(waypoints).toHaveLength(expectedRawPoints.length);
  expectedRawPoints.forEach((raw, index) => {
    const waypoint = waypoints[index];
    expect(Object.keys(waypoint ?? {}).sort()).toEqual([
      'raw_lat',
      'raw_lng',
      'snapped_lat',
      'snapped_lng',
    ]);
    const snapped = driverSnappedPoint(raw);
    expect(waypoint?.raw_lat).toBe(raw.lat);
    expect(waypoint?.raw_lng).toBe(raw.lng);
    expect(waypoint?.snapped_lat).toBeCloseTo(snapped.lat, 9);
    expect(waypoint?.snapped_lng).toBeCloseTo(snapped.lng, 9);
    expect(waypoint?.snapped_lat).not.toBe(waypoint?.raw_lat);
    expect(waypoint?.snapped_lng).not.toBe(waypoint?.raw_lng);
  });

  const polyline = entry.polyline;
  expect(polyline.length).toBeGreaterThanOrEqual(2);
  // Realistic road geometry is multi-bend: every leg contributes extra points
  // beyond the ordered snapped waypoints.
  expect(polyline.length).toBeGreaterThanOrEqual(expectedRawPoints.length + 2);
  const originSnap = driverSnappedPoint(expectedRaw.pickup);
  const dropoffSnap = driverSnappedPoint(expectedRaw.dropoff);
  expect(polyline[0]).toEqual(originSnap);
  expect(polyline[polyline.length - 1]).toEqual(dropoffSnap);
  // No raw request pin is drawn on a ready road route.
  expect(pointIndexIn(polyline, expectedRaw.pickup.lat, expectedRaw.pickup.lng)).toBe(-1);
  expect(pointIndexIn(polyline, expectedRaw.dropoff.lat, expectedRaw.dropoff.lng)).toBe(-1);
  let previousStopIndex = 0;
  for (const stop of expectedRaw.stops) {
    const snapped = driverSnappedPoint(stop);
    const stopIndex = pointIndexIn(polyline, snapped.lat, snapped.lng);
    expect(stopIndex).toBeGreaterThan(previousStopIndex);
    previousStopIndex = stopIndex;
    expect(pointIndexIn(polyline, stop.lat, stop.lng)).toBe(-1);
  }
  // One destination marker/polyline endpoint only (never appended as a stop).
  expect(polyline.filter((point) => point.lat === dropoffSnap.lat && point.lng === dropoffSnap.lng))
    .toHaveLength(1);
}

async function newDriverContext(browser: Browser): Promise<BrowserContext> {
  return browser.newContext({
    viewport: VIEWPORT,
    locale: 'en-US',
    permissions: ['geolocation'],
    geolocation: DRIVER_SPOT,
  });
}

async function cancelRideAsRider(
  request: Parameters<typeof apiLogin>[0],
  rider: Credentials,
  rideId: string,
): Promise<void> {
  const { token } = await apiLogin(request, rider);
  await request.post(`${API_BASE_URL}/api/v1/rides/${rideId}/cancel`, {
    headers: {
      Authorization: `Bearer ${token}`,
      'Idempotency-Key': `e2e-cleanup-cancel-${rideId}-${Date.now()}`,
    },
    data: { reason_code: 'rider_changed_plan' },
  });
}

async function setDriverOffline(
  request: Parameters<typeof apiLogin>[0],
  driver: Credentials,
): Promise<void> {
  const { token } = await apiLogin(request, driver);
  await request.put(`${API_BASE_URL}/api/v1/driver/me/status`, {
    headers: { Authorization: `Bearer ${token}` },
    data: { status: 'offline' },
  });
}

/** Login + go online through the UI; the server reads are sync points only. */
async function goOnlineThroughUiAt(
  page: Page,
  context: BrowserContext,
  driver: Credentials,
  request: Parameters<typeof waitForDriverOnline>[0],
  driverSpot: LatLng,
  dispatchSpot: LatLng,
): Promise<void> {
  await openApp(page, DRIVER_URL, driverSpot);
  await login(page, 'driver', driver);
  await expect(tid(page, 'driver-map')).toBeVisible();
  await expectMapAttribution(page);

  await tid(page, 'driver-online-toggle').click();
  await waitForDriverOnline(request, driver);
  // A stationary driver still needs a fresh driver_positions row for dispatch.
  // Wait for the dispatch spot itself (not the earlier start row), so the
  // accepted ride starts enroute outside the arrival gate.
  await nudgeLocation(context, dispatchSpot);
  await waitForDriverLocation(request, driver, 30_000, dispatchSpot);
}

async function goOnlineThroughUi(
  page: Page,
  context: BrowserContext,
  driver: Credentials,
  request: Parameters<typeof waitForDriverOnline>[0],
): Promise<void> {
  return goOnlineThroughUiAt(page, context, driver, request, DRIVER_SPOT, DISPATCH_SPOT);
}

// Payment flow tests use an isolated far cluster so stale online
// drivers from earlier specs cannot capture the dispatch offer.
const PAYMENTS_PICKUP = { lat: 40.9, lng: -74.2 };
const PAYMENTS_DROPOFF = { lat: 40.95, lng: -74.15 };
const PAYMENTS_DRIVER_START: LatLng = { latitude: 40.9025, longitude: -74.2 };
const PAYMENTS_DISPATCH_SPOT: LatLng = { latitude: 40.903, longitude: -74.2 };

/** Drive one explicit Cash/Card ride through the real UI to the receipt. */
async function completeRideToReceipt(
  page: Page,
  context: BrowserContext,
  driver: Credentials,
  request: Parameters<typeof waitForDriverOnline>[0],
  rider: Credentials,
  paymentMethod: 'cash' | 'card',
): Promise<string> {
  await goOnlineThroughUiAt(
    page,
    context,
    driver,
    request,
    PAYMENTS_DRIVER_START,
    PAYMENTS_DISPATCH_SPOT,
  );
  const rideId = await requestRideViaApi(request, rider, {
    pickup: PAYMENTS_PICKUP,
    dropoff: PAYMENTS_DROPOFF,
    paymentMethod,
  });
  await expect(tid(page, 'driver-offer')).toBeVisible({ timeout: 45_000 });
  await tid(page, 'driver-offer-accept').click();
  await expect(tid(page, 'driver-trip')).toBeVisible({ timeout: 45_000 });
  const arrival = await driverPickupApproachPoint(request, driver, {
    latitude: PAYMENTS_PICKUP.lat,
    longitude: PAYMENTS_PICKUP.lng,
  });
  await nudgeLocation(context, arrival.point);
  await waitForRideStatus(request, driver, ['driver_arrived'], 45_000);
  await expect(tid(page, 'driver-trip-start')).toBeVisible({ timeout: 45_000 });
  await tid(page, 'driver-trip-start').click();
  await expect(tid(page, 'driver-trip-stage-in-progress')).toBeVisible({ timeout: 45_000 });
  await tid(page, 'driver-trip-complete').click();
  await expect(tid(page, 'driver-receipt')).toBeVisible({ timeout: 45_000 });
  return rideId;
}

async function openDriverSection(
  page: Page,
  section: 'home' | 'history' | 'earnings',
): Promise<void> {
  await tid(page, 'driver-menu-open').click();
  await expect(tid(page, 'driver-menu')).toBeVisible();
  const item = tid(page, `driver-menu-item-${section}`);
  await expect(item).toBeVisible();
  await item.click();
  await expect(tid(page, 'driver-menu')).toHaveCount(0);
}

test.describe('driver core loop — Expo web', () => {
  test('login → online → offer → trip stages → receipt/earnings/rate', async ({ browser, request }) => {
    test.slow();
    const rider = await createAccount(request, uniqueCredentials('rider'));
    const driver = await createAccount(request, uniqueCredentials('driver'));
    const context = await newDriverContext(browser);
    try {
      const page = await context.newPage();
      await goOnlineThroughUi(page, context, driver, request);

      // Explicit card ride: this core loop stays read-only/no-window and keeps
      // the platform earnings path isolated from the Cash confirmation flow.
      await requestRideViaApi(request, rider, { paymentMethod: 'card' });

      await expect(tid(page, 'driver-offer')).toBeVisible({ timeout: 45_000 });
      await expect(tid(page, 'driver-offer-accept')).toBeVisible();
      await tid(page, 'driver-offer-accept').click();

      await expect(tid(page, 'driver-trip')).toBeVisible({ timeout: 45_000 });
      await expect(tid(page, 'driver-map-locator')).toBeVisible();
      await expect(tid(page, 'driver-trip-stage')).toContainText(/accepted|en route/i);

      // Force a fresh fix at the server-snapped pickup (raw fallback when the
      // ride has no valid snapped pair); geolocator does not re-emit while
      // stationary, and the server (not a UI button) owns driver_arrived.
      const arrival = await driverPickupApproachPoint(request, driver, PICKUP);
      await nudgeLocation(context, arrival.point);

      // Server-owned arrival: the app pushes the moved fix; no UI button.
      await waitForRideStatus(request, driver, ['driver_arrived'], 45_000);
      await expect(tid(page, 'driver-trip-stage')).toContainText(/at pickup/i, { timeout: 45_000 });

      await tid(page, 'driver-trip-start').click();
      await expect(tid(page, 'driver-trip-stage')).toContainText(/in progress/i, { timeout: 45_000 });

      await tid(page, 'driver-trip-complete').click();
      await expect(tid(page, 'driver-receipt')).toBeVisible({ timeout: 45_000 });
      const { totalMinor, currency, minorUnitExponent } = await fetchReceipt(request, rider);
      await expectMoney(tid(page, 'driver-receipt-total'), {
        minorUnits: totalMinor,
        minorUnitExponent,
        currency,
      });
      await expect(tid(page, 'driver-receipt-total')).toHaveCount(1);
      await expect(tid(page, 'driver-earnings-today')).toContainText(/Today|Not reported/i);

      await expect(tid(page, 'driver-earnings')).toBeVisible({ timeout: 45_000 });
      const earnings = await fetchEarnings(request, driver);
      await expectMoney(tid(page, 'driver-earnings'), {
        cents: earnings.availableCents,
        currency: earnings.currency,
      });
      await expect(tid(page, 'driver-earnings-month')).toContainText(/This month/i);

      await tid(page, 'driver-rate-rider').click();
      await tid(page, 'driver-rate-score-5').click();
      await tid(page, 'driver-rate-comment').fill('Smooth and professional');
      await tid(page, 'driver-rate-submit').click();
      await expect(tid(page, 'driver-rating-submitted')).toBeVisible();
      await expect(tid(page, 'driver-earnings')).toBeVisible();
    } finally {
      await context.close();
    }
  });

  test('cash completion prompt → Not now → history reopen/confirm updates receipt/history/earnings without stale regression', async ({ browser, request }) => {
    test.slow();
    const rider = await createAccount(request, uniqueCredentials('rider'));
    const driver = await createAccount(request, uniqueCredentials('driver'));
    const context = await newDriverContext(browser);
    try {
      const page = await context.newPage();
      const rideId = await completeRideToReceipt(page, context, driver, request, rider, 'cash');

      const receiptForTotal = await fetchReceipt(request, rider);
      const prompt = tid(page, 'driver-payment-received');
      await expect(prompt).toBeVisible({ timeout: 45_000 });
      await expect(prompt).toContainText('Cash');
      await expect(prompt).toContainText(
        'Pay the driver directly. The app only records that payment was received.',
      );
      await expectMoney(tid(page, 'driver-payment-received-total'), {
        minorUnits: receiptForTotal.totalMinor,
        minorUnitExponent: receiptForTotal.minorUnitExponent,
        currency: receiptForTotal.currency,
      });
      await expect(tid(page, 'driver-payment-received-confirm')).toContainText('Payment received');
      await expect(tid(page, 'driver-payment-received-not-now')).toContainText('Not now');
      await expect(tid(page, 'driver-payment-received-confirmed')).toHaveCount(0);
      await expect.poll(async () => (await fetchDriverRide(request, driver, rideId)).paymentStatus)
        .toBe('pending');

      await tid(page, 'driver-payment-received-not-now').click();
      await expect(prompt).toHaveCount(0);
      await expect(tid(page, 'driver-receipt-payment-method')).toContainText('Cash');
      await expect(tid(page, 'driver-receipt-payment-status')).toContainText('Payment pending');
      await expect(tid(page, 'driver-receipt')).toContainText(
        'Pay the driver directly. The driver confirms receipt in their app.',
      );
      const receiptAction = tid(page, 'driver-receipt-payment-received');
      await expect(receiptAction).toBeVisible();
      await expect(receiptAction).toContainText('Payment received');

      await openDriverSection(page, 'history');
      await expect(tid(page, 'driver-history')).toBeVisible({ timeout: 45_000 });
      const row = tid(page, `driver-history-row-${rideId}`);
      await expect(row).toBeVisible({ timeout: 45_000 });
      await expect(row).toHaveAttribute('aria-label', /Cash · Payment pending/);
      const rowStatus = tid(page, `driver-history-payment-status-${rideId}`);
      await expect(rowStatus).toContainText('Cash · Payment pending');
      const rowAction = tid(page, `driver-history-payment-received-${rideId}`);
      await expect(rowAction).toBeVisible();
      await expect(rowAction).toContainText('Payment received');
      // Not now suppresses the automatic prompt while browsing History.
      await expect(tid(page, 'driver-payment-received')).toHaveCount(0);

      await row.click();
      await expect(tid(page, 'driver-history-detail-payment')).toBeVisible();
      await expect(tid(page, 'driver-history-detail-payment-method')).toContainText('Cash');
      await expect(tid(page, 'driver-history-detail-payment-status')).toContainText('Payment pending');
      const detailAction = tid(page, 'driver-history-detail-payment-received');
      await expect(detailAction).toBeVisible();

      const beforeConfirm = await fetchDriverRide(request, driver, rideId);
      expect(beforeConfirm.paymentStatus).toBe('pending');
      const staleFixture = await installDriverStalePendingPaymentFixture(
        page,
        rideId,
        beforeConfirm.version ?? 1,
      );
      expect(staleFixture.stats.confirm).toBe(0);

      await detailAction.click();
      await expect(prompt).toBeVisible();
      await expectMoney(tid(page, 'driver-payment-received-total'), {
        minorUnits: receiptForTotal.totalMinor,
        minorUnitExponent: receiptForTotal.minorUnitExponent,
        currency: receiptForTotal.currency,
      });
      expect(staleFixture.stats.confirm).toBe(0);

      const confirmResponsePromise = page.waitForResponse((response) =>
        response.url().endsWith(`/api/v1/driver/rides/${rideId}/payment/received`)
        && response.request().method() === 'POST',
      );
      await tid(page, 'driver-payment-received-confirm').click();
      const confirmResponse = await confirmResponsePromise;
      expect(confirmResponse.status()).toBe(200);
      expect(confirmResponse.request().headers()['idempotency-key']).toBeTruthy();
      const confirmBody = await confirmResponse.json() as {
        ride?: {
          payment_status?: string;
          payment_method_type?: string;
          payment_paid_at?: string | null;
          version?: number;
        };
        stops?: unknown;
      };
      expect(confirmBody.ride?.payment_status).toBe('paid');
      expect(confirmBody.ride?.payment_method_type).toBe('cash');
      expect(confirmBody.ride?.payment_paid_at).toBeTruthy();
      expect(Array.isArray(confirmBody.stops)).toBe(true);
      const headerVersion = confirmResponse.headers()['x-entity-version'];
      expect(headerVersion).toBeTruthy();
      if (beforeConfirm.version !== undefined && confirmBody.ride?.version !== undefined) {
        expect(confirmBody.ride.version).toBeGreaterThan(beforeConfirm.version);
        expect(headerVersion).toBe(String(confirmBody.ride.version));
      }
      expect(staleFixture.stats.confirm).toBe(1);

      await expect(prompt).toHaveCount(0, { timeout: 30_000 });
      // The post-confirm detail refresh was served a stale pending snapshot;
      // the monotonic merge must keep the ride Payment received.
      await expect.poll(() => staleFixture.stats.detail, { timeout: 30_000 }).toBeGreaterThan(0);
      await expect(rowStatus).toContainText('Cash · Payment received');
      await expect(rowStatus).not.toContainText('Payment pending');
      await expect(rowAction).toHaveCount(0);
      await expect(tid(page, 'driver-history-detail-payment-status')).toContainText('Payment received');
      await expect(tid(page, 'driver-history-detail-payment-received')).toHaveCount(0);
      const historyAfter = await fetchDriverHistory(request, driver);
      const serverHistoryRow = historyAfter.find((ride) => ride.id === rideId);
      expect(serverHistoryRow?.payment_status).toBe('paid');
      expect(serverHistoryRow?.payment_method_type).toBe('cash');

      await openDriverSection(page, 'earnings');
      await expect(tid(page, 'driver-earnings-screen')).toBeVisible({ timeout: 45_000 });
      const earnings = await fetchEarnings(request, driver);
      expect(earnings.cashPendingCents).toBe(0);
      expect(earnings.cashConfirmedCents).toBeGreaterThan(0);
      expect(earnings.cashTotalCents).toBe(earnings.cashConfirmedCents);
      expect(earnings.availableCents).toBe(0);
      const cashSection = tid(page, 'driver-earnings-cash-section');
      await expect(cashSection).toBeVisible({ timeout: 45_000 });
      await expect(cashSection).toContainText(
        'Pay the driver directly. The app only records that payment was received.',
      );
      await expect(cashSection).toContainText(
        'Paid directly — not part of Available/withdrawable.',
      );
      await expectMoney(tid(page, 'driver-earnings-cash-total'), {
        cents: earnings.cashTotalCents,
        currency: earnings.currency,
      });
      await expectMoney(tid(page, 'driver-earnings-cash-pending'), {
        cents: earnings.cashPendingCents,
        currency: earnings.currency,
      });
      await expectMoney(tid(page, 'driver-earnings-cash-confirmed'), {
        cents: earnings.cashConfirmedCents,
        currency: earnings.currency,
      });
      await expectMoney(tid(page, 'driver-earnings'), {
        cents: earnings.availableCents,
        currency: earnings.currency,
      });
      await expect(page.getByRole('button', { name: 'Withdraw' })).toHaveCount(0);

      await openDriverSection(page, 'home');
      await expect(tid(page, 'driver-receipt')).toBeVisible({ timeout: 45_000 });
      await expect(tid(page, 'driver-receipt-payment-method')).toContainText('Cash');
      await expect(tid(page, 'driver-receipt-payment-status')).toContainText('Payment received');
      await expect(tid(page, 'driver-receipt-payment-received')).toHaveCount(0);
      await expect(tid(page, 'driver-receipt')).not.toContainText(
        'Pay the driver directly. The driver confirms receipt in their app.',
      );
      await expectMoney(tid(page, 'driver-receipt-total'), {
        minorUnits: receiptForTotal.totalMinor,
        minorUnitExponent: receiptForTotal.minorUnitExponent,
        currency: receiptForTotal.currency,
      });

      const confirmedRide = await fetchDriverRide(request, driver, rideId);
      expect(confirmedRide.status).toBe('completed');
      expect(confirmedRide.paymentStatus).toBe('paid');
      expect(confirmedRide.paymentMethodType).toBe('cash');
      expect(confirmedRide.paymentPaidAt).toBeTruthy();
      if (beforeConfirm.version !== undefined && confirmedRide.version !== undefined) {
        expect(confirmedRide.version).toBeGreaterThan(beforeConfirm.version);
      }
    } finally {
      await setDriverOffline(request, driver).catch(() => undefined);
      await context.close();
    }
  });

  test('card ride keeps payment read-only, hides the Cash window and blocks post-completion method switch', async ({ browser, request }) => {
    test.slow();
    const rider = await createAccount(request, uniqueCredentials('rider'));
    const driver = await createAccount(request, uniqueCredentials('driver'));
    const context = await newDriverContext(browser);
    try {
      const page = await context.newPage();
      const rideId = await completeRideToReceipt(page, context, driver, request, rider, 'card');

      const method = tid(page, 'driver-receipt-payment-method');
      await expect(method).toBeVisible({ timeout: 45_000 });
      await expect(method).toContainText('Saved payment method');
      await expect(tid(page, 'driver-receipt-payment-status')).toContainText('Payment pending');
      await expect(tid(page, 'driver-receipt-payment-received')).toHaveCount(0);
      await expect(tid(page, 'driver-payment-received')).toHaveCount(0);
      await expect(tid(page, 'driver-receipt')).not.toContainText(
        'Pay the driver directly. The driver confirms receipt in their app.',
      );

      const ride = await fetchDriverRide(request, driver, rideId);
      expect(ride.status).toBe('completed');
      expect(ride.paymentMethodType).toBe('card');
      expect(ride.paymentStatus).toBe('pending');

      // No payment-method switch after completion: the API rejects the attempt
      // and the driver app offers no switch affordance/window for card rides.
      const { token } = await apiLogin(request, rider);
      const switchAttempt = await request.put(`${API_BASE_URL}/api/v1/rides/${rideId}/payment`, {
        headers: {
          Authorization: `Bearer ${token}`,
          'Idempotency-Key': `e2e-switch-${rideId}-${Date.now()}`,
        },
        data: { payment_method_type: 'cash' },
      });
      expect(switchAttempt.status()).toBe(409);
      const switchBody = await switchAttempt.json() as { error?: { code?: string } };
      expect(switchBody.error?.code).toBe('CONFLICT');

      await openDriverSection(page, 'history');
      await expect(tid(page, 'driver-history')).toBeVisible({ timeout: 45_000 });
      const row = tid(page, `driver-history-row-${rideId}`);
      await expect(row).toBeVisible({ timeout: 45_000 });
      await expect(row).toHaveAttribute('aria-label', /Saved payment method · Payment pending/);
      const rowStatus = tid(page, `driver-history-payment-status-${rideId}`);
      await expect(rowStatus).toContainText('Saved payment method · Payment pending');
      await expect(tid(page, `driver-history-payment-received-${rideId}`)).toHaveCount(0);
      await expect(tid(page, 'driver-payment-received')).toHaveCount(0);

      await row.click();
      await expect(tid(page, 'driver-history-detail-payment-method'))
        .toContainText('Saved payment method');
      await expect(tid(page, 'driver-history-detail-payment-status'))
        .toContainText('Payment pending');
      await expect(tid(page, 'driver-history-detail-payment-received')).toHaveCount(0);
    } finally {
      await setDriverOffline(request, driver).catch(() => undefined);
      await context.close();
    }
  });

  test('map locator is present online and never mutates dispatch or API state', async ({ browser, request }) => {
    const driver = await createAccount(request, uniqueCredentials('driver'));
    const context = await newDriverContext(browser);
    try {
      const page = await context.newPage();
      await openApp(page, DRIVER_URL, LOCATOR_DRIVER_SPOT);
      await login(page, 'driver', driver);
      await expect(tid(page, 'driver-map')).toBeVisible();
      await expectMapAttribution(page);
      await tid(page, 'driver-online-toggle').click();
      await waitForDriverOnline(request, driver);
      await waitForDriverLocation(request, driver);

      const locator = tid(page, 'driver-map-locator');
      await expect(locator).toBeVisible();
      await expect(locator).toBeInViewport();
      await expect(locator).toHaveAttribute('role', 'button');
      await expect(locator).toHaveAttribute('aria-label', 'Center on current location');
      const box = await locator.boundingBox();
      expect(box?.height ?? 0).toBeGreaterThanOrEqual(56);
      expect(box?.width ?? 0).toBeGreaterThanOrEqual(56);

      const writes: string[] = [];
      const onRequest = (outgoing: Request): void => {
        if (
          outgoing.url().includes('/api/v1/')
          && !['GET', 'HEAD', 'OPTIONS'].includes(outgoing.method())
        ) {
          writes.push(`${outgoing.method()} ${outgoing.url()}`);
        }
      };
      page.on('request', onRequest);
      try {
        await locator.click();
        await locator.click();
        await page.waitForTimeout(400);
        await expect(tid(page, 'driver-online')).toBeVisible();
        await expect(tid(page, 'driver-offer')).toHaveCount(0);
        await expect(tid(page, 'driver-trip')).toHaveCount(0);
        expect(writes).toEqual([]);
      } finally {
        page.off('request', onRequest);
      }

      // Leave the shared in-memory e2eserver server clean for later dispatch specs.
      await tid(page, 'driver-online-toggle').click();
      await expect(tid(page, 'driver-online-toggle')).toContainText('Go online');
    } finally {
      await context.close();
    }
  });

  test('appearance supports system, manual override and persistence', async ({ browser, request }) => {
    const context = await newDriverContext(browser);
    try {
      const page = await context.newPage();
      await openApp(page, DRIVER_URL, DRIVER_SPOT);
      await page.emulateMedia({ colorScheme: 'light' });
      await login(page, 'driver', await createAccount(request, uniqueCredentials('driver')));

      await tid(page, 'driver-menu-open').click();
      await expect(tid(page, 'driver-menu-appearance-settings')).toBeVisible();
      await tid(page, 'driver-menu-appearance-light').click();
      await expect(tid(page, 'driver-app-root')).toHaveAttribute('data-appearance', 'light');

      await page.reload();
      await expect(tid(page, 'driver-online')).toBeVisible({ timeout: 45_000 });
      await expect(tid(page, 'driver-app-root')).toHaveAttribute('data-appearance', 'light');
      await tid(page, 'driver-menu-open').click();
      await expect(tid(page, 'driver-menu-appearance-settings')).toBeVisible();

      await tid(page, 'driver-menu-appearance-system').click();
      await page.emulateMedia({ colorScheme: 'dark' });
      await expect(tid(page, 'driver-app-root')).toHaveAttribute('data-appearance', 'dark');
    } finally {
      await context.close();
    }
  });

  test('a pass stays explicit and offer actions fit 390x844 and 412x915', async ({ browser, request }) => {
    for (const viewport of [{ width: 390, height: 844 }, { width: 412, height: 915 }]) {
      const rider = await createAccount(request, uniqueCredentials('rider'));
      const driver = await createAccount(request, uniqueCredentials('driver'));
      const context = await newDriverContext(browser);
      try {
        const page = await context.newPage();
        await page.setViewportSize(viewport);
        await goOnlineThroughUi(page, context, driver, request);
        await requestRideViaApi(request, rider, { paymentMethod: 'cash' });

        await expect(tid(page, 'driver-offer')).toBeVisible({ timeout: 45_000 });
        const accept = tid(page, 'driver-offer-accept');
        const pass = tid(page, 'driver-offer-pass');
        await expect(accept).toBeInViewport();
        await expect(pass).toBeInViewport();

        const acceptBox = await accept.boundingBox();
        const passBox = await pass.boundingBox();
        expect(acceptBox?.height ?? 0).toBeGreaterThanOrEqual(56);
        expect(passBox?.height ?? 0).toBeGreaterThanOrEqual(56);

        await pass.click();
        await expect(tid(page, 'driver-offer')).toHaveCount(0);
      } finally {
        await context.close();
      }
    }
  });

  test('trip state rail and primary actions fit 390x844 and 412x915', async ({ browser, request }) => {
    test.slow();
    for (const viewport of [{ width: 390, height: 844 }, { width: 412, height: 915 }]) {
      const rider = await createAccount(request, uniqueCredentials('rider'));
      const driver = await createAccount(request, uniqueCredentials('driver'));
      const context = await newDriverContext(browser);
      try {
        const page = await context.newPage();
        await page.setViewportSize(viewport);
        await goOnlineThroughUi(page, context, driver, request);
        await requestRideViaApi(request, rider, { paymentMethod: 'card' });

        await tid(page, 'driver-offer-accept').click();
        await expect(tid(page, 'driver-trip-stage-enroute')).toContainText(/en route/i, { timeout: 45_000 });
        const locationAction = tid(page, 'driver-trip-location-status');
        await expect(locationAction).toBeInViewport();
        expect((await locationAction.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(56);

        const arrival = await driverPickupApproachPoint(request, driver, PICKUP);
        await nudgeLocation(context, arrival.point);
        await waitForRideStatus(request, driver, ['driver_arrived'], 45_000);
        await expect(tid(page, 'driver-trip-stage-arrived')).toContainText(/at pickup/i, { timeout: 45_000 });
        const startAction = tid(page, 'driver-trip-start');
        await expect(startAction).toBeInViewport();
        expect((await startAction.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(56);

        await startAction.click();
        await expect(tid(page, 'driver-trip-stage-in-progress')).toContainText(/ride in progress/i, { timeout: 45_000 });
        const completeAction = tid(page, 'driver-trip-complete');
        await expect(completeAction).toBeInViewport();
        expect((await completeAction.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(56);

        await completeAction.click();
        await expect(tid(page, 'driver-trip-stage-completed')).toContainText(/trip complete/i, { timeout: 45_000 });
        const completedAction = tid(page, 'driver-trip-completed-action');
        await expect(completedAction).toBeInViewport();
        expect((await completedAction.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(56);
        await expect(tid(page, 'driver-receipt-total')).toBeInViewport();
        await tid(page, 'driver-earnings').scrollIntoViewIfNeeded();
        await expect(tid(page, 'driver-earnings')).toBeInViewport();
        await expect(tid(page, 'driver-earnings-today')).toBeVisible();
        await expect(tid(page, 'driver-earnings-month')).toContainText(/This month/i);
        await expect(tid(page, 'driver-receipt')).not.toContainText(/LEDGER|INTEGER CENTS/i);

        const rateAction = tid(page, 'driver-rate-rider');
        await expect(rateAction).toBeInViewport();
        expect((await rateAction.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(56);
        await rateAction.click();
        const scoreAction = tid(page, 'driver-rate-score-5');
        await expect(scoreAction).toBeInViewport();
        expect((await scoreAction.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(56);
        const submitAction = tid(page, 'driver-rate-submit');
        await expect(submitAction).toBeInViewport();
        expect((await submitAction.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(56);
      } finally {
        await context.close();
      }
    }
  });

  test('multi-stop trip shows pending stops on route and map and passing a stop removes it', async ({ browser, request }) => {
    test.slow();
    const rider = await createAccount(request, uniqueCredentials('rider'));
    const driver = await createAccount(request, uniqueCredentials('driver'));
    const context = await newDriverContext(browser);
    try {
      const page = await context.newPage();
      const routeBodies: Array<Record<string, unknown>> = [];
      page.on('request', (outgoing: Request) => {
        if (outgoing.method() === 'POST' && outgoing.url().includes('/api/v1/navigation/route')) {
          try {
            routeBodies.push(outgoing.postDataJSON() as Record<string, unknown>);
          } catch {
            // Ignore non-JSON diagnostic requests.
          }
        }
      });
      const routeResponses: CapturedRouteResponse[] = [];
      const captureRouteResponse = async (response: Response): Promise<void> => {
        if (
          response.request().method() !== 'POST'
          || !response.url().includes('/api/v1/navigation/route')
          || response.status() !== 200
        ) return;
        try {
          const body = response.request().postDataJSON() as WaypointRouteBody;
          const payload = await response.json() as {
            polyline?: RoutePoint[];
            snapped_waypoints?: SnappedWaypoint[];
            is_estimate?: boolean;
          };
          if (Array.isArray(payload.polyline)) {
            routeResponses.push({
              body,
              polyline: payload.polyline,
              ...(payload.snapped_waypoints === undefined ? {} : { snapped_waypoints: payload.snapped_waypoints }),
              ...(payload.is_estimate === undefined ? {} : { is_estimate: payload.is_estimate }),
            });
          }
        } catch {
          // Ignore responses whose body is unavailable during teardown.
        }
      };
      page.on('response', (response) => { void captureRouteResponse(response); });
      // Ready fixture: raw request bodies, snapped response endpoints/geometry,
      // additive snapped_waypoints and snapped driver ride/stop/WS fields.
      await installDriverSnappedRouteFixture(page);

      await goOnlineThroughUi(page, context, driver, request);
      const stops = [
        { lat: 40.725, lng: -74.0, address: 'E2E Stop One' },
        { lat: 40.735, lng: -73.995, address: 'E2E Stop Two' },
      ];
      await requestRideViaApi(request, rider, {
        pickup: { lat: 40.7128, lng: -74.006 },
        dropoff: { lat: 40.758, lng: -73.9855 },
        stops,
        paymentMethod: 'card',
      });

      await expect(tid(page, 'driver-offer')).toBeVisible({ timeout: 45_000 });
      await tid(page, 'driver-offer-accept').click();
      await expect(tid(page, 'driver-trip')).toBeVisible({ timeout: 45_000 });
      // Wait for the post-accept detail (addresses + typed stops) to load while
      // still enroute: stops must not be previewed before in_progress.
      await expect(tid(page, 'driver-trip')).toContainText('E2E Pickup', { timeout: 45_000 });
      await expect(tid(page, 'driver-trip')).toContainText('E2E Destination Plaza', { timeout: 45_000 });
      await expect(tid(page, 'driver-trip-stops')).toHaveCount(0);
      await expect(tid(page, 'driver-trip-stop-1')).toHaveCount(0);
      await expect(tid(page, 'driver-map-marker-stop-1')).toHaveCount(0);
      await expect(tid(page, 'driver-map-marker-stop-2')).toHaveCount(0);
      await expect(tid(page, 'driver-map-marker-pickup')).toBeVisible();
      await expect(tid(page, 'driver-map-marker-destination')).toHaveCount(1);
      await expect.poll(() => routeBodies.length).toBeGreaterThan(0);
      expect(routeBodies.every((body) => !Array.isArray(body.stops) || body.stops.length === 0)).toBe(true);
      await expect.poll(() => routeResponses.length).toBeGreaterThan(0);
      const enrouteRoute = routeResponses.find((entry) =>
        !Array.isArray(entry.body.stops) || entry.body.stops.length === 0);
      expect(enrouteRoute).toBeDefined();
      if (enrouteRoute) {
        expect(enrouteRoute.is_estimate).toBe(false);
        const enroutePolyline = enrouteRoute.polyline;
        expect(enroutePolyline[0]).toEqual(driverSnappedPoint({
          lat: enrouteRoute.body.pickup_lat,
          lng: enrouteRoute.body.pickup_lng,
        }));
        expect(enroutePolyline[enroutePolyline.length - 1]).toEqual(driverSnappedPoint({
          lat: enrouteRoute.body.dropoff_lat,
          lng: enrouteRoute.body.dropoff_lng,
        }));
      }

      const arrival = await driverPickupApproachPoint(request, driver, PICKUP);
      await nudgeLocation(context, arrival.point);
      await waitForRideStatus(request, driver, ['driver_arrived'], 45_000);
      await expect(tid(page, 'driver-trip-start')).toBeVisible({ timeout: 45_000 });
      await tid(page, 'driver-trip-start').click();
      await expect(tid(page, 'driver-trip-stage-in-progress')).toBeVisible({ timeout: 45_000 });

      await expect(tid(page, 'driver-trip-stops')).toBeVisible({ timeout: 30_000 });
      await expect(tid(page, 'driver-trip-stop-1')).toContainText('Stop 1');
      await expect(tid(page, 'driver-trip-stop-1')).toContainText('E2E Stop One');
      await expect(tid(page, 'driver-trip-stop-1')).toContainText('Next stop');
      await expect(tid(page, 'driver-trip-stop-2')).toContainText('Stop 2');
      await expect(tid(page, 'driver-trip-stop-2')).toContainText('E2E Stop Two');
      await expect(tid(page, 'driver-trip-stop-2')).not.toContainText('Next stop');
      // Destination sentinel is never a stop row/marker; the destination marker renders once.
      await expect(tid(page, 'driver-trip-stop-3')).toHaveCount(0);
      await expect(tid(page, 'driver-map-marker-stop-3')).toHaveCount(0);
      await expect(tid(page, 'driver-map-marker-pickup')).toBeVisible();
      await expect(tid(page, 'driver-map-marker-destination')).toHaveCount(1);
      await expect(tid(page, 'driver-map-marker-stop-1')).toBeVisible();
      await expect(tid(page, 'driver-map-marker-stop-2')).toBeVisible();
      const rawOrigin = { lat: arrival.point.latitude, lng: arrival.point.longitude };
      const rawStopOne = { lat: 40.725, lng: -74.0 };
      const rawStopTwo = { lat: 40.735, lng: -73.995 };
      const rawStops = [rawStopOne, rawStopTwo];
      const rawDropoff = { lat: 40.758, lng: -73.9855 };
      await expect.poll(() => routeBodies.some((body) => {
        const bodyStops = body.stops as Array<{ lat?: number; lng?: number }> | undefined;
        return Array.isArray(bodyStops)
          && bodyStops.length === 2
          && bodyStops[0]?.lat === 40.725
          && bodyStops[1]?.lat === 40.735
          && body.dropoff_lat === 40.758
          && body.pickup_lat === rawOrigin.lat
          && body.pickup_lng === rawOrigin.lng;
      })).toBe(true);
      await expect.poll(() => routeResponses.some((entry) => {
        const entryStops = entry.body.stops;
        return Array.isArray(entryStops)
          && entryStops.length === 2
          && entryStops[0]?.lat === 40.725
          && entryStops[1]?.lat === 40.735
          && entry.body.dropoff_lat === 40.758;
      })).toBe(true);
      const inProgressRoute = routeResponses.find((entry) =>
        Array.isArray(entry.body.stops)
        && entry.body.stops.length === 2
        && entry.body.stops[0]?.lat === 40.725
        && entry.body.dropoff_lat === 40.758);
      expectReadyRouteFixture(inProgressRoute, {
        pickup: rawOrigin,
        stops: rawStops,
        dropoff: rawDropoff,
      });

      const passButton = tid(page, 'driver-trip-pass-stop');
      await expect(passButton).toBeVisible();
      await expect(passButton).toBeEnabled();
      const passResponsePromise = page.waitForResponse((response) =>
        response.url().endsWith('/stops/1/pass')
        && response.request().method() === 'POST',
      );
      await passButton.click();
      const passResponse = await passResponsePromise;
      expect(passResponse.status()).toBe(200);
      expect(passResponse.request().headers()['idempotency-key']).toBeTruthy();
      const passBody = await passResponse.json() as {
        ride_id?: string;
        stop?: {
          sequence?: number;
          kind?: string;
          lat?: number;
          lng?: number;
          status?: string;
          snapped_lat?: number;
          snapped_lng?: number;
        };
      };
      expect(passBody.ride_id).toBeTruthy();
      expect(passBody.stop).toMatchObject({
        sequence: 1,
        kind: 'stop',
        lat: 40.725,
        lng: -74.0,
        status: 'passed',
      });
      expect(passBody.stop?.snapped_lat).toBeCloseTo(driverSnappedPoint(rawStopOne).lat, 9);
      expect(passBody.stop?.snapped_lng).toBeCloseTo(driverSnappedPoint(rawStopOne).lng, 9);
      await expect(tid(page, 'driver-trip-stop-1')).toHaveCount(0);
      await expect(tid(page, 'driver-trip-stop-2')).toContainText('Stop 2');
      await expect(tid(page, 'driver-trip-stop-2')).toContainText('E2E Stop Two');
      await expect(tid(page, 'driver-trip-stop-2')).toContainText('Next stop');
      await expect(tid(page, 'driver-map-marker-stop-1')).toHaveCount(0);
      await expect(tid(page, 'driver-map-marker-stop-2')).toBeVisible();
      // Stop 2 is now the last remaining stop, so the pass action disappears.
      await expect(passButton).toHaveCount(0);
      await expect.poll(() => routeBodies.some((body) => {
        const bodyStops = body.stops as Array<{ lat?: number }> | undefined;
        return Array.isArray(bodyStops)
          && bodyStops.length === 1
          && bodyStops[0]?.lat === 40.735
          && body.pickup_lat === rawOrigin.lat
          && body.pickup_lng === rawOrigin.lng;
      })).toBe(true);
      await expect.poll(() => routeResponses.some((entry) => {
        const entryStops = entry.body.stops;
        return Array.isArray(entryStops)
          && entryStops.length === 1
          && entryStops[0]?.lat === 40.735
          && entry.body.dropoff_lat === 40.758;
      })).toBe(true);
      const afterPassRoute = routeResponses.find((entry) =>
        Array.isArray(entry.body.stops)
        && entry.body.stops.length === 1
        && entry.body.stops[0]?.lat === 40.735
        && entry.body.dropoff_lat === 40.758);
      expectReadyRouteFixture(afterPassRoute, {
        pickup: rawOrigin,
        stops: [rawStopTwo],
        dropoff: rawDropoff,
      });
      // The passed stop is gone from the refreshed curved geometry as well.
      const passedStopSnap = driverSnappedPoint(rawStopOne);
      expect(pointIndexIn(
        afterPassRoute?.polyline ?? [],
        passedStopSnap.lat,
        passedStopSnap.lng,
      )).toBe(-1);

      await tid(page, 'driver-trip-complete').click();
      await expect(tid(page, 'driver-receipt')).toBeVisible({ timeout: 45_000 });
    } finally {
      await context.close();
    }
  });

  test('on the way shows driver marker + pickup-only road route, refreshes with moved GPS, and switches to full trip route on Start', async ({ browser, request }) => {
    test.slow();
    const rider = await createAccount(request, uniqueCredentials('rider'));
    const driver = await createAccount(request, uniqueCredentials('driver'));
    const context = await newDriverContext(browser);
    // Isolate dispatch from stale online drivers left by other specs.
    const pickup = { lat: 40.9, lng: -74.2 };
    const dropoff = { lat: 40.95, lng: -74.15 };
    const stop = { lat: 40.92, lng: -74.18, address: 'E2E Enroute Stop' };
    const driverStart = { latitude: 40.88, longitude: -74.22 };
    const dispatchSpot = { latitude: 40.889, longitude: -74.211 };
    const movedSpot = { latitude: 40.8885, longitude: -74.2105 };
    try {
      const page = await context.newPage();
      const routeBodies: WaypointRouteBody[] = [];
      page.on('request', (outgoing: Request) => {
        if (outgoing.method() === 'POST' && outgoing.url().includes('/api/v1/navigation/route')) {
          try {
            routeBodies.push(outgoing.postDataJSON() as WaypointRouteBody);
          } catch {
            // Ignore non-JSON diagnostic requests.
          }
        }
      });
      await installDriverSnappedRouteFixture(page);
      await goOnlineThroughUiAt(page, context, driver, request, driverStart, dispatchSpot);
      await requestRideViaApi(request, rider, {
        pickup,
        dropoff,
        stops: [stop],
        paymentMethod: 'card',
      });

      // Pre-accept offer stays private: no route request at all.
      await expect(tid(page, 'driver-offer')).toBeVisible({ timeout: 45_000 });
      await page.waitForTimeout(500);
      expect(routeBodies).toEqual([]);

      await tid(page, 'driver-offer-accept').click();
      await expect(tid(page, 'driver-trip')).toBeVisible({ timeout: 45_000 });
      await expect(tid(page, 'driver-map-marker-vehicle')).toBeVisible();
      await expect(tid(page, 'driver-trip-stage-enroute')).toBeVisible();
      const isPickupOnly = (body: WaypointRouteBody): boolean =>
        (!Array.isArray(body.stops) || body.stops.length === 0)
        && body.dropoff_lat === pickup.lat
        && body.dropoff_lng === pickup.lng;

      await expect.poll(() => routeBodies.some(isPickupOnly)).toBe(true);
      // Enroute request is raw driver origin → raw pickup only (no stops/destination preview).
      await expect.poll(() => routeBodies.some((body) =>
        isPickupOnly(body)
        && body.pickup_lat === dispatchSpot.latitude
        && body.pickup_lng === dispatchSpot.longitude)).toBe(true);
      expect(routeBodies.every(isPickupOnly)).toBe(true);
      await expect(tid(page, 'driver-trip-stops')).toHaveCount(0);
      await expect(tid(page, 'driver-map-marker-stop-1')).toHaveCount(0);

      // Meaningful GPS movement refreshes the driver→pickup route from the new raw fix.
      await nudgeLocation(context, movedSpot);
      await expect.poll(() => routeBodies.some((body) =>
        isPickupOnly(body)
        && body.pickup_lat === movedSpot.latitude
        && body.pickup_lng === movedSpot.longitude)).toBe(true);
      expect(routeBodies.every(isPickupOnly)).toBe(true);

      // Driver arrival keeps the pickup-only approach until Start trip.
      const arrival = await driverPickupApproachPoint(request, driver, pickup);
      await nudgeLocation(context, arrival.point);
      await waitForRideStatus(request, driver, ['driver_arrived'], 45_000);
      await expect(tid(page, 'driver-trip-start')).toBeVisible({ timeout: 45_000 });
      await expect.poll(() => routeBodies.some((body) =>
        isPickupOnly(body)
        && body.pickup_lat === arrival.point.latitude
        && body.pickup_lng === arrival.point.longitude)).toBe(true);
      expect(routeBodies.every(isPickupOnly)).toBe(true);
      await expect(tid(page, 'driver-trip-stops')).toHaveCount(0);
      await expect(tid(page, 'driver-map-marker-stop-1')).toHaveCount(0);

      // Confirmed Start trip issues the full ordered itinerary and shows stop rows/markers.
      await tid(page, 'driver-trip-start').click();
      await expect(tid(page, 'driver-trip-stage-in-progress')).toBeVisible({ timeout: 45_000 });
      await expect(tid(page, 'driver-trip-stop-1')).toContainText('E2E Enroute Stop', { timeout: 30_000 });
      await expect(tid(page, 'driver-map-marker-stop-1')).toBeVisible();
      await expect.poll(() => routeBodies.some((body) => {
        const stops = body.stops;
        return Array.isArray(stops)
          && stops.length === 1
          && stops[0]?.lat === stop.lat
          && stops[0]?.lng === stop.lng
          && body.dropoff_lat === dropoff.lat
          && body.dropoff_lng === dropoff.lng
          && body.pickup_lat === arrival.point.latitude
          && body.pickup_lng === arrival.point.longitude;
      })).toBe(true);

      await tid(page, 'driver-trip-complete').click();
      await expect(tid(page, 'driver-receipt')).toBeVisible({ timeout: 45_000 });
    } finally {
      await setDriverOffline(request, driver).catch(() => undefined);
      await context.close();
    }
  });

  test('destination change via WS ride.updated PlaceInfo updates raw+snapped dropoff and refreshes the route', async ({ browser, request }) => {
    test.slow();
    const rider = await createAccount(request, uniqueCredentials('rider'));
    const driver = await createAccount(request, uniqueCredentials('driver'));
    const context = await newDriverContext(browser);
    let rideId: string | undefined;
    try {
      const page = await context.newPage();
      const routeBodies: WaypointRouteBody[] = [];
      page.on('request', (outgoing: Request) => {
        if (outgoing.method() === 'POST' && outgoing.url().includes('/api/v1/navigation/route')) {
          try {
            routeBodies.push(outgoing.postDataJSON() as WaypointRouteBody);
          } catch {
            // Ignore non-JSON diagnostic requests.
          }
        }
      });
      const routeResponses: CapturedRouteResponse[] = [];
      const captureRouteResponse = async (response: Response): Promise<void> => {
        if (
          response.request().method() !== 'POST'
          || !response.url().includes('/api/v1/navigation/route')
          || response.status() !== 200
        ) return;
        try {
          const body = response.request().postDataJSON() as WaypointRouteBody;
          const payload = await response.json() as {
            polyline?: RoutePoint[];
            snapped_waypoints?: SnappedWaypoint[];
            is_estimate?: boolean;
          };
          if (Array.isArray(payload.polyline)) {
            routeResponses.push({
              body,
              polyline: payload.polyline,
              ...(payload.snapped_waypoints === undefined ? {} : { snapped_waypoints: payload.snapped_waypoints }),
              ...(payload.is_estimate === undefined ? {} : { is_estimate: payload.is_estimate }),
            });
          }
        } catch {
          // Ignore responses whose body is unavailable during teardown.
        }
      };
      page.on('response', (response) => { void captureRouteResponse(response); });
      const detailGets: string[] = [];
      page.on('request', (outgoing: Request) => {
        if (outgoing.method() !== 'GET' || rideId === undefined) return;
        const url = new URL(outgoing.url());
        if (url.pathname === `/api/v1/driver/rides/${rideId}`) {
          detailGets.push(url.pathname);
        }
      });
      await installDriverSnappedRouteFixture(page);
      await goOnlineThroughUi(page, context, driver, request);

      const pickup = { lat: 40.7128, lng: -74.006 };
      const initialDropoff = { lat: 40.758, lng: -73.9855 };
      const stop = { lat: 40.725, lng: -74.0, address: 'E2E Stop One' };
      rideId = await requestRideViaApi(request, rider, {
        pickup,
        dropoff: initialDropoff,
        stops: [stop],
        paymentMethod: 'card',
      });

      await expect(tid(page, 'driver-offer')).toBeVisible({ timeout: 45_000 });
      await tid(page, 'driver-offer-accept').click();
      await expect(tid(page, 'driver-trip')).toBeVisible({ timeout: 45_000 });
      await expect(tid(page, 'driver-trip')).toContainText('E2E Pickup', { timeout: 45_000 });
      await expect(tid(page, 'driver-trip')).toContainText('E2E Destination Plaza', { timeout: 45_000 });
      const arrival = await driverPickupApproachPoint(request, driver, PICKUP);
      await nudgeLocation(context, arrival.point);
      await waitForRideStatus(request, driver, ['driver_arrived'], 45_000);
      await expect(tid(page, 'driver-trip-start')).toBeVisible({ timeout: 45_000 });
      await tid(page, 'driver-trip-start').click();
      await expect(tid(page, 'driver-trip-stage-in-progress')).toBeVisible({ timeout: 45_000 });
      await expect(tid(page, 'driver-trip-stop-1')).toContainText('E2E Stop One', { timeout: 30_000 });
      const rawOrigin = { lat: arrival.point.latitude, lng: arrival.point.longitude };
      const rawStop = { lat: stop.lat, lng: stop.lng };
      await expect.poll(() => routeResponses.some((entry) => {
        const entryStops = entry.body.stops;
        return Array.isArray(entryStops)
          && entryStops.length === 1
          && entryStops[0]?.lat === stop.lat
          && entry.body.dropoff_lat === initialDropoff.lat;
      })).toBe(true);

      detailGets.length = 0;
      const { token } = await apiLogin(request, rider);
      const newDestination = { lat: 40.745, lng: -74.01, address: 'E2E New Destination Plaza' };
      const changed = await request.put(`${API_BASE_URL}/api/v1/rides/${rideId}/destination`, {
        headers: {
          Authorization: `Bearer ${token}`,
          'Idempotency-Key': `e2e-destination-${rideId}-${Date.now()}`,
        },
        data: {
          lat: newDestination.lat,
          lng: newDestination.lng,
          address: newDestination.address,
        },
      });
      if (!changed.ok()) {
        throw new Error(`destination change failed: ${changed.status()} ${await changed.text()}`);
      }

      // The driver syncs the new raw+snapped dropoff from WS ride.updated
      // PlaceInfo (no destination detail re-read) and refreshes the route.
      await expect(tid(page, 'driver-trip')).toContainText(newDestination.address, { timeout: 30_000 });
      await expect.poll(() => routeBodies.some((body) => {
        const bodyStops = body.stops as Array<{ lat?: number; lng?: number }> | undefined;
        return Array.isArray(bodyStops)
          && bodyStops.length === 1
          && bodyStops[0]?.lat === stop.lat
          && bodyStops[0]?.lng === stop.lng
          && body.dropoff_lat === newDestination.lat
          && body.dropoff_lng === newDestination.lng;
      }), { timeout: 30_000 }).toBe(true);
      await expect.poll(() => routeResponses.some((entry) => {
        const entryStops = entry.body.stops;
        return Array.isArray(entryStops)
          && entryStops.length === 1
          && entryStops[0]?.lat === stop.lat
          && entry.body.dropoff_lat === newDestination.lat;
      }), { timeout: 30_000 }).toBe(true);
      const newRoute = routeResponses.find((entry) => {
        const entryStops = entry.body.stops;
        return Array.isArray(entryStops)
          && entryStops.length === 1
          && entryStops[0]?.lat === stop.lat
          && entry.body.dropoff_lat === newDestination.lat;
      });
      expectReadyRouteFixture(newRoute, {
        pickup: rawOrigin,
        stops: [rawStop],
        dropoff: { lat: newDestination.lat, lng: newDestination.lng },
      });
      expect(detailGets).toEqual([]);
      await expect(tid(page, 'driver-trip-stop-1')).toContainText('E2E Stop One');
      await expect(tid(page, 'driver-map-marker-stop-1')).toBeVisible();
      await expect(tid(page, 'driver-map-marker-destination')).toHaveCount(1);
      await expect(tid(page, 'driver-trip')).not.toContainText('E2E Destination Plaza');

      await tid(page, 'driver-trip-complete').click();
      await expect(tid(page, 'driver-receipt')).toBeVisible({ timeout: 45_000 });
    } finally {
      if (rideId) await cancelRideAsRider(request, rider, rideId).catch(() => undefined);
      await setDriverOffline(request, driver).catch(() => undefined);
      await context.close();
    }
  });

  test('driver opens Vehicle from the menu, saves details and sees the authoritative saved state', async ({ browser, request }) => {
    const driver = await createAccount(request, uniqueCredentials('driver'));
    const context = await newDriverContext(browser);
    try {
      const page = await context.newPage();
      await openApp(page, DRIVER_URL, DRIVER_SPOT);
      await login(page, 'driver', driver);

      await tid(page, 'driver-menu-open').click();
      const vehicleItem = tid(page, 'driver-menu-item-vehicle');
      await expect(vehicleItem).toBeVisible();
      await expect(vehicleItem).toContainText('Vehicle details and plate');
      await vehicleItem.click();
      await expect(tid(page, 'driver-menu')).toHaveCount(0);
      await expect(tid(page, 'driver-vehicle')).toBeVisible();
      await expect(tid(page, 'driver-vehicle-empty')).toBeVisible();
      await expect(tid(page, 'driver-vehicle-save')).toBeDisabled();

      await tid(page, 'driver-vehicle-make').fill('Toyota');
      await tid(page, 'driver-vehicle-model').fill('Camry');
      await tid(page, 'driver-vehicle-color').fill('White');
      await tid(page, 'driver-vehicle-year').fill('2020');
      await tid(page, 'driver-vehicle-plate').fill('BCC123');
      const sedan = tid(page, 'driver-vehicle-type-sedan');
      await sedan.click();
      await expect(sedan).toHaveAttribute('aria-selected', 'true');
      const save = tid(page, 'driver-vehicle-save');
      await expect(save).toBeEnabled();
      const saveResponsePromise = page.waitForResponse((response) =>
        response.url().endsWith('/api/v1/driver/me/vehicle')
        && response.request().method() === 'PUT',
      );
      await save.click();
      const saveResponse = await saveResponsePromise;
      expect(saveResponse.status()).toBe(200);
      expect(saveResponse.request().postDataJSON()).toEqual({
        make: 'Toyota',
        model: 'Camry',
        color: 'White',
        year: 2020,
        plate_number: 'BCC123',
        vehicle_type: 'sedan',
      });
      await expect(tid(page, 'driver-vehicle-saved')).toBeVisible();
      await expect(tid(page, 'driver-vehicle-saved')).toHaveAttribute('aria-live', 'polite');
      await expect(tid(page, 'driver-vehicle-error')).toHaveCount(0);

      const { token } = await apiLogin(request, driver);
      const persisted = await request.get(`${API_BASE_URL}/api/v1/driver/me/vehicle`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(persisted.status()).toBe(200);
      const body = (await persisted.json()) as {
        vehicle?: {
          make?: string;
          model?: string;
          color?: string;
          year?: number;
          plate_number?: string;
          vehicle_type?: string;
          version?: number;
        };
      };
      expect(body.vehicle).toMatchObject({
        make: 'Toyota',
        model: 'Camry',
        color: 'White',
        year: 2020,
        plate_number: 'BCC123',
        vehicle_type: 'sedan',
        version: 1,
      });

      // Reloading and reopening Vehicle reads the saved vehicle from the API
      // and omits the blank setup state.
      await page.reload();
      await expect(tid(page, 'driver-online')).toBeVisible({ timeout: 45_000 });
      await tid(page, 'driver-menu-open').click();
      await tid(page, 'driver-menu-item-vehicle').click();
      await expect(tid(page, 'driver-vehicle')).toBeVisible({ timeout: 45_000 });
      await expect(tid(page, 'driver-vehicle-empty')).toHaveCount(0);
      await expect(tid(page, 'driver-vehicle-make')).toHaveValue('Toyota');
      await expect(tid(page, 'driver-vehicle-plate')).toHaveValue('BCC123');
      await expect(tid(page, 'driver-vehicle-type-sedan')).toHaveAttribute('aria-selected', 'true');
    } finally {
      await context.close();
    }
  });

  test('driver cancellation uses server reasons and returns online with no payment leakage', async ({ browser, request }) => {
    test.slow();
    const rider = await createAccount(request, uniqueCredentials('rider'));
    const driver = await createAccount(request, uniqueCredentials('driver'));
    const context = await newDriverContext(browser);
    try {
      const page = await context.newPage();
      await goOnlineThroughUi(page, context, driver, request);
      await requestRideViaApi(request, rider, { paymentMethod: 'cash' });

      await expect(tid(page, 'driver-offer')).toBeVisible({ timeout: 45_000 });
      await tid(page, 'driver-offer-accept').click();
      await expect(tid(page, 'driver-trip')).toBeVisible({ timeout: 45_000 });
      const accepted = await waitForRideStatus(
        request,
        driver,
        ['accepted', 'driver_arrived'],
        45_000,
      );
      const rideId = accepted.id;

      const cancelOpen = tid(page, 'driver-cancel-open');
      await expect(cancelOpen).toBeVisible();
      const cancelButton = cancelOpen.getByRole('button');
      const cancelButtonBox = await cancelButton.boundingBox();
      expect(cancelButtonBox?.height ?? 0).toBeGreaterThanOrEqual(48);
      await cancelButton.click();

      await expect(tid(page, 'driver-cancel-sheet')).toBeVisible();
      const reason = tid(page, 'driver-cancel-reason-driver_unavailable');
      await expect(reason).toBeVisible({ timeout: 20_000 });
      await reason.click();
      await expect(tid(page, 'driver-cancel-fee')).toContainText(/No cancellation fee/i, {
        timeout: 20_000,
      });
      await tid(page, 'driver-cancel-note').fill('Vehicle issue');

      const cancelResponsePromise = page.waitForResponse((response) =>
        response.url().includes(`/api/v1/driver/rides/${rideId}/cancel`)
        && response.request().method() === 'POST',
      );
      await tid(page, 'driver-cancel-confirm').click();
      const cancelResponse = await cancelResponsePromise;
      expect(cancelResponse.status()).toBe(200);
      const cancelRequest = cancelResponse.request();
      expect(cancelRequest.headers()['idempotency-key']).toBeTruthy();
      expect(cancelRequest.postDataJSON()).toEqual({
        reason_code: 'driver_unavailable',
        note: 'Vehicle issue',
      });
      const responseText = await cancelResponse.text();
      const responseBody = JSON.parse(responseText) as {
        ride?: { payment_method_id?: string | null };
      };
      expect(responseBody.ride?.payment_method_id ?? null).toBeNull();
      expect(responseText).not.toMatch(
        /card_last4|card_brand|provider_reference|tip_cents|rider_payment/i,
      );

      const success = tid(page, 'driver-cancel-success');
      await expect(success).toBeVisible({ timeout: 30_000 });
      await expect(success).toContainText('Driver unavailable');
      await expect(success).not.toContainText(/payment|tip|card/i);
      await expect(tid(page, 'driver-online')).toBeVisible({ timeout: 30_000 });
      await expect(tid(page, 'driver-trip')).toHaveCount(0);
      await expect(tid(page, 'driver-cancel-sheet')).toHaveCount(0);
      await expect(tid(page, 'driver-online-toggle')).toContainText('Go offline');
      await waitForDriverOnline(request, driver);
      await waitForRideStatus(request, rider, ['cancelled'], 20_000, rideId);
    } finally {
      await context.close();
    }
  });

  test('driver converges online when the rider cancels while the sheet is open', async ({ browser, request }) => {
    test.slow();
    const rider = await createAccount(request, uniqueCredentials('rider'));
    const driver = await createAccount(request, uniqueCredentials('driver'));
    const context = await newDriverContext(browser);
    try {
      const page = await context.newPage();
      await goOnlineThroughUi(page, context, driver, request);
      await requestRideViaApi(request, rider, { paymentMethod: 'cash' });

      await expect(tid(page, 'driver-offer')).toBeVisible({ timeout: 45_000 });
      await tid(page, 'driver-offer-accept').click();
      await expect(tid(page, 'driver-trip')).toBeVisible({ timeout: 45_000 });
      const accepted = await waitForRideStatus(
        request,
        driver,
        ['accepted', 'driver_arrived'],
        45_000,
      );

      await tid(page, 'driver-cancel-open').getByRole('button').click();
      await expect(tid(page, 'driver-cancel-sheet')).toBeVisible();
      await expect(tid(page, 'driver-cancel-reason-driver_unavailable')).toBeVisible({
        timeout: 20_000,
      });

      const { token } = await apiLogin(request, rider);
      const cancelled = await request.post(`${API_BASE_URL}/api/v1/rides/${accepted.id}/cancel`, {
        headers: {
          Authorization: `Bearer ${token}`,
          'Idempotency-Key': `e2e-rider-cancel-${Date.now()}`,
        },
        data: { reason_code: 'rider_changed_plan' },
      });
      if (!cancelled.ok()) {
        throw new Error(`rider cancel failed: ${cancelled.status()} ${await cancelled.text()}`);
      }
      await waitForRideStatus(request, rider, ['cancelled'], 20_000, accepted.id);

      await expect(tid(page, 'driver-cancel-sheet')).toHaveCount(0, { timeout: 20_000 });
      await expect(tid(page, 'driver-trip')).toHaveCount(0);
      await expect(tid(page, 'driver-online')).toBeVisible({ timeout: 30_000 });
      await expect(tid(page, 'driver-online-toggle')).toContainText('Go offline');
    } finally {
      await context.close();
    }
  });

  test('rider cancellation shows a reason notice on Online, recovers on reload and Continue dismisses it', async ({ browser, request }) => {
    test.slow();
    const rider = await createAccount(request, uniqueCredentials('rider'));
    const driver = await createAccount(request, uniqueCredentials('driver'));
    const context = await newDriverContext(browser);
    try {
      const page = await context.newPage();
      await goOnlineThroughUi(page, context, driver, request);
      await requestRideViaApi(request, rider, { paymentMethod: 'cash' });

      await expect(tid(page, 'driver-offer')).toBeVisible({ timeout: 45_000 });
      await tid(page, 'driver-offer-accept').click();
      await expect(tid(page, 'driver-trip')).toBeVisible({ timeout: 45_000 });
      const accepted = await waitForRideStatus(
        request,
        driver,
        ['accepted', 'driver_arrived'],
        45_000,
      );

      const { token } = await apiLogin(request, rider);
      const cancelled = await request.post(`${API_BASE_URL}/api/v1/rides/${accepted.id}/cancel`, {
        headers: {
          Authorization: `Bearer ${token}`,
          'Idempotency-Key': `e2e-rider-cancel-notice-${Date.now()}`,
        },
        data: { reason_code: 'rider_changed_plan' },
      });
      if (!cancelled.ok()) {
        throw new Error(`rider cancel failed: ${cancelled.status()} ${await cancelled.text()}`);
      }
      await waitForRideStatus(request, rider, ['cancelled'], 20_000, accepted.id);

      const notice = tid(page, 'driver-rider-cancelled-notice');
      await expect(notice).toBeVisible({ timeout: 30_000 });
      await expect(notice).toContainText('Rider cancelled the ride');
      await expect(tid(page, 'driver-rider-cancelled-reason')).toContainText('Rider changed plans');
      await expect(notice).not.toContainText(/payment|tip|fee/i);
      await expect(tid(page, 'driver-trip')).toHaveCount(0);
      await expect(tid(page, 'driver-online-toggle')).toContainText('Go offline');

      // Reload recovers the undismissed notice from the authoritative cancelled ride.
      await page.reload();
      await expect(tid(page, 'driver-online')).toBeVisible({ timeout: 45_000 });
      await expect(tid(page, 'driver-rider-cancelled-notice')).toBeVisible({ timeout: 30_000 });
      await expect(tid(page, 'driver-rider-cancelled-reason')).toContainText('Rider changed plans');

      await tid(page, 'driver-rider-cancelled-continue').click();
      await expect(tid(page, 'driver-rider-cancelled-notice')).toHaveCount(0);
      await expect(tid(page, 'driver-online-toggle')).toContainText('Go offline');

      // Dismissal marker survives reload for this account.
      await page.reload();
      await expect(tid(page, 'driver-online')).toBeVisible({ timeout: 45_000 });
      await expect(tid(page, 'driver-rider-cancelled-notice')).toHaveCount(0);
    } finally {
      await context.close();
    }
  });

  test('offer card renders the contract WS snapshot without leaking exact location', async ({ browser, request }) => {
    const rider = await createAccount(request, uniqueCredentials('rider'));
    const driver = await createAccount(request, uniqueCredentials('driver'));
    const context = await newDriverContext(browser);
    try {
      const page = await context.newPage();
      const preAcceptRequests: string[] = [];
      page.on('request', (outgoing: Request) => {
        preAcceptRequests.push(outgoing.url());
      });
      await installFixtureScenario(page, 'offer-snapshot');
      await goOnlineThroughUi(page, context, driver, request);

      await requestRideViaApi(request, rider, {
        pickup: { lat: 40.7128, lng: -74.006 },
        dropoff: { lat: 40.758, lng: -73.9855 },
        stops: [{ lat: 40.725, lng: -74.0, address: 'E2E Secret Stop' }],
        paymentMethod: 'cash',
      });
      const offer = tid(page, 'driver-offer');
      await expect(offer).toBeVisible({ timeout: 45_000 });
      await expect(tid(page, 'driver-offer-countdown')).toBeVisible();
      await expect(tid(page, 'driver-offer-expiry')).toBeVisible();
      await expect(tid(page, 'driver-offer-pickup-area')).toContainText(/Escazú area/);
      await expect(tid(page, 'driver-offer-pickup-distance')).toContainText(/0\.8 km away/);
      await expect(tid(page, 'driver-offer-pickup-eta')).toContainText(/Pickup ETA 3 min/);
      await expect(tid(page, 'driver-offer-dropoff-area')).toContainText(/San José centro area/);
      await expect(tid(page, 'driver-offer-trip-distance')).toContainText(/Trip 5\.4 km/);
      await expect(tid(page, 'driver-offer-trip-eta')).toContainText(/Trip ETA 13 min/);
      await expect(tid(page, 'driver-offer-stops')).toContainText(/1 stop/);
      await expect(offer).toContainText('Estimated earnings');
      await expectMoney(tid(page, 'driver-offer-payout'), {
        minorUnits: OFFER_SNAPSHOT_FIXTURE.payout_amount_minor,
        minorUnitExponent: OFFER_SNAPSHOT_FIXTURE.minor_unit_exponent,
        currency: OFFER_SNAPSHOT_FIXTURE.currency,
      });
      await expect(tid(page, 'driver-eta-unavailable')).toHaveCount(0);
      await expect(offer).not.toContainText(
        /Offer expiry unavailable|Pickup details unavailable|Dropoff details unavailable|ETA unavailable|Amount unavailable/,
      );
      // Pre-accept privacy: no exact addresses/coordinates and no route preview.
      await expect(offer).not.toContainText(/E2E Pickup|E2E Destination Plaza|E2E Secret Stop|E2E Stop/);
      const offerText = await offer.innerText();
      expect(offerText).not.toMatch(/40\.7\d/);
      expect(offerText).not.toMatch(/-7[34]\.\d/);
      await expect(tid(page, 'driver-route-banner')).toHaveCount(0);
      await expect(tid(page, 'driver-route-retry')).toHaveCount(0);
      expect(preAcceptRequests.some((url) => url.includes('/api/v1/navigation/route'))).toBe(false);
      expect(preAcceptRequests.some((url) => /\/api\/v1\/driver\/rides\/(?!current(?:\?|$))[^/?]+/.test(url))).toBe(false);
      expect(preAcceptRequests.some((url) => url.includes('/stops'))).toBe(false);
    } finally {
      await context.close();
    }
  });

  test('offer card hides absent snapshot fields without unavailable copy', async ({ browser, request }) => {
    const rider = await createAccount(request, uniqueCredentials('rider'));
    const driver = await createAccount(request, uniqueCredentials('driver'));
    const context = await newDriverContext(browser);
    try {
      const page = await context.newPage();
      await installFixtureScenario(page, 'offer-missing');
      await goOnlineThroughUi(page, context, driver, request);

      await requestRideViaApi(request, rider, { paymentMethod: 'cash' });
      const offer = tid(page, 'driver-offer');
      await expect(offer).toBeVisible({ timeout: 45_000 });
      for (const id of [
        'driver-offer-countdown',
        'driver-offer-expiry',
        'driver-offer-pickup-area',
        'driver-offer-pickup-distance',
        'driver-offer-pickup-eta',
        'driver-offer-dropoff-area',
        'driver-offer-trip-distance',
        'driver-offer-trip-eta',
        'driver-offer-stops',
        'driver-offer-payout',
      ]) {
        await expect(tid(page, id), `unexpected ${id}`).toHaveCount(0);
      }
      await expect(offer).not.toContainText(
        /Offer expiry unavailable|Pickup details unavailable|Dropoff details unavailable|ETA unavailable|Amount unavailable/,
      );
      await expect(tid(page, 'driver-offer-accept')).toBeVisible();
      await expect(tid(page, 'driver-offer-pass')).toBeVisible();
    } finally {
      await context.close();
    }
  });

  test('an unknown offer ETA hides the ETA rows, never 300', async ({ browser, request }) => {
    const rider = await createAccount(request, uniqueCredentials('rider'));
    const driver = await createAccount(request, uniqueCredentials('driver'));
    const context = await newDriverContext(browser);
    try {
      const page = await context.newPage();
      await installFixtureScenario(page, 'unknown-eta');
      await goOnlineThroughUi(page, context, driver, request);

      await requestRideViaApi(request, rider, { paymentMethod: 'cash' });
      await expectOfferEtaHidden(page);
      await expect(tid(page, 'driver-offer-countdown')).toBeVisible();
      await expect(tid(page, 'driver-offer-payout')).toBeVisible();
    } finally {
      await context.close();
    }
  });

  test('multi-stop trip route estimate keeps API geometry behind the banner and route duration as ETA', async ({ browser, request }) => {
    test.slow();
    const rider = await createAccount(request, uniqueCredentials('rider'));
    const driver = await createAccount(request, uniqueCredentials('driver'));
    const context = await newDriverContext(browser);
    // Far from the shared e2eserver's default pickup cluster so stale online
    // drivers from earlier specs cannot capture this test's dispatch offer.
    const pickup = { lat: 40.9, lng: -74.2 };
    const driverSpot = { latitude: 40.9025, longitude: -74.2 };
    const dropoff = { lat: 40.95, lng: -74.15 };
    let rideId: string | undefined;
    try {
      const page = await context.newPage();
      const routeEntries: Array<{
        body: WaypointRouteBody;
        response: {
          polyline: RoutePoint[];
          snapped_waypoints: readonly SnappedWaypoint[];
          is_estimate: boolean;
          total_duration_s: number;
        };
      }> = [];
      const routeMethods: string[] = [];
      await page.route('**/api/v1/navigation/route*', async (route) => {
        const method = route.request().method();
        routeMethods.push(method);
        expect(method).toBe('POST');
        const body = route.request().postDataJSON() as WaypointRouteBody;
        // Raw-pin estimate: the API still sends a straight line through the raw
        // waypoints (never a road-bent ready polyline) with raw-only
        // snapped_waypoints entries (no snapped fields).
        const response = {
          polyline: polylineThroughBody(body),
          snapped_waypoints: driverEstimateWaypoints(body),
          total_distance_m: 1234,
          total_duration_s: 150,
          is_estimate: true,
        };
        routeEntries.push({ body, response });
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(response),
        });
      });

      await goOnlineThroughUi(page, context, driver, request);
      await nudgeLocation(context, driverSpot);
      await waitForDriverLocation(request, driver, 30_000, driverSpot);
      const stops = [
        { lat: 40.91, lng: -74.19, address: 'E2E Far Stop One' },
        { lat: 40.93, lng: -74.17, address: 'E2E Far Stop Two' },
      ];
      rideId = await requestRideViaApi(request, rider, {
        pickup,
        dropoff,
        stops,
        paymentMethod: 'card',
      });

      await expect(tid(page, 'driver-offer')).toBeVisible({ timeout: 45_000 });
      await tid(page, 'driver-offer-accept').click();
      await expect(tid(page, 'driver-trip')).toBeVisible({ timeout: 45_000 });
      const banner = tid(page, 'driver-route-banner');
      await expect(banner).toBeVisible({ timeout: 30_000 });
      await expect(banner).toContainText('Estimated · not fully road-routed');
      await expect(tid(page, 'driver-route-retry')).toHaveCount(0);
      await expect(tid(page, 'driver-trip')).toContainText('150s');
      expect(routeMethods.every((method) => method === 'POST')).toBe(true);
      expect(routeEntries.some((entry) =>
        !Array.isArray(entry.body.stops) || entry.body.stops.length === 0)).toBe(true);
      // Estimate stays raw-pin straight-line geometry with raw-only waypoints
      // and raw markers (banner explains the estimate).
      for (const entry of routeEntries) {
        expect(entry.response.is_estimate).toBe(true);
        expect(entry.response.snapped_waypoints).toEqual(driverEstimateWaypoints(entry.body));
        for (const waypoint of entry.response.snapped_waypoints) {
          expect(Object.keys(waypoint).sort()).toEqual(['raw_lat', 'raw_lng']);
          expect('snapped_lat' in waypoint).toBe(false);
          expect('snapped_lng' in waypoint).toBe(false);
        }
        expect(pointIndexIn(entry.response.polyline, entry.body.pickup_lat, entry.body.pickup_lng))
          .toBeGreaterThanOrEqual(0);
        expect(entry.response.polyline[entry.response.polyline.length - 1]).toEqual({
          lat: entry.body.dropoff_lat,
          lng: entry.body.dropoff_lng,
        });
        expect(entry.response.polyline.some((point) =>
          point.lat === driverSnappedPoint({ lat: entry.body.dropoff_lat, lng: entry.body.dropoff_lng }).lat
          && point.lng === driverSnappedPoint({ lat: entry.body.dropoff_lat, lng: entry.body.dropoff_lng }).lng))
          .toBe(false);
      }

      const arrival = await driverPickupApproachPoint(request, driver, {
        latitude: pickup.lat,
        longitude: pickup.lng,
      });
      await nudgeLocation(context, arrival.point);
      await waitForRideStatus(request, driver, ['driver_arrived'], 45_000);
      await expect(tid(page, 'driver-trip-start')).toBeVisible({ timeout: 45_000 });
      await tid(page, 'driver-trip-start').click();
      await expect(tid(page, 'driver-trip-stage-in-progress')).toBeVisible({ timeout: 45_000 });

      await expect(tid(page, 'driver-trip-stops')).toBeVisible({ timeout: 30_000 });
      await expect(tid(page, 'driver-trip-stop-1')).toContainText('E2E Far Stop One');
      await expect(tid(page, 'driver-trip-stop-2')).toContainText('E2E Far Stop Two');
      await expect(tid(page, 'driver-map-marker-pickup')).toBeVisible();
      await expect(tid(page, 'driver-map-marker-destination')).toHaveCount(1);
      await expect(tid(page, 'driver-map-marker-stop-1')).toBeVisible();
      await expect(tid(page, 'driver-map-marker-stop-2')).toBeVisible();
      await expect.poll(() => routeEntries.some((entry) => {
        const bodyStops = entry.body.stops;
        return Array.isArray(bodyStops)
          && bodyStops.length === 2
          && bodyStops[0]?.lat === 40.91
          && bodyStops[1]?.lat === 40.93
          && entry.body.dropoff_lat === 40.95;
      })).toBe(true);
      const inProgressEntry = routeEntries.find((entry) => {
        const bodyStops = entry.body.stops;
        return Array.isArray(bodyStops)
          && bodyStops.length === 2
          && bodyStops[0]?.lat === 40.91
          && entry.body.dropoff_lat === 40.95;
      });
      expect(inProgressEntry).toBeDefined();
      const stopOneIndex = pointIndexIn(inProgressEntry?.response.polyline ?? [], 40.91, -74.19);
      const stopTwoIndex = pointIndexIn(inProgressEntry?.response.polyline ?? [], 40.93, -74.17);
      const destinationIndex = pointIndexIn(inProgressEntry?.response.polyline ?? [], 40.95, -74.15);
      expect(stopOneIndex).toBeGreaterThanOrEqual(1);
      expect(stopTwoIndex).toBeGreaterThan(stopOneIndex);
      expect(destinationIndex).toBeGreaterThan(stopTwoIndex);
      const inProgressBody = inProgressEntry?.body;
      expect(inProgressBody).toBeDefined();
      const expectedRawWaypoints = inProgressBody
        ? [
          { lat: inProgressBody.pickup_lat, lng: inProgressBody.pickup_lng },
          ...(inProgressBody.stops ?? []).map((stop) => ({ lat: stop.lat, lng: stop.lng })),
          { lat: inProgressBody.dropoff_lat, lng: inProgressBody.dropoff_lng },
        ]
        : [];
      expect(inProgressEntry?.response.snapped_waypoints.map(({ raw_lat, raw_lng }) => ({
        lat: raw_lat,
        lng: raw_lng,
      }))).toEqual(expectedRawWaypoints);
      expect(inProgressEntry?.response.snapped_waypoints.every((waypoint) =>
        Object.keys(waypoint).sort().join(',') === 'raw_lat,raw_lng'
        && !('snapped_lat' in waypoint) && !('snapped_lng' in waypoint))).toBe(true);
      await expect(banner).toBeVisible();
      await expect(tid(page, 'driver-route-retry')).toHaveCount(0);
      await expect(tid(page, 'driver-trip')).toContainText('150s');
      await expect(tid(page, 'driver-trip')).not.toContainText(/\b300\b/);
      expect(routeMethods.every((method) => method === 'POST')).toBe(true);
      // Complete the ride so the shared e2eserver keeps no active ride/driver
      // for the next spec.
      await tid(page, 'driver-trip-complete').click();
      await expect(tid(page, 'driver-receipt')).toBeVisible({ timeout: 45_000 });
    } finally {
      if (rideId) await cancelRideAsRider(request, rider, rideId).catch(() => undefined);
      await setDriverOffline(request, driver).catch(() => undefined);
      await context.close();
    }
  });

  test('trip route outage shows Retry and no polyline, and retry recovers', async ({ browser, request }) => {
    test.slow();
    const rider = await createAccount(request, uniqueCredentials('rider'));
    const driver = await createAccount(request, uniqueCredentials('driver'));
    const context = await newDriverContext(browser);
    // Isolate dispatch from stale default-city drivers left online by other specs.
    const pickup = { lat: 40.9, lng: -74.2 };
    const driverSpot = { latitude: 40.9025, longitude: -74.2 };
    const dropoff = { lat: 40.95, lng: -74.15 };
    let rideId: string | undefined;
    try {
      const page = await context.newPage();
      let failRoute = true;
      const routeBodies: WaypointRouteBody[] = [];
      const routeMethods: string[] = [];
      await page.route('**/api/v1/navigation/route*', async (route) => {
        const method = route.request().method();
        routeMethods.push(method);
        expect(method).toBe('POST');
        routeBodies.push(route.request().postDataJSON() as WaypointRouteBody);
        if (failRoute) {
          await route.fulfill({
            status: 500,
            contentType: 'application/json',
            body: JSON.stringify({ error: { code: 'INTERNAL', message: 'Route unavailable.' } }),
          });
          return;
        }
        await route.continue();
      });

      await goOnlineThroughUi(page, context, driver, request);
      await nudgeLocation(context, driverSpot);
      await waitForDriverLocation(request, driver, 30_000, driverSpot);
      rideId = await requestRideViaApi(request, rider, {
        pickup,
        dropoff,
        stops: [{ lat: 40.91, lng: -74.19, address: 'E2E Far Stop' }],
        paymentMethod: 'cash',
      });

      await expect(tid(page, 'driver-offer')).toBeVisible({ timeout: 45_000 });
      await tid(page, 'driver-offer-accept').click();
      await expect(tid(page, 'driver-trip')).toBeVisible({ timeout: 45_000 });
      await expectRouteError(page, 'driver');
      await expect(tid(page, 'driver-trip')).toContainText('Route unavailable.');
      await expect(tid(page, 'driver-route-banner')).toHaveCount(0);
      await expect(tid(page, 'driver-trip-stops')).toHaveCount(0);
      await expect(tid(page, 'driver-map-marker-stop-1')).toHaveCount(0);
      await expect(tid(page, 'driver-trip')).not.toContainText(/\b300\b/);

      failRoute = false;
      const retryResponsePromise = page.waitForResponse((response) =>
        response.url().includes('/api/v1/navigation/route')
        && response.request().method() === 'POST',
      );
      await tid(page, 'driver-route-retry').getByRole('button').click();
      const retryResponse = await retryResponsePromise;
      expect(retryResponse.status()).toBe(200);
      await expect(tid(page, 'driver-route-retry')).toHaveCount(0);
      await expect(tid(page, 'driver-route-banner')).toHaveCount(0);
      expect(routeBodies.length).toBeGreaterThanOrEqual(2);
      expect(routeMethods.every((method) => method === 'POST')).toBe(true);
      // The route retry never previews stops before in_progress.
      await expect(tid(page, 'driver-trip-stops')).toHaveCount(0);
      await expect(tid(page, 'driver-map-marker-stop-1')).toHaveCount(0);
      await expect(tid(page, 'driver-map-marker-pickup')).toBeVisible();
      await expect(tid(page, 'driver-map-marker-destination')).toHaveCount(1);
    } finally {
      if (rideId) await cancelRideAsRider(request, rider, rideId).catch(() => undefined);
      await setDriverOffline(request, driver).catch(() => undefined);
      await context.close();
    }
  });

  test('driver arrival target falls back to raw pickup when snapped fields are absent or malformed', () => {
    const fallback = PICKUP;
    expect(driverArrivalPointFromRide(null, fallback))
      .toEqual({ point: fallback, snapped: false });
    expect(driverArrivalPointFromRide({ ride: { pickup_snapped_lat: null, pickup_snapped_lng: null } }, fallback))
      .toEqual({ point: fallback, snapped: false });
    expect(driverArrivalPointFromRide({ ride: { pickup_snapped_lat: 40.7131 } }, fallback))
      .toEqual({ point: fallback, snapped: false });
    expect(driverArrivalPointFromRide({ ride: { pickup_snapped_lat: 0, pickup_snapped_lng: 0 } }, fallback))
      .toEqual({ point: fallback, snapped: false });
    expect(driverArrivalPointFromRide(
      { ride: { pickup_snapped_lat: 40.7131, pickup_snapped_lng: -74.0062 } },
      fallback,
    )).toEqual({
      point: { latitude: 40.7131, longitude: -74.0062 },
      snapped: true,
    });
  });
});
