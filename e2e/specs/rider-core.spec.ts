/**
 * Rider thin loop on Expo web, driven through the committed testID contract.
 *
 * Real path: cmd/e2eserver (strict in-memory repos) + /ws. The rider UI does
 * login → quote/request → matching → active trip → receipt. The driver side of
 * the pair is a real API companion (go online, accept, complete); the driver
 * UI itself is covered in driver-core.spec.ts.
 *
 * Fixture path: `estimate` / `outage` are injected from packages/test-kit.
 * cmd/e2eserver's MockNavigationRepo always returns one fixed, non-estimated
 * route and has no 5xx switch, so those honesty states are otherwise
 * unreachable. Only route/price/ETA are stubbed — auth, places, rides,
 * dispatch and the WebSocket remain real.
 *
 * These selectors are locked in design/specs/e2e-contract.md and exercised by
 * this suite: place search/result rows, quote tiers, matching, trip, destination
 * change and the in-place receipt/rate/done controls. A selector rename must
 * update that contract first.
 */

import { expect, test, type Browser, type BrowserContext, type Page, type Request } from '@playwright/test';
import {
  API_BASE_URL,
  RIDER_URL,
  VIEWPORT,
  acceptRideAsDriver,
  apiLogin,
  completeRideAsDriver,
  connectDriverSocket,
  createAccount,
  expectEstimateBanner,
  expectMapAttribution,
  expectMoney,
  expectRouteError,
  fetchReceipt,
  goOnlineAsDriver,
  installFixtureScenario,
  login,
  openApp,
  requestRideViaApi,
  requestRideThroughUi,
  selectPlace,
  tid,
  uniqueCredentials,
  waitForDriverLocation,
  waitForRideStatus,
  type Credentials,
  type LatLng,
  type SocketCompanion,
} from '../helpers';

const PICKUP: LatLng = { latitude: 40.7128, longitude: -74.006 };
const DRIVER_SPOT: LatLng = { latitude: 40.713, longitude: -74.006 };
const FRESH_PICKUP: LatLng = { latitude: 40.758, longitude: -73.9855 };

async function newRiderContext(browser: Browser): Promise<BrowserContext> {
  return browser.newContext({
    viewport: VIEWPORT,
    locale: 'en-US',
    permissions: ['geolocation'],
    geolocation: PICKUP,
  });
}

async function expectMarkerCentered(
  page: Page,
  markerTestID: string,
  mapTestID: string,
): Promise<void> {
  const marker = tid(page, markerTestID);
  await expect(marker).toBeVisible({ timeout: 60_000 });
  await expect(marker).toBeInViewport();
  await expect(marker).toHaveAttribute('aria-label', 'You');
  const mapBox = await tid(page, mapTestID).boundingBox();
  const markerBox = await marker.boundingBox();
  expect(mapBox).not.toBeNull();
  expect(markerBox).not.toBeNull();
  if (!mapBox || !markerBox) return;
  const dx = Math.abs(
    markerBox.x + markerBox.width / 2 - (mapBox.x + mapBox.width / 2),
  );
  const dy = Math.abs(
    markerBox.y + markerBox.height / 2 - (mapBox.y + mapBox.height / 2),
  );
  expect(dx).toBeLessThanOrEqual(4);
  expect(dy).toBeLessThanOrEqual(4);
}

/** Put a real driver at the pickup before the rider requests. */
async function prepareDriverCompanion(
  request: Parameters<typeof goOnlineAsDriver>[0],
  driver: Credentials,
): Promise<SocketCompanion> {
  // The socket must exist before dispatch: the server skips a driver whose
  // connection is not already registered in the hub.
  const socket = await connectDriverSocket(request, driver);
  await goOnlineAsDriver(request, driver, DRIVER_SPOT);
  await waitForDriverLocation(request, driver);
  return socket;
}

