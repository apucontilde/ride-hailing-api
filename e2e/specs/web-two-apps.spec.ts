/**
 * Two live Expo web UIs in one real ride — injected browser geolocation.
 *
 * Both roles are driven through their own app UI in two independent Playwright
 * contexts (separate origins and sessions): rider on :8092, driver on :8091,
 * both against the single real cmd/e2eserver on :8099. No API companion is used
 * for the ride: the rider quotes/requests through the UI, the driver goes
 * online, receives and accepts the real offer, moves along an injected
 * great-circle approach path, arrives through the server-owned proximity
 * geofence (there is no arrival button), then starts and completes the trip.
 *
 * Location movement is browser geolocation only. The helpers move the mocked
 * browser fix; they never fabricate ride, route, or screen state.
 */

import { expect, test } from '@playwright/test';
import {
  DRIVER_URL,
  RIDER_URL,
  createAccount,
  expectMapAttribution,
  expectMoney,
  fetchReceipt,
  holdLocation,
  login,
  moveLocation,
  nudgePosition,
  openRolePair,
  requestRideThroughUi,
  tid,
  uniqueCredentials,
  waitForDriverLocation,
  waitForDriverOnline,
  waitForRideStatus,
  type LatLng,
} from '../helpers';

const PICKUP: LatLng = { latitude: 40.7128, longitude: -74.006 };
// ~445 m north of pickup: inside dispatch's 500 m first search radius but well
// outside the server's 300 m nearby advisory and 80 m arrive gate.
const DRIVER_START: LatLng = { latitude: 40.7168, longitude: -74.006 };
// ~145 m north of pickup: still outside the 80 m arrive gate, so movement up to
// here cannot trigger driver_arrived.
const DRIVER_APPROACH: LatLng = { latitude: 40.7141, longitude: -74.006 };

test.describe('two live web apps — injected geolocation', () => {
  test('rider + driver UIs progress a real ride through an injected approach', async ({ browser, request }) => {
    test.slow();
    const rider = await createAccount(request, uniqueCredentials('rider'));
    const driver = await createAccount(request, uniqueCredentials('driver'));
    const pair = await openRolePair(browser, {
      rider: { url: RIDER_URL, position: PICKUP },
      driver: { url: DRIVER_URL, position: DRIVER_START },
    });
    let holdAbort: AbortController | undefined;
    let holdRun: Promise<void> | undefined;

    try {
      const riderPage = pair.rider.page;
      const driverPage = pair.driver.page;

      await Promise.all([
        login(riderPage, 'rider', rider),
        login(driverPage, 'driver', driver),
      ]);
      await expect(tid(riderPage, 'rider-home-map')).toBeVisible();
      await expectMapAttribution(riderPage);
      await expect(tid(driverPage, 'driver-map')).toBeVisible();
      await expectMapAttribution(driverPage);

      // Driver goes online through its own UI. The server needs a fresh
      // driver_positions row before dispatch can find the driver.
      await tid(driverPage, 'driver-online-toggle').click();
      await waitForDriverOnline(request, driver);
      await waitForDriverLocation(request, driver);

      // Keep the stationary driver's fix fresh while the rider searches,
      // quotes and requests the ride.
      holdAbort = new AbortController();
      holdRun = holdLocation(pair.driver.context, DRIVER_START, {
        intervalMs: 3_000,
        durationMs: 60_000,
        origin: DRIVER_URL,
        signal: holdAbort.signal,
      });

      let rideId: string;
      try {
        // Rider quote/request through the real UI, using the pinned pickup.
        await requestRideThroughUi(riderPage);
        await expect(tid(riderPage, 'rider-matching')).toBeVisible({ timeout: 45_000 });

        // Real dispatch offer arrives on the driver's UI and is accepted there.
        await expect(tid(driverPage, 'driver-offer')).toBeVisible({ timeout: 45_000 });
        await expect(tid(driverPage, 'driver-offer-countdown')).toBeVisible();
        await tid(driverPage, 'driver-offer-accept').click();

        await expect(tid(driverPage, 'driver-trip')).toBeVisible({ timeout: 45_000 });
        await expect(tid(riderPage, 'rider-trip')).toBeVisible({ timeout: 45_000 });
        await expect(tid(driverPage, 'driver-trip-stage')).toContainText(/accepted|en route/i);
        await expect(tid(riderPage, 'rider-driver-marker')).toBeVisible({ timeout: 45_000 });

        const accepted = await waitForRideStatus(request, driver, ['accepted'], 45_000);
        rideId = accepted.id;
      } finally {
        holdAbort.abort();
        await holdRun;
      }

      // Driver approaches via real browser geolocation updates. This stops
      // outside the arrive gate, so the server must still report `accepted`.
      await moveLocation(pair.driver.context, DRIVER_START, DRIVER_APPROACH, {
        durationMs: 5_000,
        steps: 10,
        origin: DRIVER_URL,
      });
      // Final kerb nudge: ~145 m north of pickup + 170 m south lands ~25 m
      // south of pickup, inside the 80 m arrive radius.
      await nudgePosition(pair.driver.context, 170, {
        bearingDeg: 180,
        origin: DRIVER_URL,
      });

      // Arrival is server-owned: the moved fix crosses the proximity geofence
      // and advances the ride to driver_arrived; no UI arrival button is clicked.
      await waitForRideStatus(request, driver, ['driver_arrived'], 45_000, rideId);
      await expect(tid(driverPage, 'driver-trip-stage')).toContainText(/at pickup/i, { timeout: 45_000 });
      await expect(tid(driverPage, 'driver-trip-stage-arrived')).toContainText(/at pickup/i);

      await tid(driverPage, 'driver-trip-start').click();
      await expect(tid(driverPage, 'driver-trip-stage')).toContainText(/in progress/i, { timeout: 45_000 });
      await waitForRideStatus(request, driver, ['in_progress'], 45_000, rideId);
      await expect(tid(riderPage, 'rider-trip-status')).toContainText(/on the way/i, { timeout: 45_000 });

      await tid(driverPage, 'driver-trip-complete').click();
      await expect(tid(driverPage, 'driver-receipt')).toBeVisible({ timeout: 45_000 });
      await expect(tid(driverPage, 'driver-trip-stage-completed')).toContainText(/trip complete/i, {
        timeout: 45_000,
      });
      await waitForRideStatus(request, driver, ['completed'], 45_000, rideId);
      await expect(tid(riderPage, 'rider-receipt')).toBeVisible({ timeout: 45_000 });

      // Both receipt totals are the server's authoritative final charge.
      const { totalMinor, currency, minorUnitExponent } = await fetchReceipt(request, rider);
      await expect(tid(riderPage, 'rider-receipt-total')).toContainText(/\d[.,]\d{2}\b/, {
        timeout: 45_000,
      });
      await expect(tid(driverPage, 'driver-receipt-total')).toContainText(/\d[.,]\d{2}\b/, {
        timeout: 45_000,
      });
      await expectMoney(tid(riderPage, 'rider-receipt-total'), {
        minorUnits: totalMinor,
        minorUnitExponent,
        currency,
      });
      await expectMoney(tid(driverPage, 'driver-receipt-total'), {
        minorUnits: totalMinor,
        minorUnitExponent,
        currency,
      });

      await tid(riderPage, 'rider-receipt-done').click();
      await expect(tid(riderPage, 'rider-home')).toBeVisible({ timeout: 45_000 });
    } finally {
      holdAbort?.abort();
      if (holdRun) await holdRun.catch(() => undefined);
      await pair.close();
    }
  });
});
