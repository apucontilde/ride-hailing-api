/**
 * Driver thin loop on Expo web, driven through the committed testID contract.
 *
 * Real path: cmd/e2eserver + /ws. The driver UI does login → online → offer →
 * trip stages → receipt/earnings/rating. The rider companion creates one real
 * ride through the API; the rider UI itself is covered in rider-core.spec.ts.
 * Arrival is NOT clicked: moving the pinned fix to the pickup makes the server
 * geofence emit `driver_arrived`, exactly as the flow spec requires.
 *
 * Fixture path: `unknown-eta` rewrites `eta_seconds` on the real /ws offer
 * (keeping the socket live) from the packages/test-kit fixture value. No other
 * message or endpoint is modified.
 *
 * These selectors are locked in design/specs/e2e-contract.md and exercised by
 * this suite: online toggle, offer sheet/accept, trip stage/start/complete and
 * the receipt/earnings/rate controls. The app never renders an "arrived"
 * button — arrival is server-owned. A selector rename must update the contract
 * first.
 */

import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import {
  DRIVER_URL,
  VIEWPORT,
  createAccount,
  expectEtaUnavailable,
  expectMapAttribution,
  expectMoney,
  fetchEarnings,
  fetchReceipt,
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
const PICKUP_FIX: LatLng = { latitude: 40.71281, longitude: -74.00601 };
const DRIVER_SPOT: LatLng = { latitude: 40.713, longitude: -74.006 };

async function newDriverContext(browser: Browser): Promise<BrowserContext> {
  return browser.newContext({
    viewport: VIEWPORT,
    locale: 'en-US',
    permissions: ['geolocation'],
    geolocation: DRIVER_SPOT,
  });
}

/** Login + go online through the UI; the server reads are sync points only. */
async function goOnlineThroughUi(
  page: Page,
  context: BrowserContext,
  driver: Credentials,
  request: Parameters<typeof waitForDriverOnline>[0],
): Promise<void> {
  await openApp(page, DRIVER_URL, DRIVER_SPOT);
  await login(page, 'driver', driver);
  await expect(tid(page, 'driver-map')).toBeVisible();
  await expectMapAttribution(page);

  await tid(page, 'driver-online-toggle').click();
  await waitForDriverOnline(request, driver);
  // A stationary driver still needs a fresh driver_positions row for dispatch.
  await nudgeLocation(context, PICKUP);
  await waitForDriverLocation(request, driver);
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

      await requestRideViaApi(request, rider);

      await expect(tid(page, 'driver-offer')).toBeVisible({ timeout: 45_000 });
      await expect(tid(page, 'driver-offer-countdown')).toBeVisible();
      await tid(page, 'driver-offer-accept').click();

      await expect(tid(page, 'driver-trip')).toBeVisible({ timeout: 45_000 });
      await expect(tid(page, 'driver-trip-stage')).toContainText(/accepted|en route/i);

      // Force a fresh fix at the pickup; geolocator does not re-emit while
      // stationary, and the server (not a UI button) owns driver_arrived.
      await nudgeLocation(context, PICKUP_FIX);

      // Server-owned arrival: the app pushes the moved fix; no UI button.
      await waitForRideStatus(request, driver, ['driver_arrived'], 45_000);
      await expect(tid(page, 'driver-trip-stage')).toContainText(/arrived/i, { timeout: 45_000 });

      await tid(page, 'driver-trip-start').click();
      await expect(tid(page, 'driver-trip-stage')).toContainText(/in progress/i, { timeout: 45_000 });

      await tid(page, 'driver-trip-complete').click();
      await expect(tid(page, 'driver-receipt')).toBeVisible({ timeout: 45_000 });
      const { total, currency } = await fetchReceipt(request, rider);
      await expectMoney(tid(page, 'driver-receipt-total'), { majorUnits: total, currency });

      await expect(tid(page, 'driver-earnings')).toBeVisible({ timeout: 45_000 });
      const earnings = await fetchEarnings(request, driver);
      await expectMoney(tid(page, 'driver-earnings'), {
        cents: earnings.availableCents,
        currency: earnings.currency,
      });

      await tid(page, 'driver-rate-rider').click();
      await tid(page, 'driver-rate-submit').click();
      await expect(tid(page, 'driver-earnings')).toBeVisible();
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

      await expect(tid(page, 'driver-settings')).toBeVisible();
      await tid(page, 'driver-appearance-light').click();
      await expect(tid(page, 'driver-app-root')).toHaveAttribute('data-appearance', 'light');

      await page.reload();
      await expect(tid(page, 'driver-settings')).toBeVisible({ timeout: 45_000 });
      await expect(tid(page, 'driver-app-root')).toHaveAttribute('data-appearance', 'light');

      await tid(page, 'driver-appearance-system').click();
      await page.emulateMedia({ colorScheme: 'dark' });
      await expect(tid(page, 'driver-app-root')).toHaveAttribute('data-appearance', 'dark');
    } finally {
      await context.close();
    }
  });

  test('an unknown ETA renders ETA unavailable, never 300', async ({ browser, request }) => {
    const rider = await createAccount(request, uniqueCredentials('rider'));
    const driver = await createAccount(request, uniqueCredentials('driver'));
    const context = await newDriverContext(browser);
    try {
      const page = await context.newPage();
      await installFixtureScenario(page, 'unknown-eta');
      await goOnlineThroughUi(page, context, driver, request);

      await requestRideViaApi(request, rider);
      await expect(tid(page, 'driver-offer')).toBeVisible({ timeout: 45_000 });
      await expectEtaUnavailable(page, 'driver');
      await expect(tid(page, 'driver-offer-countdown')).toBeVisible();
    } finally {
      await context.close();
    }
  });
});