test.describe('rider core loop — Expo web', () => {
  test('appearance supports system, manual persistence, and manual precedence', async ({ browser }) => {
    const context = await newRiderContext(browser);
    try {
      const page = await context.newPage();
      await page.emulateMedia({ colorScheme: 'light' });
      await openApp(page, RIDER_URL, PICKUP);
      await expect(tid(page, 'rider-login')).toBeVisible({ timeout: 60_000 });

      await tid(page, 'rider-appearance-dark').click();
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
      await page.emulateMedia({ colorScheme: 'light' });
      await page.reload({ waitUntil: 'domcontentloaded' });
      await expect(tid(page, 'rider-login')).toBeVisible({ timeout: 60_000 });
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');

      await tid(page, 'rider-appearance-system').click();
      await page.emulateMedia({ colorScheme: 'dark' });
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
      await page.reload({ waitUntil: 'domcontentloaded' });
      await expect(tid(page, 'rider-login')).toBeVisible({ timeout: 60_000 });
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');

      await tid(page, 'rider-appearance-light').click();
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    } finally {
      await context.close();
    }
  });

  test('person marker is visible and centered on login without permission and after a location fix, then on Home', async ({ browser, request }) => {
    test.slow();
    const rider = await createAccount(request, uniqueCredentials('rider'));
    const noPermission = await browser.newContext({
      viewport: VIEWPORT,
      locale: 'en-US',
    });
    try {
      const page = await noPermission.newPage();
      await page.goto(RIDER_URL, { waitUntil: 'domcontentloaded' });
      await expect(tid(page, 'rider-login')).toBeVisible({ timeout: 60_000 });
      await expectMarkerCentered(page, 'rider-login-marker', 'rider-login-map');
      await expectMapAttribution(page);
    } finally {
      await noPermission.close();
    }

    const context = await newRiderContext(browser);
    try {
      const page = await context.newPage();
      await openApp(page, RIDER_URL, PICKUP);
      await expect(tid(page, 'rider-login')).toBeVisible({ timeout: 60_000 });
      await expectMarkerCentered(page, 'rider-login-marker', 'rider-login-map');
      await login(page, 'rider', rider);
      await expect(tid(page, 'rider-home')).toBeVisible();
      await expect(tid(page, 'rider-home-map')).toBeVisible();
      await expectMarkerCentered(page, 'rider-home-marker', 'rider-home-map');
      await expect(page.locator('[aria-label="Pickup"]')).toBeVisible();
    } finally {
      await context.close();
    }
  });

  test('map locator is present on Home and never writes ride state', async ({ browser, request }) => {
    const rider = await createAccount(request, uniqueCredentials('rider'));
    const context = await newRiderContext(browser);
    try {
      const page = await context.newPage();
      await openApp(page, RIDER_URL, PICKUP);
      await login(page, 'rider', rider);
      await expect(tid(page, 'rider-home-map')).toBeVisible();
      await expectMapAttribution(page);

      const locator = tid(page, 'rider-map-locator');
      await expect(locator).toBeVisible();
      await expect(locator).toBeInViewport();
      await expect(locator).toHaveAttribute('role', 'button');
      await expect(locator).toHaveAttribute('aria-label', 'Center on current location');
      const box = await locator.boundingBox();
      expect(box?.height ?? 0).toBeGreaterThanOrEqual(48);
      expect(box?.width ?? 0).toBeGreaterThanOrEqual(48);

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
        await expect(tid(page, 'rider-home')).toBeVisible();
        await expect(tid(page, 'rider-matching')).toHaveCount(0);
        expect(writes).toEqual([]);
      } finally {
        page.off('request', onRequest);
      }
    } finally {
      await context.close();
    }
  });

  test('confirmation sheet reviews stops/price/tier/payment, dismisses with zero POST, then submits once', async ({ browser, request }) => {
    test.slow();
    const rider = await createAccount(request, uniqueCredentials('rider'));
    const driver = await createAccount(request, uniqueCredentials('driver'));
    const context = await newRiderContext(browser);
    let companion: SocketCompanion | undefined;
    let page: Page | undefined;

    try {
      companion = await prepareDriverCompanion(request, driver);
      page = await context.newPage();
      await openApp(page, RIDER_URL, PICKUP);
      await login(page, 'rider', rider);
      await expect(tid(page, 'rider-home')).toBeVisible();

      // One intermediate stop in visit order, then the destination.
      await tid(page, 'rider-stop-add').click();
      await selectPlace(page, { alreadyOpen: true, query: 'E2E Transit' });
      await expect(tid(page, 'rider-stops')).toContainText('2 E2E Way');
      await selectPlace(page, { query: 'E2E Museum' });
      await expect(tid(page, 'rider-dropoff')).toContainText('3 E2E Way');
      await expect(tid(page, 'rider-quote')).toBeVisible({ timeout: 30_000 });
      await tid(page, 'rider-tier-sedan').click();
      const openReview = tid(page, 'rider-request');
      await expect(openReview).toBeEnabled();
      await expect(openReview).toContainText('Confirm ride');

      const ridePosts: Request[] = [];
      const onRequest = (outgoing: Request): void => {
        if (
          outgoing.method() === 'POST'
          && new URL(outgoing.url()).pathname.endsWith('/api/v1/rides')
        ) {
          ridePosts.push(outgoing);
        }
      };
      page.on('request', onRequest);

      await openReview.click();
      await expect(tid(page, 'rider-request-confirm')).toBeVisible();
      await expect(tid(page, 'rider-request-confirm-pickup')).toBeVisible();
      await expect(tid(page, 'rider-request-confirm-dropoff')).toContainText('3 E2E Way');
      await expect(tid(page, 'rider-request-confirm-stops')).toContainText('Stop 1');
      await expect(tid(page, 'rider-request-confirm-stop-0')).toContainText('2 E2E Way');
      await expect(tid(page, 'rider-request-confirm-tier')).toContainText(/sedan/i);
      await expect(tid(page, 'rider-request-confirm-tier')).toContainText('Price tier only');
      await expect(tid(page, 'rider-request-confirm-tier')).toContainText(/[0-9]+\.[0-9]{2}/);
      await expect(tid(page, 'rider-request-confirm-payment')).toContainText('No payment method');
      await expect(tid(page, 'rider-request-confirm-total')).toContainText(/[0-9]+\.[0-9]{2}/);
      await expect(tid(page, 'rider-request-confirm-total')).not.toContainText('Price unavailable');

      // Dismissing the review sheet must never create a ride.
      await tid(page, 'rider-request-confirm-dismiss').click();
      await expect(tid(page, 'rider-request-confirm')).toHaveCount(0);
      await expect(tid(page, 'rider-home')).toBeVisible();
      await expect(tid(page, 'rider-dropoff')).toContainText('3 E2E Way');
      expect(ridePosts).toHaveLength(0);

      // Re-open and explicitly submit; single-flight keeps a double-click to one POST.
      await openReview.click();
      await expect(tid(page, 'rider-request-confirm')).toBeVisible();
      const submit = tid(page, 'rider-request-confirm-submit');
      await submit.click();
      await submit.click({ force: true, timeout: 1_000 }).catch(() => undefined);

      await expect(tid(page, 'rider-matching')).toBeVisible({ timeout: 45_000 });
      await expect(tid(page, 'rider-request-confirm')).toHaveCount(0);
      await waitForRideStatus(request, rider, ['pending']);
      expect(ridePosts).toHaveLength(1);
      expect(ridePosts[0]?.headers()['idempotency-key']).toBeTruthy();
      page.off('request', onRequest);
    } finally {
      companion?.close();
      await context.close();
    }
  });

  test('login → quote/request → matching → trip → receipt', async ({ browser, request }) => {
    test.slow();
    const rider = await createAccount(request, uniqueCredentials('rider'));
    const driver = await createAccount(request, uniqueCredentials('driver'));
    const context = await newRiderContext(browser);
    let page: Page | undefined;
    let companion: SocketCompanion | undefined;

    try {
      // Dispatch is one-shot: the companion must be online, positioned and
      // socket-connected BEFORE the rider creates the ride.
      companion = await prepareDriverCompanion(request, driver);

      page = await context.newPage();
      page.on('console', (message) => {
        if (message.type() === 'error') console.log('Browser console:', message.text());
      });
      await openApp(page, RIDER_URL, PICKUP);
      await login(page, 'rider', rider);
      await expect(tid(page, 'rider-home-map')).toBeVisible();
      await expectMapAttribution(page);
      await expect(tid(page, 'rider-pickup')).toContainText('Current location');

      await requestRideThroughUi(page);
      await expect(tid(page, 'rider-matching')).toBeVisible({ timeout: 45_000 });
      await expect(tid(page, 'rider-map-locator')).toBeVisible();
      await expect(tid(page, 'rider-matching-status')).toBeVisible();
      await expect(tid(page, 'rider-matching').getByText('Finding a driver', { exact: true })).toHaveCount(1);
      await expect(tid(page, 'rider-eta-unavailable')).toBeVisible();
      await expect(page.getByText(/^ETA \d+ min$/)).toHaveCount(0);

      const { id: rideId } = await waitForRideStatus(request, rider, ['pending']);
      await acceptRideAsDriver(request, driver, rideId);

      await expect(tid(page, 'rider-trip')).toBeVisible({ timeout: 45_000 });
      await expect(tid(page, 'rider-map-locator')).toBeVisible();
      await expect(tid(page, 'rider-trip-status')).toBeVisible();
      await expect(tid(page, 'rider-driver-marker')).toBeVisible({ timeout: 45_000 });

      // Destination change is a confirm-then-PUT, not a silent move.
      await tid(page, 'rider-change-destination').click();
      await selectPlace(page, { alreadyOpen: true, query: 'E2E Transit' });
      const destinationRouteBodies: Array<Record<string, unknown>> = [];
      let confirmedDestination: { lat: number; lng: number } | undefined;
      page.on('request', (request) => {
        if (
          request.method() === 'PUT'
          && request.url().includes('/api/v1/rides/')
          && request.url().endsWith('/destination')
        ) {
          const body = request.postDataJSON() as { lat?: unknown; lng?: unknown };
          if (typeof body.lat === 'number' && typeof body.lng === 'number') {
            confirmedDestination = { lat: body.lat, lng: body.lng };
          }
        }
      });
      await page.route('**/api/v1/navigation/route*', async (route) => {
        expect(route.request().method()).toBe('POST');
        destinationRouteBodies.push(route.request().postDataJSON() as Record<string, unknown>);
        if (destinationRouteBodies.length === 1) {
          await route.fulfill({
            status: 500,
            contentType: 'application/json',
            body: JSON.stringify({ error: { code: 'INTERNAL', message: 'Route unavailable.' } }),
          });
          return;
        }
        await route.continue();
      });
      await tid(page, 'rider-confirm-destination').click();
      await expect(tid(page, 'rider-trip')).toBeVisible();
      await expect(tid(page, 'rider-route-retry')).toBeVisible();
      const retriedRoute = page.waitForResponse((response) =>
        response.url().includes('/api/v1/navigation/route') && response.request().method() === 'POST',
      );
      await tid(page, 'rider-route-retry').click();
      const retriedRouteResponse = await retriedRoute;
      await expect(retriedRouteResponse.status()).toBe(200);
      console.log('Destination retry response:', await retriedRouteResponse.text());
      await expect(tid(page, 'rider-route-retry')).toHaveCount(0);
      expect(destinationRouteBodies).toHaveLength(2);
      expect(destinationRouteBodies[1]).toEqual(destinationRouteBodies[0]);
      expect(destinationRouteBodies[0]?.stops).toBeUndefined();
      expect(confirmedDestination).toBeDefined();
      const destinationInRoute = (body: Record<string, unknown> | undefined) => ({
        lat: Number(body?.dropoff_lat),
        lng: Number(body?.dropoff_lng),
      });
      expect(destinationInRoute(destinationRouteBodies[0])).toEqual(confirmedDestination);
      expect(destinationInRoute(destinationRouteBodies[0])).not.toEqual({
        lat: 40.758,
        lng: -73.9855,
      });
      expect(destinationInRoute(destinationRouteBodies[1])).toEqual(confirmedDestination);
      await page.unroute('**/api/v1/navigation/route*');

      // Arrival is server-owned; the companion pushes a fix at the pickup.
      // Assert the in-progress trip UI before the terminal write moves the
      // rider to the receipt screen.
      await completeRideAsDriver(request, driver, PICKUP, async () => {
        await expect(tid(page, 'rider-trip-status')).toContainText(/on the way/i, {
          timeout: 15_000,
        });
      });

      await expect(tid(page, 'rider-receipt')).toBeVisible({ timeout: 45_000 });
      const { totalMinor, currency, minorUnitExponent } = await fetchReceipt(request, rider);
      await expectMoney(tid(page, 'rider-receipt-total'), {
        minorUnits: totalMinor,
        minorUnitExponent,
        currency,
      });

      // Move the physical fix before leaving the receipt so the post-Done
      // auto-location must run fresh instead of reusing the completed pickup.
      await context.setGeolocation(FRESH_PICKUP);
      await tid(page, 'rider-receipt-rate').click();
      await tid(page, 'rider-receipt-done').click();
      await expect(tid(page, 'rider-home')).toBeVisible();
      await expect(tid(page, 'rider-receipt')).toHaveCount(0);
      // Done clears the completed ride's request draft: empty dropoff/stops,
      // no quote/tier/route summary/error, and no stale enabled confirm CTA.
      await expect(tid(page, 'rider-dropoff')).toContainText('Where to?');
      await expect(tid(page, 'rider-dropoff')).not.toContainText('E2E Transit');
      await expect(tid(page, 'rider-stops').locator('[data-testid^="rider-stop-remove-"]')).toHaveCount(0);
      await expect(page.locator('[data-testid^="rider-tier-"]')).toHaveCount(0);
      await expect(tid(page, 'rider-route-summary')).toHaveCount(0);
      await expect(tid(page, 'rider-route-retry')).toHaveCount(0);
      await expect(tid(page, 'rider-cancel-success')).toHaveCount(0);
      await expect(tid(page, 'rider-request')).toBeDisabled();
      await expect(tid(page, 'rider-request')).toContainText('Confirm ride');
      // Normal fresh auto-location runs against the new physical fix.
      await expect(tid(page, 'rider-pickup')).toContainText('1 E2E Way', { timeout: 30_000 });
      await expect(tid(page, 'rider-pickup')).not.toContainText('Current location');
      // A new dropoff gets a fresh quote and enables the request CTA.
      await selectPlace(page, { query: 'E2E Museum' });
      await expect(tid(page, 'rider-dropoff')).toContainText('3 E2E Way');
      const freshTier = page.locator('[data-testid^="rider-tier-"]').first();
      await expect(freshTier).toBeVisible({ timeout: 30_000 });
      await freshTier.click();
      await expect(tid(page, 'rider-request')).toBeEnabled();
      await expect(tid(page, 'rider-request')).toContainText(/Confirm /);
    } finally {
      companion?.close();
      await context.close();
    }
  });

  test('login and reload with an active ride land on the current ride', async ({ browser, request }) => {
    test.slow();
    const rider = await createAccount(request, uniqueCredentials('rider'));
    const driver = await createAccount(request, uniqueCredentials('driver'));
    const context = await newRiderContext(browser);
    let companion: SocketCompanion | undefined;
    try {
      companion = await prepareDriverCompanion(request, driver);
      const rideId = await requestRideViaApi(request, rider);
      await acceptRideAsDriver(request, driver, rideId);
      await waitForRideStatus(request, driver, ['accepted', 'driver_arrived'], 30_000, rideId);

      const page = await context.newPage();
      await openApp(page, RIDER_URL, PICKUP);
      await expect(tid(page, 'rider-login')).toBeVisible({ timeout: 60_000 });
      await tid(page, 'rider-login-email').fill(rider.email);
      await tid(page, 'rider-login-password').fill(rider.password);
      await tid(page, 'rider-login-submit').click();
      await expect(tid(page, 'rider-trip')).toBeVisible({ timeout: 45_000 });
      await expect(tid(page, 'rider-home')).toHaveCount(0);

      await page.reload({ waitUntil: 'domcontentloaded' });
      await expect(tid(page, 'rider-trip')).toBeVisible({ timeout: 45_000 });
      await expect(tid(page, 'rider-home')).toHaveCount(0);
    } finally {
      companion?.close();
      await context.close();
    }
  });

  test('cancel ride sheet uses server reasons/fee and returns Home with a confirmed result', async ({ browser, request }) => {
    test.slow();
    const rider = await createAccount(request, uniqueCredentials('rider'));
    const driver = await createAccount(request, uniqueCredentials('driver'));
    const context = await newRiderContext(browser);
    let companion: SocketCompanion | undefined;
    try {
      companion = await prepareDriverCompanion(request, driver);
      const page = await context.newPage();
      await openApp(page, RIDER_URL, PICKUP);
      await login(page, 'rider', rider);

      await requestRideThroughUi(page);
      await expect(tid(page, 'rider-matching')).toBeVisible({ timeout: 45_000 });
      const { id: rideId } = await waitForRideStatus(request, rider, ['pending']);

      await tid(page, 'rider-cancel-ride').click();
      await expect(tid(page, 'rider-cancel-sheet')).toBeVisible();
      const reason = tid(page, 'rider-cancel-reason-rider_changed_plan');
      await expect(reason).toBeVisible({ timeout: 20_000 });
      const confirm = tid(page, 'rider-cancel-confirm');
      const confirmBox = await confirm.boundingBox();
      expect(confirmBox?.height ?? 0).toBeGreaterThanOrEqual(48);

      await reason.click();
      await expect(tid(page, 'rider-cancel-fee')).toContainText(/No cancellation fee/i, {
        timeout: 20_000,
      });
      await tid(page, 'rider-cancel-note').fill('Changed my plans');

      const cancelResponsePromise = page.waitForResponse((response) =>
        response.url().includes(`/api/v1/rides/${rideId}/cancel`)
        && response.request().method() === 'POST',
      );
      await confirm.click();
      const cancelResponse = await cancelResponsePromise;
      expect(cancelResponse.status()).toBe(200);
      const cancelRequest = cancelResponse.request();
      expect(cancelRequest.headers()['idempotency-key']).toBeTruthy();
      expect(cancelRequest.postDataJSON()).toEqual({
        reason_code: 'rider_changed_plan',
        note: 'Changed my plans',
      });

      await expect(tid(page, 'rider-cancel-success')).toBeVisible({ timeout: 30_000 });
      await expect(tid(page, 'rider-cancel-success')).toContainText('Rider changed plans');
      await expect(tid(page, 'rider-cancel-success')).toContainText(/No cancellation fee/i);
      await expect(tid(page, 'rider-home')).toBeVisible({ timeout: 30_000 });
      await expect(tid(page, 'rider-matching')).toHaveCount(0);
      await expect(tid(page, 'rider-cancel-sheet')).toHaveCount(0);
      // The cancellation result owns the bottom action bar while visible.
      await expect(tid(page, 'rider-request')).toHaveCount(0);
      await tid(page, 'rider-cancel-continue').click();
      await expect(tid(page, 'rider-cancel-success')).toHaveCount(0);
      await expect(tid(page, 'rider-request')).toBeVisible();
      // Previous destination stays selected, but the vehicle tier must be re-chosen.
      await expect(tid(page, 'rider-dropoff')).not.toContainText('Where to?');
      await expect(page.locator('[data-testid^="rider-tier-detail-"]')).toHaveCount(0);
      await waitForRideStatus(request, rider, ['cancelled'], 20_000, rideId);
    } finally {
      companion?.close();
      await context.close();
    }
  });

  test('a status change while the cancel sheet is open closes it and converges on the trip', async ({ browser, request }) => {
    test.slow();
    const rider = await createAccount(request, uniqueCredentials('rider'));
    const driver = await createAccount(request, uniqueCredentials('driver'));
    const context = await newRiderContext(browser);
    let companion: SocketCompanion | undefined;
    try {
      companion = await prepareDriverCompanion(request, driver);
      const page = await context.newPage();
      await openApp(page, RIDER_URL, PICKUP);
      await login(page, 'rider', rider);

      await requestRideThroughUi(page);
      await expect(tid(page, 'rider-matching')).toBeVisible({ timeout: 45_000 });
      const { id: rideId } = await waitForRideStatus(request, rider, ['pending']);
      await acceptRideAsDriver(request, driver, rideId);

      await expect(tid(page, 'rider-trip')).toBeVisible({ timeout: 45_000 });
      await waitForRideStatus(request, driver, ['accepted', 'driver_arrived'], 45_000, rideId);

      await tid(page, 'rider-cancel-ride').click();
      await expect(tid(page, 'rider-cancel-sheet')).toBeVisible();
      await expect(tid(page, 'rider-cancel-reason-rider_changed_plan')).toBeVisible({
        timeout: 20_000,
      });

      const { token } = await apiLogin(request, driver);
      const auth = { Authorization: `Bearer ${token}` };
      await request.put(`${API_BASE_URL}/api/v1/geo/driver/location`, {
        headers: auth,
        data: { lat: PICKUP.latitude, lng: PICKUP.longitude, heading: 0, speed: 0 },
      });
      await waitForRideStatus(request, driver, ['driver_arrived'], 45_000, rideId);
      const started = await request.put(`${API_BASE_URL}/api/v1/driver/rides/${rideId}/status`, {
        headers: { ...auth, 'Idempotency-Key': `e2e-start-${rideId}-${Date.now()}` },
        data: { status: 'in_progress' },
      });
      if (!started.ok()) {
        throw new Error(`start trip failed: ${started.status()} ${await started.text()}`);
      }
      await waitForRideStatus(request, driver, ['in_progress'], 20_000, rideId);

      await expect(tid(page, 'rider-cancel-sheet')).toHaveCount(0, { timeout: 20_000 });
      await expect(tid(page, 'rider-trip-status')).toContainText(/on the way/i, {
        timeout: 20_000,
      });
      await expect(tid(page, 'rider-cancel-open')).toHaveCount(0);
      await expect(tid(page, 'rider-trip')).toBeVisible();
    } finally {
      companion?.close();
      await context.close();
    }
  });

  test('an estimated route shows the banner instead of a confident solid line', async ({ browser, request }) => {
    const rider = await createAccount(request, uniqueCredentials('rider'));
    const context = await newRiderContext(browser);
    try {
      const page = await context.newPage();
      await installFixtureScenario(page, 'estimate');
      await openApp(page, RIDER_URL, PICKUP);
      await login(page, 'rider', rider);

      await selectPlace(page);
      await expectEstimateBanner(page, 'rider');
      // A banner is not an error: Retry must not appear on a successful estimate.
      await expect(tid(page, 'rider-route-retry')).toHaveCount(0);
    } finally {
      await context.close();
    }
  });

  test('a failed route shows Retry and no polyline', async ({ browser, request }) => {
    const rider = await createAccount(request, uniqueCredentials('rider'));
    const context = await newRiderContext(browser);
    try {
      const page = await context.newPage();
      await installFixtureScenario(page, 'outage');
      await openApp(page, RIDER_URL, PICKUP);
      await login(page, 'rider', rider);

      await selectPlace(page);
      await expectRouteError(page, 'rider');
      await expect(page.getByText('failed to calculate route')).toBeVisible({ timeout: 30_000 });
    } finally {
      await context.close();
    }
  });
});
