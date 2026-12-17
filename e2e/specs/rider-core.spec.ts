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

import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import {
  RIDER_URL,
  VIEWPORT,
  acceptRideAsDriver,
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

async function newRiderContext(browser: Browser): Promise<BrowserContext> {
  return browser.newContext({
    viewport: VIEWPORT,
    locale: 'en-US',
    permissions: ['geolocation'],
    geolocation: PICKUP,
  });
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
      await openApp(page, RIDER_URL, PICKUP);
      await login(page, 'rider', rider);
      await expect(tid(page, 'rider-home-map')).toBeVisible();
      await expectMapAttribution(page);

      await requestRideThroughUi(page);
      await expect(tid(page, 'rider-matching')).toBeVisible({ timeout: 45_000 });
      await expect(tid(page, 'rider-matching-status')).toBeVisible();

      const { id: rideId } = await waitForRideStatus(request, rider, ['pending']);
      await acceptRideAsDriver(request, driver, rideId);

      await expect(tid(page, 'rider-trip')).toBeVisible({ timeout: 45_000 });
      await expect(tid(page, 'rider-trip-status')).toBeVisible();
      await expect(tid(page, 'rider-driver-marker')).toBeVisible({ timeout: 45_000 });

      // Destination change is a confirm-then-PUT, not a silent move.
      await tid(page, 'rider-change-destination').click();
      await selectPlace(page, { alreadyOpen: true, query: 'E2E Transit' });
      await tid(page, 'rider-confirm-destination').click();
      await expect(tid(page, 'rider-trip')).toBeVisible();

      // Arrival is server-owned; the companion pushes a fix at the pickup.
      // Assert the in-progress trip UI before the terminal write moves the
      // rider to the receipt screen.
      await completeRideAsDriver(request, driver, PICKUP, async () => {
        await expect(tid(page, 'rider-trip-status')).toContainText(/trip in progress/i, {
          timeout: 15_000,
        });
      });

      await expect(tid(page, 'rider-receipt')).toBeVisible({ timeout: 45_000 });
      const { total, currency } = await fetchReceipt(request, rider);
      await expectMoney(tid(page, 'rider-receipt-total'), { majorUnits: total, currency });

      await tid(page, 'rider-receipt-rate').click();
      await tid(page, 'rider-receipt-done').click();
      await expect(tid(page, 'rider-home')).toBeVisible();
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
