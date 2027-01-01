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
  addStopFromEditor,
  openItineraryEditor,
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

// ---------------------------------------------------------------------------
// Rider ready-route snapped fixtures (resolved road-edge-snap plan)
// ---------------------------------------------------------------------------

interface RoutePoint {
  readonly lat: number;
  readonly lng: number;
}

interface SnappedWaypoint {
  readonly raw_lat: number;
  readonly raw_lng: number;
  readonly snapped_lat: number;
  readonly snapped_lng: number;
}

interface WaypointRouteBody {
  readonly pickup_lat: number;
  readonly pickup_lng: number;
  readonly dropoff_lat: number;
  readonly dropoff_lng: number;
  readonly stops?: ReadonlyArray<{ readonly lat: number; readonly lng: number; readonly address?: string }>;
}

interface SnappedRouteResponse {
  readonly polyline: RoutePoint[];
  readonly snapped_waypoints: SnappedWaypoint[];
  readonly total_distance_m: number;
  readonly total_duration_s: number;
  readonly total_ascent_m: number;
  readonly total_descent_m: number;
  readonly elevation_aware: boolean;
  readonly is_estimate: boolean;
}

/**
 * Deterministic rider-ready road projection distinct from the raw request pin
 * so the request/response seam proves raw inputs vs snapped display geometry
 * even though cmd/e2eserver's mock edge snap is identity-only.
 */
function riderSnappedPoint(point: RoutePoint): RoutePoint {
  return { lat: point.lat + 0.0004, lng: point.lng + 0.0002 };
}

/** Canonical ordered raw route points: pickup, stops..., dropoff. */
function routeRawPoints(body: WaypointRouteBody): RoutePoint[] {
  const stops = Array.isArray(body.stops) ? body.stops : [];
  return [
    { lat: body.pickup_lat, lng: body.pickup_lng },
    ...stops.map((stop) => ({ lat: stop.lat, lng: stop.lng })),
    { lat: body.dropoff_lat, lng: body.dropoff_lng },
  ];
}

/**
 * Deterministic multi-bend road geometry between two snapped waypoints. The
 * orthogonal curve offsets are derived from the leg length so every leg has
 * real bends without ever coinciding with a raw request pin or snapped stop.
 */
function riderRoadBends(
  from: RoutePoint,
  to: RoutePoint,
  forbidden: ReadonlySet<string>,
): RoutePoint[] {
  const dLat = to.lat - from.lat;
  const dLng = to.lng - from.lng;
  const length = Math.hypot(dLat, dLng);
  if (length === 0) return [];
  const perpLat = -dLng / length;
  const perpLng = dLat / length;
  const bends: RoutePoint[] = [];
  for (const [t, factor] of [
    [0.18, 0.08],
    [0.42, -0.07],
    [0.68, 0.09],
    [0.86, -0.05],
  ] as const) {
    const offset = length * factor;
    const point = {
      lat: from.lat + dLat * t + perpLat * offset,
      lng: from.lng + dLng * t + perpLng * offset,
    };
    if (!forbidden.has(`${point.lat}:${point.lng}`)) bends.push(point);
  }
  return bends;
}

/** Ready road route: snapped endpoints/dense curved geometry + raw+snapped waypoints. */
function buildRiderReadyRoute(body: WaypointRouteBody): SnappedRouteResponse {
  const rawWaypoints = routeRawPoints(body);
  const waypoints: SnappedWaypoint[] = rawWaypoints.map((raw) => {
    const snapped = riderSnappedPoint(raw);
    return {
      raw_lat: raw.lat,
      raw_lng: raw.lng,
      snapped_lat: snapped.lat,
      snapped_lng: snapped.lng,
    };
  });
  const forbidden = new Set<string>();
  for (const point of rawWaypoints) forbidden.add(`${point.lat}:${point.lng}`);
  for (const waypoint of waypoints) {
    forbidden.add(`${waypoint.snapped_lat}:${waypoint.snapped_lng}`);
  }
  const polyline: RoutePoint[] = [];
  const pushUnique = (point: RoutePoint): void => {
    const previous = polyline[polyline.length - 1];
    if (!previous || previous.lat !== point.lat || previous.lng !== point.lng) {
      polyline.push(point);
    }
  };
  waypoints.forEach((waypoint, index) => {
    const snapped = { lat: waypoint.snapped_lat, lng: waypoint.snapped_lng };
    if (index === 0) {
      pushUnique(snapped);
      return;
    }
    const previous = waypoints[index - 1]!;
    const from = { lat: previous.snapped_lat, lng: previous.snapped_lng };
    for (const bend of riderRoadBends(from, snapped, forbidden)) pushUnique(bend);
    pushUnique(snapped);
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

function routePointIndex(points: readonly RoutePoint[], target: RoutePoint): number {
  return points.findIndex((point) => point.lat === target.lat && point.lng === target.lng);
}

/**
 * Contract assertion for a rider ready route: request body remains raw
 * (pickup/stops/dropoff) while response polyline starts/ends at snapped road
 * projections, passes each snapped stop in order, omits raw pins, and carries
 * canonical-order `snapped_waypoints` matching the emitted API shape (only
 * raw/snapped coordinates; array order is the waypoint identity).
 */
function expectReadyRouteResponse(
  response: SnappedRouteResponse,
  request: WaypointRouteBody,
): void {
  const rawWaypoints = routeRawPoints(request);
  expect(response.is_estimate).toBe(false);

  const waypoints = response.snapped_waypoints ?? [];
  expect(waypoints).toHaveLength(rawWaypoints.length);
  rawWaypoints.forEach((raw, index) => {
    const snapped = riderSnappedPoint(raw);
    const actual = waypoints[index];
    expect(actual).toBeDefined();
    expect(Object.keys(actual ?? {}).sort()).toEqual([
      'raw_lat',
      'raw_lng',
      'snapped_lat',
      'snapped_lng',
    ]);
    expect(actual?.raw_lat).toBe(raw.lat);
    expect(actual?.raw_lng).toBe(raw.lng);
    expect(actual?.snapped_lat).toBeCloseTo(snapped.lat, 9);
    expect(actual?.snapped_lng).toBeCloseTo(snapped.lng, 9);
    expect(actual?.snapped_lat).not.toBe(actual?.raw_lat);
    expect(actual?.snapped_lng).not.toBe(actual?.raw_lng);
  });

  const polyline = response.polyline;
  expect(polyline.length).toBeGreaterThanOrEqual(2);
  const pickupSnap = riderSnappedPoint(rawWaypoints[0]);
  const dropoffRaw = rawWaypoints[rawWaypoints.length - 1];
  const dropoffSnap = riderSnappedPoint(dropoffRaw);
  expect(polyline[0]).toEqual(pickupSnap);
  expect(polyline[polyline.length - 1]).toEqual(dropoffSnap);
  expect(routePointIndex(polyline, rawWaypoints[0])).toBe(-1);
  expect(routePointIndex(polyline, dropoffRaw)).toBe(-1);

  let previousStopIndex = 0;
  const orderedWaypointIndices = [0];
  for (let index = 1; index < rawWaypoints.length - 1; index += 1) {
    const raw = rawWaypoints[index];
    const snapped = riderSnappedPoint(raw);
    const stopIndex = routePointIndex(polyline, snapped);
    expect(stopIndex).toBeGreaterThan(previousStopIndex);
    previousStopIndex = stopIndex;
    orderedWaypointIndices.push(stopIndex);
    expect(routePointIndex(polyline, raw)).toBe(-1);
  }
  const dropoffIndex = routePointIndex(polyline, dropoffSnap);
  expect(dropoffIndex).toBe(polyline.length - 1);
  orderedWaypointIndices.push(dropoffIndex);
  expect(
    polyline.filter((point) => point.lat === dropoffSnap.lat && point.lng === dropoffSnap.lng),
  ).toHaveLength(1);
  // Realistic road geometry is denser than the waypoints: every leg between
  // ordered pickup/stops/dropoff carries at least one intermediate bend.
  expect(polyline.length).toBeGreaterThan(rawWaypoints.length);
  for (let index = 1; index < orderedWaypointIndices.length; index += 1) {
    expect(orderedWaypointIndices[index]! - orderedWaypointIndices[index - 1]!).toBeGreaterThan(1);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function enrichRiderRide(value: unknown): unknown {
  if (!isRecord(value)) return value;
  const ride: Record<string, unknown> = { ...value };
  for (const prefix of ['pickup', 'dropoff'] as const) {
    const lat = ride[`${prefix}_lat`];
    const lng = ride[`${prefix}_lng`];
    if (typeof lat === 'number' && typeof lng === 'number' && Number.isFinite(lat) && Number.isFinite(lng)) {
      const snapped = riderSnappedPoint({ lat, lng });
      ride[`${prefix}_snapped_lat`] = snapped.lat;
      ride[`${prefix}_snapped_lng`] = snapped.lng;
    }
  }
  return ride;
}

function enrichRiderStop(value: unknown): unknown {
  if (!isRecord(value)) return value;
  const stop: Record<string, unknown> = { ...value };
  const lat = stop.lat;
  const lng = stop.lng;
  if (typeof lat === 'number' && typeof lng === 'number' && Number.isFinite(lat) && Number.isFinite(lng)) {
    const snapped = riderSnappedPoint({ lat, lng });
    stop.snapped_lat = snapped.lat;
    stop.snapped_lng = snapped.lng;
  }
  return stop;
}

function enrichRiderRidePayload(payload: unknown): unknown {
  if (!isRecord(payload)) return payload;
  const next: Record<string, unknown> = { ...payload };
  if (next.ride && typeof next.ride === 'object') next.ride = enrichRiderRide(next.ride);
  if (Array.isArray(next.stops)) next.stops = next.stops.map(enrichRiderStop);
  if (next.stop && typeof next.stop === 'object') next.stop = enrichRiderStop(next.stop);
  if (Array.isArray(next.rides)) next.rides = next.rides.map(enrichRiderRide);
  return next;
}

function enrichRiderPlace(value: unknown): unknown {
  if (!isRecord(value)) return value;
  const place: Record<string, unknown> = { ...value };
  const lat = place.lat;
  const lng = place.lng;
  if (typeof lat === 'number' && typeof lng === 'number' && Number.isFinite(lat) && Number.isFinite(lng)) {
    const snapped = riderSnappedPoint({ lat, lng });
    place.snapped_lat = snapped.lat;
    place.snapped_lng = snapped.lng;
  }
  return place;
}

function enrichRiderRideUpdatedFrame(payload: Record<string, unknown>): Record<string, unknown> {
  if (payload.type !== 'ride.updated') return payload;
  const data = isRecord(payload.data) ? payload.data : payload;
  const nextData: Record<string, unknown> = { ...data };
  let changed = false;
  for (const key of ['pickup', 'dropoff'] as const) {
    if (isRecord(data[key])) {
      nextData[key] = enrichRiderPlace(data[key]);
      changed = true;
    }
  }
  if (!changed) return payload;
  return data === payload ? nextData : { ...payload, data: nextData };
}

/**
 * Intercept rider ready-route requests and fulfill snapped geometry built from
 * the raw request body (request body itself stays raw). Rider ride/stop REST
 * responses are enriched with additive snapped fields and WS `ride.updated`
 * pickup/dropoff PlaceInfo frames carry additive snapped fields. Every other
 * request/message passes through to cmd/e2eserver.
 */
async function installRiderSnappedRouteFixture(page: Page): Promise<void> {
  await page.route('**/api/v1/**', async (route) => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    if (request.method() === 'POST' && pathname === '/api/v1/navigation/route') {
      const body = request.postDataJSON() as WaypointRouteBody;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(buildRiderReadyRoute(body)),
      });
      return;
    }
    const isRiderRide = pathname === '/api/v1/rides'
      || pathname === '/api/v1/rides/current'
      || /^\/api\/v1\/rides\/[^/]+$/.test(pathname)
      || /^\/api\/v1\/rides\/[^/]+\/destination$/.test(pathname);
    if (!isRiderRide) {
      await route.continue();
      return;
    }
    const response = await route.fetch();
    if (response.status() !== 200 && response.status() !== 201) {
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
      body: JSON.stringify(enrichRiderRidePayload(payload)),
    });
  });

  await page.routeWebSocket(/\/ws(?:[?#]|$)/, (ws) => {
    const server = ws.connectToServer();
    server.onMessage((message) => {
      const raw = typeof message === 'string' ? message : message.toString();
      try {
        const payload = JSON.parse(raw) as Record<string, unknown>;
        const next = enrichRiderRideUpdatedFrame(payload);
        ws.send(next === payload ? raw : JSON.stringify(next));
      } catch {
        ws.send(raw);
      }
    });
  });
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
      // The ready quote route returns snapped geometry/waypoints while the
      // confirmation/stops callouts below stay raw place labels/addresses.
      await installRiderSnappedRouteFixture(page);
      await openApp(page, RIDER_URL, PICKUP);
      await login(page, 'rider', rider);
      await expect(tid(page, 'rider-home')).toBeVisible();

      // Destination first gates Add stop; the editor adds one intermediate stop.
      await expect(tid(page, 'rider-stop-add')).toHaveCount(0);
      await selectPlace(page, { query: 'E2E Museum' });
      await expect(tid(page, 'rider-dropoff')).toContainText('Destination');
      await expect(tid(page, 'rider-dropoff')).toContainText('3 E2E Way');
      await expect(tid(page, 'rider-stop-add')).toBeVisible();
      await openItineraryEditor(page);
      await expect(tid(page, 'rider-itinerary-editor-destination')).toContainText('Destination');
      await expect(tid(page, 'rider-itinerary-editor-destination')).toContainText('3 E2E Way');
      await addStopFromEditor(page, 'E2E Transit');
      await expect(tid(page, 'rider-itinerary-editor-stop-0')).toContainText('2 E2E Way');
      await tid(page, 'rider-itinerary-editor-close').click();
      await expect(tid(page, 'rider-itinerary-editor')).toHaveCount(0);
      await expect(tid(page, 'rider-stops')).toContainText('2 E2E Way');
      await expect(tid(page, 'rider-quote')).toBeVisible({ timeout: 30_000 });
      await expect(tid(page, 'rider-tier-sedan')).toBeVisible({ timeout: 30_000 });
      await tid(page, 'rider-tier-sedan').click();
      // No saved default method: the collapsed control resolves explicit Cash.
      await expect(tid(page, 'rider-request-payment-selected')).toContainText('Cash');
      await expect(tid(page, 'rider-request-payment-selected')).toContainText('Default');
      await expect(tid(page, 'rider-request-payment-menu')).toHaveCount(0);
      await expect(tid(page, 'rider-request-payment-none')).toHaveCount(0);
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
      await expect(tid(page, 'rider-request-confirm-dropoff')).toContainText('Destination');
      await expect(tid(page, 'rider-request-confirm-dropoff')).toContainText('3 E2E Way');
      await expect(tid(page, 'rider-request-confirm-stops')).toContainText('Stop 1');
      await expect(tid(page, 'rider-request-confirm-stop-0')).toContainText('2 E2E Way');
      await expect(tid(page, 'rider-request-confirm-tier')).toContainText(/sedan/i);
      await expect(tid(page, 'rider-request-confirm-tier')).toContainText('Price tier only');
      await expect(tid(page, 'rider-request-confirm-tier')).toContainText('Fare details');
      await expect(tid(page, 'rider-request-confirm-payment')).toContainText('Cash');
      await expect(tid(page, 'rider-request-confirm-payment')).toContainText(
        'Pay the driver directly. The app only records that payment was received.',
      );
      await expect(tid(page, 'rider-request-confirm-payment')).not.toContainText('No payment method');
      await expect(tid(page, 'rider-request-confirm-total')).toContainText(/[0-9]+\.[0-9]{2}/);
      await expect(tid(page, 'rider-request-confirm-total')).not.toContainText('Price unavailable');
      await expect(tid(page, 'rider-request-confirm-submit')).toBeInViewport();
      await expect(tid(page, 'rider-request-confirm-dismiss')).toBeInViewport();
      await page.getByText('Fare details', { exact: true }).click();
      await expect(tid(page, 'rider-request-confirm-tier')).toContainText('Base fare');
      await page.getByText('Hide fare details', { exact: true }).click();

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
      // Explicit Cash create body: type only, never a saved method id.
      const createBody = ridePosts[0]?.postDataJSON() as Record<string, unknown>;
      expect(createBody.payment_method_type).toBe('cash');
      expect('payment_method_id' in createBody).toBe(false);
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
    let page: Page;
    let companion: SocketCompanion | undefined;

    try {
      // Dispatch is one-shot: the companion must be online, positioned and
      // socket-connected BEFORE the rider creates the ride.
      companion = await prepareDriverCompanion(request, driver);

      page = await context.newPage();
      await installRiderSnappedRouteFixture(page);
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
      await expect(tid(page, 'rider-matching-status')).not.toContainText('RIDE REQUESTED');
      await expect(tid(page, 'rider-ride-payment-summary')).toBeVisible();
      await expect(tid(page, 'rider-eta-unavailable')).toBeVisible();
      await expect(page.getByText(/^ETA \d+ min$/)).toHaveCount(0);

      const { id: rideId } = await waitForRideStatus(request, rider, ['pending']);
      await acceptRideAsDriver(request, driver, rideId);

      await expect(tid(page, 'rider-trip')).toBeVisible({ timeout: 45_000 });
      await expect(tid(page, 'rider-map-locator')).toBeVisible();
      await expect(tid(page, 'rider-trip-status')).toBeVisible();
      await expect(tid(page, 'rider-trip-status')).not.toContainText('DRIVER ASSIGNED');
      await expect(tid(page, 'rider-ride-payment-summary')).toBeVisible();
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
        await route.fallback();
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
      const retriedRoutePayload = await retriedRouteResponse.json() as SnappedRouteResponse;
      expectReadyRouteResponse(
        retriedRoutePayload,
        retriedRouteResponse.request().postDataJSON() as WaypointRouteBody,
      );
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
      await expect(page.locator('[aria-label="Pickup"]')).toBeVisible();
      await expect(page.locator('[aria-label="Destination"]')).toHaveCount(1);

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
      await installRiderSnappedRouteFixture(page);
      const restoreRouteBodies: Array<Record<string, unknown>> = [];
      let allowRestoreRoute = false;
      await page.route('**/api/v1/navigation/route*', async (route) => {
        expect(route.request().method()).toBe('POST');
        restoreRouteBodies.push(route.request().postDataJSON() as Record<string, unknown>);
        if (!allowRestoreRoute) {
          await route.fulfill({
            status: 500,
            contentType: 'application/json',
            body: JSON.stringify({ error: { code: 'INTERNAL', message: 'Route unavailable.' } }),
          });
          return;
        }
        await route.fallback();
      });
      await openApp(page, RIDER_URL, PICKUP);
      await expect(tid(page, 'rider-login')).toBeVisible({ timeout: 60_000 });
      await tid(page, 'rider-login-email').fill(rider.email);
      await tid(page, 'rider-login-password').fill(rider.password);
      const restoredRideResponsePromise = page.waitForResponse((response) =>
        response.url().includes('/api/v1/rides/current')
        && response.request().method() === 'GET'
        && response.status() === 200,
      );
      await tid(page, 'rider-login-submit').click();
      await expect(tid(page, 'rider-trip')).toBeVisible({ timeout: 45_000 });
      await expect(tid(page, 'rider-home')).toHaveCount(0);

      const rawRestoredPickup = { lat: 40.7128, lng: -74.006 };
      const rawRestoredDropoff = { lat: 40.758, lng: -73.9855 };
      const restoredRideResponse = await restoredRideResponsePromise;
      const restoredRideBody = await restoredRideResponse.json() as {
        ride?: Record<string, unknown> | null;
      };
      const restoredRide = restoredRideBody.ride;
      expect(restoredRide).toBeTruthy();
      expect(restoredRide?.pickup_lat).toBe(rawRestoredPickup.lat);
      expect(restoredRide?.pickup_lng).toBe(rawRestoredPickup.lng);
      expect(restoredRide?.dropoff_lat).toBe(rawRestoredDropoff.lat);
      expect(restoredRide?.dropoff_lng).toBe(rawRestoredDropoff.lng);
      expect(restoredRide?.pickup_snapped_lat).toBeCloseTo(riderSnappedPoint(rawRestoredPickup).lat, 9);
      expect(restoredRide?.pickup_snapped_lng).toBeCloseTo(riderSnappedPoint(rawRestoredPickup).lng, 9);
      expect(restoredRide?.dropoff_snapped_lat).toBeCloseTo(riderSnappedPoint(rawRestoredDropoff).lat, 9);
      expect(restoredRide?.dropoff_snapped_lng).toBeCloseTo(riderSnappedPoint(rawRestoredDropoff).lng, 9);

      // A restored active ride fetches its route immediately; on failure it
      // clears the line and exposes the existing route retry.
      await expect(tid(page, 'rider-route-retry')).toBeVisible({ timeout: 30_000 });
      expect(restoreRouteBodies.length).toBeGreaterThanOrEqual(1);
      expect(restoreRouteBodies[0]?.stops).toBeUndefined();
      expect(restoreRouteBodies[0]?.pickup_lat).toBe(rawRestoredPickup.lat);
      expect(restoreRouteBodies[0]?.pickup_lng).toBe(rawRestoredPickup.lng);
      expect(restoreRouteBodies[0]?.dropoff_lat).toBe(rawRestoredDropoff.lat);
      expect(restoreRouteBodies[0]?.dropoff_lng).toBe(rawRestoredDropoff.lng);
      const restoredRetry = page.waitForResponse((response) =>
        response.url().includes('/api/v1/navigation/route')
        && response.request().method() === 'POST',
      );
      allowRestoreRoute = true;
      await tid(page, 'rider-route-retry').click();
      const restoredRetryResponse = await restoredRetry;
      expect(restoredRetryResponse.status()).toBe(200);
      expectReadyRouteResponse(
        await restoredRetryResponse.json() as SnappedRouteResponse,
        restoredRetryResponse.request().postDataJSON() as WaypointRouteBody,
      );
      await expect(tid(page, 'rider-route-retry')).toHaveCount(0);
      await expect(page.locator('[aria-label="Pickup"]')).toBeVisible();
      await expect(page.locator('[aria-label="Destination"]')).toHaveCount(1);

      const reloadRoute = page.waitForResponse((response) =>
        response.url().includes('/api/v1/navigation/route')
        && response.request().method() === 'POST'
        && response.status() === 200,
      );
      await page.reload({ waitUntil: 'domcontentloaded' });
      await expect(tid(page, 'rider-trip')).toBeVisible({ timeout: 45_000 });
      await expect(tid(page, 'rider-home')).toHaveCount(0);
      const reloadRouteResponse = await reloadRoute;
      expectReadyRouteResponse(
        await reloadRouteResponse.json() as SnappedRouteResponse,
        reloadRouteResponse.request().postDataJSON() as WaypointRouteBody,
      );
      await expect(tid(page, 'rider-route-retry')).toHaveCount(0);
      expect(restoreRouteBodies.length).toBeGreaterThanOrEqual(3);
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

  test('driver cancellation shows a Home notice with the server reason, recovers on reload, and dismisses', async ({ browser, request }) => {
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

      const { token } = await apiLogin(request, driver);
      const cancelled = await request.post(`${API_BASE_URL}/api/v1/rides/${rideId}/cancel`, {
        headers: {
          Authorization: `Bearer ${token}`,
          'Idempotency-Key': `e2e-driver-cancel-${rideId}-${Date.now()}`,
        },
        data: { reason_code: 'driver_unavailable', note: 'Private driver note' },
      });
      if (!cancelled.ok()) {
        throw new Error(`driver cancel failed: ${cancelled.status()} ${await cancelled.text()}`);
      }

      await expect(tid(page, 'rider-home')).toBeVisible({ timeout: 30_000 });
      const notice = tid(page, 'rider-driver-cancelled-notice');
      await expect(notice).toBeVisible({ timeout: 30_000 });
      await expect(notice).toContainText('Cancelled by driver');
      await expect(tid(page, 'rider-driver-cancelled-reason')).toContainText('Driver unavailable');
      await expect(notice).not.toContainText('Private driver note');
      await expect(tid(page, 'rider-cancel-success')).toHaveCount(0);
      await expect(tid(page, 'rider-matching')).toHaveCount(0);

      // Reopen restores the notice from the authoritative cancelled ride.
      await page.reload({ waitUntil: 'domcontentloaded' });
      await expect(tid(page, 'rider-home')).toBeVisible({ timeout: 45_000 });
      await expect(tid(page, 'rider-driver-cancelled-notice')).toBeVisible({ timeout: 30_000 });
      await expect(tid(page, 'rider-driver-cancelled-reason')).toContainText('Driver unavailable');

      await tid(page, 'rider-driver-cancelled-continue').click();
      await expect(tid(page, 'rider-driver-cancelled-notice')).toHaveCount(0);
      await expect(tid(page, 'rider-request')).toBeVisible();

      // The per-account dismissal marker survives reload.
      await page.reload({ waitUntil: 'domcontentloaded' });
      await expect(tid(page, 'rider-home')).toBeVisible({ timeout: 45_000 });
      await page.waitForTimeout(1_000);
      await expect(tid(page, 'rider-driver-cancelled-notice')).toHaveCount(0);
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

      const estimateRouteResponsePromise = page.waitForResponse((response) =>
        response.url().includes('/api/v1/navigation/route')
        && response.request().method() === 'POST',
      );
      await selectPlace(page);
      const estimateRouteResponse = await estimateRouteResponsePromise;
      expect(estimateRouteResponse.status()).toBe(200);
      const estimateRoute = await estimateRouteResponse.json() as {
        polyline: RoutePoint[];
        snapped_waypoints?: Array<{
          raw_lat: number;
          raw_lng: number;
          snapped_lat?: unknown;
          snapped_lng?: unknown;
        }>;
        is_estimate?: boolean;
      };
      // Estimate honesty: raw-pin straight-line geometry through raw-only
      // waypoints (no snapped fields), raw markers, and the estimate banner.
      expect(estimateRoute.is_estimate).toBe(true);
      expect(estimateRoute.polyline).toHaveLength(2);
      const estimateWaypoints = estimateRoute.snapped_waypoints ?? [];
      expect(estimateWaypoints).toHaveLength(2);
      estimateWaypoints.forEach((waypoint, index) => {
        expect(Object.keys(waypoint).sort()).toEqual(['raw_lat', 'raw_lng']);
        expect('snapped_lat' in waypoint).toBe(false);
        expect('snapped_lng' in waypoint).toBe(false);
        expect(estimateRoute.polyline[index]).toEqual({
          lat: waypoint.raw_lat,
          lng: waypoint.raw_lng,
        });
      });
      await expectEstimateBanner(page, 'rider');
      // A banner is not an error: Retry must not appear on a successful estimate.
      await expect(tid(page, 'rider-route-retry')).toHaveCount(0);
      await expect(page.locator('[aria-label="Pickup"]')).toBeVisible();
      await expect(page.locator('[aria-label="Destination"]')).toHaveCount(1);
      await expect(page.locator('[aria-label="Destination"]')).toBeVisible();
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
      // Outage honesty: Retry + no polyline, while raw endpoint markers remain.
      await expectRouteError(page, 'rider');
      await expect(page.getByText('failed to calculate route')).toBeVisible({ timeout: 30_000 });
      await expect(page.locator('[aria-label="Pickup"]')).toBeVisible();
      await expect(page.locator('[aria-label="Destination"]')).toHaveCount(1);
      await expect(page.locator('[aria-label="Destination"]')).toBeVisible();
    } finally {
      await context.close();
    }
  });

  test('Payment methods menu sets the server-confirmed default, collapses the request picker, and persists explicit Cash', async ({ browser, request }) => {
    test.slow();
    const rider = await createAccount(request, uniqueCredentials('rider'));
    const context = await newRiderContext(browser);
    try {
      const methods = [
        {
          id: 'pm-1',
          method_type: 'card',
          brand: 'visa',
          last4: '4242',
          exp_month: 12,
          exp_year: 2030,
          created_at: '2026-12-28T00:00:00Z',
          is_default: false,
        },
        {
          id: 'pm-2',
          method_type: 'wallet',
          brand: 'wallet',
          last4: '',
          exp_month: null,
          exp_year: null,
          created_at: '2026-12-28T00:00:00Z',
          is_default: false,
        },
      ];
      const defaultPuts: Array<{
        path: string;
        idempotencyKey: string | undefined;
        body: string | null;
      }> = [];
      const page = await context.newPage();
      // Deterministic payment-method fixtures: this spec never depends on an
      // external card vault; only the generated rider payment endpoints are stubbed.
      await page.route('**/api/v1/rider/payment-methods**', async (route) => {
        const outgoing = route.request();
        const path = new URL(outgoing.url()).pathname;
        if (outgoing.method() === 'GET' && path.endsWith('/payment-methods')) {
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({ payment_methods: methods }),
          });
          return;
        }
        const defaultMatch = /\/payment-methods\/([^/]+)\/default$/.exec(path);
        if (outgoing.method() === 'PUT' && defaultMatch) {
          const id = decodeURIComponent(defaultMatch[1] ?? '');
          defaultPuts.push({
            path,
            idempotencyKey: outgoing.headers()['idempotency-key'],
            body: outgoing.postData(),
          });
          for (const method of methods) method.is_default = method.id === id;
          const method = methods.find((candidate) => candidate.id === id);
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              message: 'Default payment method updated',
              payment_method: method,
            }),
          });
          return;
        }
        await route.continue();
      });

      await openApp(page, RIDER_URL, PICKUP);
      await login(page, 'rider', rider);
      await expect(tid(page, 'rider-home')).toBeVisible();

      // Loaded saved methods without a server default: Auto resolves derived Cash Default.
      const selected = tid(page, 'rider-request-payment-selected');
      await expect(selected).toContainText('Cash');
      await expect(selected).toContainText('Default');
      await expect(selected).toHaveAttribute('aria-label', 'Cash, Default');
      await expect(tid(page, 'rider-request-payment-menu')).toHaveCount(0);
      await expect(tid(page, 'rider-request-payment-option-pm-1')).toHaveCount(0);
      await expect(tid(page, 'rider-request-payment-none')).toHaveCount(0);

      // Collapsed control opens the menu: Cash first, then server-ordered saved rows.
      await selected.click();
      await expect(tid(page, 'rider-request-payment-menu')).toBeVisible();
      const cashOption = tid(page, 'rider-request-payment-option-cash');
      await expect(cashOption).toContainText('Cash');
      await expect(cashOption).toContainText(
        'Pay the driver directly. The app only records that payment was received.',
      );
      await expect(cashOption).toContainText('Default');
      await expect(cashOption.locator('[aria-label="Selected"]')).toHaveCount(1);
      const savedCardOption = tid(page, 'rider-request-payment-option-pm-1');
      await expect(savedCardOption).toContainText('Visa ending in 4242');
      await expect(savedCardOption).not.toContainText('Default');
      await expect(savedCardOption.locator('[aria-label="Selected"]')).toHaveCount(0);
      const walletOption = tid(page, 'rider-request-payment-option-pm-2');
      await expect(walletOption).toContainText('Wallet');
      await expect(walletOption).not.toContainText('Default');
      const menuHtml = await tid(page, 'rider-request-payment-menu').evaluate(
        (element) => element.innerHTML,
      );
      expect(menuHtml.indexOf('rider-request-payment-option-cash'))
        .toBeLessThan(menuHtml.indexOf('rider-request-payment-option-pm-1'));
      expect(menuHtml.indexOf('rider-request-payment-option-pm-1'))
        .toBeLessThan(menuHtml.indexOf('rider-request-payment-option-pm-2'));

      // Escape closes the menu and returns focus to the collapsed control.
      await page.keyboard.press('Escape');
      await expect(tid(page, 'rider-request-payment-menu')).toHaveCount(0);
      await expect(selected).toBeFocused();

      await tid(page, 'rider-menu-open').click();
      await expect(tid(page, 'rider-menu')).toBeVisible();
      const paymentsItem = tid(page, 'rider-menu-item-payments');
      await expect(paymentsItem).toContainText('Payment methods');
      await expect(paymentsItem).toContainText('Saved methods and default');
      await paymentsItem.click();
      await expect(tid(page, 'rider-menu')).toHaveCount(0);
      await expect(tid(page, 'rider-payments')).toBeVisible();
      await expect(tid(page, 'rider-payment-methods')).toBeVisible();
      await expect(tid(page, 'rider-payment-method-pm-1')).toContainText('Visa ending in 4242');
      await expect(tid(page, 'rider-payment-method-default-badge-pm-1')).toHaveCount(0);

      await tid(page, 'rider-payment-method-default-pm-1').click();
      await expect(tid(page, 'rider-payment-method-default-badge-pm-1')).toBeVisible();
      await expect(tid(page, 'rider-payment-method-default-badge-pm-1')).toContainText('Default');
      await expect(tid(page, 'rider-payment-default-status')).toContainText(
        'Visa ending in 4242 is now your default payment method.',
      );
      await expect(tid(page, 'rider-payment-method-default-pm-1')).toBeDisabled();
      await expect(tid(page, 'rider-payment-method-default-badge-pm-2')).toHaveCount(0);
      expect(defaultPuts).toHaveLength(1);
      expect(defaultPuts[0]?.path).toContain('/payment-methods/pm-1/default');
      expect(defaultPuts[0]?.idempotencyKey).toBeTruthy();
      expect(defaultPuts[0]?.body ?? '').toBe('');

      await tid(page, 'rider-section-back').click();
      await expect(tid(page, 'rider-home')).toBeVisible();
      await expect(tid(page, 'rider-payments')).toHaveCount(0);
      // Server default saved card wins once methods settle again; collapsed only.
      await expect(selected).toContainText('Visa ending in 4242', { timeout: 30_000 });
      await expect(selected).toContainText('Default');
      await expect(selected).toHaveAttribute('aria-label', 'Visa ending in 4242, Default');
      await expect(tid(page, 'rider-request-payment-menu')).toHaveCount(0);

      // Explicit Cash override stays selected even while a saved default exists.
      await selected.click();
      await expect(tid(page, 'rider-request-payment-menu')).toBeVisible();
      await expect(tid(page, 'rider-request-payment-option-pm-1')).toContainText('Default');
      await expect(
        tid(page, 'rider-request-payment-option-pm-1').locator('[aria-label="Selected"]'),
      ).toHaveCount(1);
      await expect(cashOption).not.toContainText('Default');
      await cashOption.click();
      await expect(tid(page, 'rider-request-payment-menu')).toHaveCount(0);
      await expect(selected).toContainText('Cash');
      await expect(selected).not.toContainText('Default');
      await expect(selected).toHaveAttribute('aria-label', 'Cash');

      await tid(page, 'rider-menu-open').click();
      await expect(tid(page, 'rider-menu')).toBeVisible();
      await tid(page, 'rider-menu-item-payments').click();
      await expect(tid(page, 'rider-payments')).toBeVisible();
      await expect(tid(page, 'rider-payment-method-default-badge-pm-1')).toBeVisible();
      await tid(page, 'rider-section-back').click();
      await expect(tid(page, 'rider-home')).toBeVisible();
      await expect(selected).toContainText('Cash');
      await expect(selected).not.toContainText('Default');
      await expect(selected).toHaveAttribute('aria-label', 'Cash');
      await selected.click();
      await expect(tid(page, 'rider-request-payment-menu')).toBeVisible();
      await expect(tid(page, 'rider-request-payment-option-pm-1')).toContainText('Default');
      await expect(cashOption).not.toContainText('Default');
      await expect(cashOption.locator('[aria-label="Selected"]')).toHaveCount(1);
    } finally {
      await context.close();
    }
  });

  test('request payment picker resolves saved default vs explicit Cash/non-default and sends exact create bodies', async ({ browser, request }) => {
    test.slow();
    const rider = await createAccount(request, uniqueCredentials('rider'));
    const context = await newRiderContext(browser);
    try {
      const methods = [
        {
          id: 'pm-1',
          method_type: 'card',
          brand: 'visa',
          last4: '4242',
          exp_month: 12,
          exp_year: 2030,
          created_at: '2026-12-28T00:00:00Z',
          is_default: false,
        },
        {
          id: 'pm-2',
          method_type: 'card',
          brand: 'visa',
          last4: '1111',
          exp_month: 12,
          exp_year: 2031,
          created_at: '2026-12-28T00:00:00Z',
          is_default: true,
        },
      ];
      const page = await context.newPage();
      await page.route('**/api/v1/rider/payment-methods**', async (route) => {
        const outgoing = route.request();
        const path = new URL(outgoing.url()).pathname;
        if (outgoing.method() === 'GET' && path.endsWith('/payment-methods')) {
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({ payment_methods: methods }),
          });
          return;
        }
        await route.continue();
      });
      const createBodies: Array<Record<string, unknown>> = [];
      await page.route('**/api/v1/rides', async (route) => {
        const outgoing = route.request();
        if (outgoing.method() !== 'POST') {
          await route.continue();
          return;
        }
        createBodies.push(outgoing.postDataJSON() as Record<string, unknown>);
        await route.fulfill({
          status: 500,
          contentType: 'application/json',
          body: JSON.stringify({
            error: {
              code: 'INTERNAL',
              message: 'Create failed for payment selection fixture.',
            },
          }),
        });
      });

      await openApp(page, RIDER_URL, PICKUP);
      await login(page, 'rider', rider);
      await expect(tid(page, 'rider-home')).toBeVisible();

      const selected = tid(page, 'rider-request-payment-selected');
      await expect(selected).toContainText('Visa ending in 1111');
      await expect(selected).toContainText('Default');
      await expect(selected).toHaveAttribute('aria-label', 'Visa ending in 1111, Default');
      await expect(tid(page, 'rider-request-payment-menu')).toHaveCount(0);
      await expect(tid(page, 'rider-request-payment-option-pm-2')).toHaveCount(0);
      await expect(tid(page, 'rider-request-payment-none')).toHaveCount(0);

      await selectPlace(page, { query: 'E2E Museum' });
      await expect(tid(page, 'rider-tier-sedan')).toBeVisible({ timeout: 30_000 });
      await tid(page, 'rider-tier-sedan').click();
      const review = tid(page, 'rider-request');
      await expect(review).toBeEnabled();

      // Saved default card wins and creates with an explicit payment_method_id only.
      await review.click();
      await expect(tid(page, 'rider-request-confirm')).toBeVisible();
      const confirmPayment = tid(page, 'rider-request-confirm-payment');
      await expect(confirmPayment).toContainText('Visa ending in 1111');
      await expect(confirmPayment).toContainText('Card · Expires 12/2031');
      await expect(confirmPayment).not.toContainText('No payment method');
      await expect(confirmPayment).not.toContainText('Cash');
      await tid(page, 'rider-request-confirm-submit').click();
      await expect(tid(page, 'rider-request-confirm-error')).toContainText(
        'Create failed for payment selection fixture.',
      );
      expect(createBodies).toHaveLength(1);
      const savedDefaultBody = createBodies[0] ?? {};
      expect(savedDefaultBody.payment_method_id).toBe('pm-2');
      expect('payment_method_type' in savedDefaultBody).toBe(false);
      await tid(page, 'rider-request-confirm-dismiss').click();
      await expect(tid(page, 'rider-request-confirm')).toHaveCount(0);

      // Menu order: Cash first, then server-ordered saved methods.
      await selected.click();
      await expect(tid(page, 'rider-request-payment-menu')).toBeVisible();
      const cashOption = tid(page, 'rider-request-payment-option-cash');
      const nonDefaultOption = tid(page, 'rider-request-payment-option-pm-1');
      const defaultOption = tid(page, 'rider-request-payment-option-pm-2');
      await expect(cashOption).toContainText('Cash');
      await expect(cashOption).toContainText(
        'Pay the driver directly. The app only records that payment was received.',
      );
      await expect(cashOption).not.toContainText('Default');
      await expect(defaultOption).toContainText('Default');
      await expect(defaultOption.locator('[aria-label="Selected"]')).toHaveCount(1);
      const menuHtml = await tid(page, 'rider-request-payment-menu').evaluate(
        (element) => element.innerHTML,
      );
      expect(menuHtml.indexOf('rider-request-payment-option-cash'))
        .toBeLessThan(menuHtml.indexOf('rider-request-payment-option-pm-1'));
      expect(menuHtml.indexOf('rider-request-payment-option-pm-1'))
        .toBeLessThan(menuHtml.indexOf('rider-request-payment-option-pm-2'));

      // Explicit Cash override persists over the saved default and sends type only.
      await cashOption.click();
      await expect(tid(page, 'rider-request-payment-menu')).toHaveCount(0);
      await expect(selected).toContainText('Cash');
      await expect(selected).not.toContainText('Default');
      await expect(selected).toHaveAttribute('aria-label', 'Cash');
      await review.click();
      await expect(tid(page, 'rider-request-confirm')).toBeVisible();
      await expect(confirmPayment).toContainText('Cash');
      await expect(confirmPayment).toContainText(
        'Pay the driver directly. The app only records that payment was received.',
      );
      await expect(confirmPayment).not.toContainText('Visa ending in 1111');
      await expect(confirmPayment).not.toContainText('No payment method');
      await tid(page, 'rider-request-confirm-submit').click();
      await expect(tid(page, 'rider-request-confirm-error')).toContainText(
        'Create failed for payment selection fixture.',
      );
      expect(createBodies).toHaveLength(2);
      const explicitCashBody = createBodies[1] ?? {};
      expect(explicitCashBody.payment_method_type).toBe('cash');
      expect('payment_method_id' in explicitCashBody).toBe(false);
      await tid(page, 'rider-request-confirm-dismiss').click();
      await expect(tid(page, 'rider-request-confirm')).toHaveCount(0);

      // A saved non-default method sends its explicit id with no Cash type.
      await selected.click();
      await expect(tid(page, 'rider-request-payment-menu')).toBeVisible();
      await expect(nonDefaultOption).not.toContainText('Default');
      await nonDefaultOption.click();
      await expect(tid(page, 'rider-request-payment-menu')).toHaveCount(0);
      await expect(selected).toContainText('Visa ending in 4242');
      await expect(selected).not.toContainText('Default');
      await expect(selected).toHaveAttribute('aria-label', 'Visa ending in 4242');
      await review.click();
      await expect(tid(page, 'rider-request-confirm')).toBeVisible();
      await expect(confirmPayment).toContainText('Visa ending in 4242');
      await expect(confirmPayment).toContainText('Card · Expires 12/2030');
      await tid(page, 'rider-request-confirm-submit').click();
      await expect(tid(page, 'rider-request-confirm-error')).toContainText(
        'Create failed for payment selection fixture.',
      );
      expect(createBodies).toHaveLength(3);
      const savedNonDefaultBody = createBodies[2] ?? {};
      expect(savedNonDefaultBody.payment_method_id).toBe('pm-1');
      expect('payment_method_type' in savedNonDefaultBody).toBe(false);
    } finally {
      await context.close();
    }
  });

  test('request payment loading/error gates confirmation and submit until Retry settles', async ({ browser, request }) => {
    test.slow();
    const rider = await createAccount(request, uniqueCredentials('rider'));
    const context = await newRiderContext(browser);
    let gateOpen = false;
    let openGate: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      openGate = resolve;
    });
    try {
      let methodsMode: 'loading' | 'error' | 'loaded' = 'loading';
      const page = await context.newPage();
      await page.route('**/api/v1/rider/payment-methods**', async (route) => {
        const outgoing = route.request();
        const path = new URL(outgoing.url()).pathname;
        if (outgoing.method() !== 'GET' || !path.endsWith('/payment-methods')) {
          await route.continue();
          return;
        }
        if (methodsMode === 'loading' && !gateOpen) await gate;
        if (methodsMode === 'error') {
          await route.fulfill({
            status: 500,
            contentType: 'application/json',
            body: JSON.stringify({
              error: { code: 'INTERNAL', message: 'Payment methods unavailable.' },
            }),
          });
          return;
        }
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ payment_methods: [] }),
        });
      });

      await openApp(page, RIDER_URL, PICKUP);
      await login(page, 'rider', rider);
      await expect(tid(page, 'rider-home')).toBeVisible();

      const selected = tid(page, 'rider-request-payment-selected');
      await expect(selected).toContainText('Loading payment methods…');
      await expect(selected).toHaveAttribute('aria-label', 'Payment method, loading');
      await expect(selected).toHaveAttribute('aria-disabled', 'true');
      await expect(tid(page, 'rider-request-payment-menu')).toHaveCount(0);
      await expect(tid(page, 'rider-request-payment-option-cash')).toHaveCount(0);

      await selectPlace(page, { query: 'E2E Museum' });
      await expect(tid(page, 'rider-tier-sedan')).toBeVisible({ timeout: 30_000 });
      await tid(page, 'rider-tier-sedan').click();
      // Quote and tier are ready, but unsettled payment methods block confirmation.
      await expect(tid(page, 'rider-request')).toBeDisabled();

      methodsMode = 'loaded';
      gateOpen = true;
      openGate?.();
      await expect(selected).toContainText('Cash');
      await expect(selected).toContainText('Default');
      await expect(selected).toHaveAttribute('aria-label', 'Cash, Default');
      await expect(selected).toBeEnabled();
      await expect(tid(page, 'rider-request')).toBeEnabled();

      // Re-entering Home reloads methods; an error blocks confirmation and is retryable.
      await tid(page, 'rider-menu-open').click();
      await expect(tid(page, 'rider-menu')).toBeVisible();
      await tid(page, 'rider-menu-item-payments').click();
      await expect(tid(page, 'rider-payments')).toBeVisible();
      methodsMode = 'error';
      await tid(page, 'rider-section-back').click();
      await expect(tid(page, 'rider-home')).toBeVisible();
      await expect(tid(page, 'rider-request-payment-error')).toContainText(
        'Payment methods unavailable.',
      );
      await expect(selected).toContainText('Payment method unavailable');
      await expect(selected).toHaveAttribute('aria-label', 'Payment method unavailable');
      await expect(selected).toHaveAttribute('aria-disabled', 'true');
      await expect(tid(page, 'rider-request-payment-menu')).toHaveCount(0);
      await expect(tid(page, 'rider-request')).toBeDisabled();

      methodsMode = 'loaded';
      await tid(page, 'rider-request-payment-error')
        .getByRole('button', { name: 'Retry' })
        .click();
      await expect(tid(page, 'rider-request-payment-error')).toHaveCount(0);
      await expect(selected).toContainText('Cash');
      await expect(selected).toContainText('Default');
      await expect(selected).toBeEnabled();
      await expect(tid(page, 'rider-request')).toBeEnabled({ timeout: 30_000 });
    } finally {
      gateOpen = true;
      openGate?.();
      await context.close();
    }
  });

  test('Cash active/receipt pending, driver confirmation → explicit Refresh → Payment received, with no change/retry on completed', async ({ browser, request }) => {
    test.slow();
    const rider = await createAccount(request, uniqueCredentials('rider'));
    const driver = await createAccount(request, uniqueCredentials('driver'));
    const context = await newRiderContext(browser);
    let companion: SocketCompanion | undefined;
    try {
      companion = await prepareDriverCompanion(request, driver);
      // Start on a saved card ride, then switch to Cash in the active ride picker.
      const rideId = await requestRideViaApi(request, rider, { paymentMethod: 'card' });
      await acceptRideAsDriver(request, driver, rideId);
      await waitForRideStatus(request, driver, ['accepted', 'driver_arrived'], 30_000, rideId);

      const page = await context.newPage();
      await openApp(page, RIDER_URL, PICKUP);
      await login(page, 'rider', rider, 'rider-trip');
      await expect(tid(page, 'rider-trip')).toBeVisible({ timeout: 45_000 });
      await expect(tid(page, 'rider-ride-payment-method')).toContainText('Visa ending in 4242');
      await expect(tid(page, 'rider-ride-payment-status')).toContainText('Payment pending');

      await tid(page, 'rider-ride-payment-change').click();
      const cashOption = tid(page, 'rider-ride-payment-option-cash');
      await expect(cashOption).toBeVisible();
      await expect(cashOption).toContainText('Cash');
      await expect(cashOption).toContainText(
        'Pay the driver directly. The app only records that payment was received.',
      );
      await expect(tid(page, 'rider-ride-payment-option-none')).toHaveCount(0);

      const changeResponsePromise = page.waitForResponse((response) =>
        response.request().method() === 'PUT'
        && new URL(response.url()).pathname === `/api/v1/rides/${rideId}/payment`,
      );
      await cashOption.click();
      const changeResponse = await changeResponsePromise;
      expect(changeResponse.status()).toBe(200);
      const changeRequest = changeResponse.request();
      expect(changeRequest.headers()['idempotency-key']).toBeTruthy();
      const changeBody = changeRequest.postDataJSON() as Record<string, unknown>;
      expect(changeBody.payment_method_type).toBe('cash');
      expect('payment_method_id' in changeBody).toBe(false);
      if ('expected_version' in changeBody) {
        expect(typeof changeBody.expected_version).toBe('number');
      }
      await expect(tid(page, 'rider-ride-payment-method')).toContainText('Cash');
      await expect(tid(page, 'rider-ride-payment-status')).toContainText('Payment pending');
      await expect(tid(page, 'rider-ride-payment-summary')).toBeVisible();
      await expect(tid(page, 'rider-ride-payment-method'))
        .toHaveAttribute('aria-label', 'Payment method: Cash');
      await expect(tid(page, 'rider-ride-payment-status'))
        .toHaveAttribute('aria-label', 'Payment status: Payment pending');
      await expect(tid(page, 'rider-trip')).not.toContainText(
        'Pay the driver directly. The app only records that payment was received.',
      );

      await completeRideAsDriver(request, driver, PICKUP, async () => {
        await expect(tid(page, 'rider-trip-status')).toContainText(/on the way/i, {
          timeout: 15_000,
        });
      });

      await expect(tid(page, 'rider-receipt')).toBeVisible({ timeout: 45_000 });
      await expect(tid(page, 'rider-receipt-payment-method')).toContainText('Cash');
      await expect(tid(page, 'rider-receipt-payment-status')).toContainText('Payment pending');
      await expect(tid(page, 'rider-receipt-payment-status')).not.toContainText(
        'Payment received',
      );
      await expect(tid(page, 'rider-ride-payment-method')).toContainText('Cash');
      await expect(tid(page, 'rider-ride-payment-status')).toContainText('Payment pending');
      await expect(tid(page, 'rider-receipt')).toContainText(
        'Pay the driver directly. The driver confirms receipt in their app.',
      );
      await expect(tid(page, 'rider-receipt-payment-refresh')).toBeVisible();
      await expect(tid(page, 'rider-ride-payment-refresh')).toBeVisible();
      // Completed rides cannot switch at all, and Cash never offers card retry.
      await expect(tid(page, 'rider-ride-payment-change')).toHaveCount(0);
      await expect(tid(page, 'rider-ride-payment-retry')).toHaveCount(0);
      await expect(tid(page, 'rider-receipt')).not.toContainText('Attempt payment');
      await expect(tid(page, 'rider-receipt')).not.toContainText('No payment method');

      // The rider Cash confirmation window auto-prompts once with the receipt total.
      await expect(tid(page, 'rider-cash-payment-window')).toBeVisible({ timeout: 15_000 });
      await expect(tid(page, 'rider-cash-payment-window')).toContainText('Did you already pay?');
      await expect(tid(page, 'rider-cash-payment-window')).toContainText(
        'Cash · Pay the driver directly.',
      );
      await expect(tid(page, 'rider-cash-payment-window-total')).toContainText('$');
      await expect(tid(page, 'rider-cash-payment-window-confirm')).toContainText('Yes, I paid');
      await tid(page, 'rider-cash-payment-window-not-now').click();
      await expect(tid(page, 'rider-cash-payment-window')).toHaveCount(0);
      await expect(tid(page, 'rider-receipt-payment-status')).toContainText('Payment pending');
      await expect(tid(page, 'rider-cash-payment-confirm')).toBeVisible();

      // Manual reopen stays available while completed Cash pending.
      await tid(page, 'rider-cash-payment-confirm').click();
      await expect(tid(page, 'rider-cash-payment-window')).toBeVisible();
      const reportResponsePromise = page.waitForResponse((response) =>
        response.request().method() === 'POST'
        && new URL(response.url()).pathname === `/api/v1/rides/${rideId}/payment/cash-report`,
      );
      await tid(page, 'rider-cash-payment-window-confirm').click();
      const reportResponse = await reportResponsePromise;
      expect(reportResponse.status()).toBe(200);
      expect(reportResponse.request().headers()['idempotency-key']).toBeTruthy();
      await expect(tid(page, 'rider-cash-payment-window')).toHaveCount(0);
      // Advisory report never settles the ride: still pending until driver confirmation.
      await expect(tid(page, 'rider-receipt-payment-status')).toContainText('Payment pending');
      await expect(tid(page, 'rider-ride-payment-status')).toContainText('Payment pending');
      await expect(tid(page, 'rider-ride-payment-reported')).toContainText(
        'You reported paying the driver — waiting for driver confirmation.',
      );
      await expect(tid(page, 'rider-cash-payment-confirm')).toHaveCount(0);
      await expect(tid(page, 'rider-receipt')).not.toContainText('Payment received');

      // Companion driver confirms receipt through the real API; the rider screen
      // stays honestly pending until the explicit Refresh.
      const { token: driverToken } = await apiLogin(request, driver);
      const confirmResponse = await request.post(
        `${API_BASE_URL}/api/v1/driver/rides/${rideId}/payment/received`,
        {
          headers: {
            Authorization: `Bearer ${driverToken}`,
            'Idempotency-Key': `e2e-rider-confirm-${rideId}-${Date.now()}`,
          },
        },
      );
      expect(confirmResponse.status()).toBe(200);
      const confirmBody = await confirmResponse.json() as {
        ride?: { payment_status?: string; payment_method_type?: string };
      };
      expect(confirmBody.ride?.payment_status).toBe('paid');
      expect(confirmBody.ride?.payment_method_type).toBe('cash');
      await expect(tid(page, 'rider-receipt-payment-status')).toContainText('Payment pending');
      await expect(tid(page, 'rider-ride-payment-status')).toContainText('Payment pending');

      const rideRefreshPromise = page.waitForResponse((response) =>
        response.request().method() === 'GET'
        && new URL(response.url()).pathname === `/api/v1/rides/${rideId}`,
      );
      const receiptRefreshPromise = page.waitForResponse((response) =>
        response.request().method() === 'GET'
        && new URL(response.url()).pathname === `/api/v1/rides/${rideId}/receipt`,
      );
      await tid(page, 'rider-receipt-payment-refresh').click();
      const [rideRefresh, receiptRefresh] = await Promise.all([
        rideRefreshPromise,
        receiptRefreshPromise,
      ]);
      expect(rideRefresh.status()).toBe(200);
      expect(receiptRefresh.status()).toBe(200);
      const receiptRefreshBody = await receiptRefresh.json() as {
        receipt?: { payment?: { payment_method_type?: string; status?: string } };
      };
      expect(receiptRefreshBody.receipt?.payment?.payment_method_type).toBe('cash');
      expect(receiptRefreshBody.receipt?.payment?.status).toBe('paid');

      await expect(tid(page, 'rider-receipt-payment-status')).toContainText('Payment received');
      await expect(tid(page, 'rider-ride-payment-status')).toContainText('Payment received');
      await expect(tid(page, 'rider-receipt-payment-status')).not.toContainText(
        'Payment pending',
      );
      await expect(tid(page, 'rider-ride-payment-status')).not.toContainText('Payment pending');
      await expect(tid(page, 'rider-receipt')).not.toContainText(
        'Pay the driver directly. The driver confirms receipt in their app.',
      );
      await expect(tid(page, 'rider-receipt-payment-method')).toContainText('Cash');
      await expect(tid(page, 'rider-ride-payment-method')).toContainText('Cash');
      await expect(tid(page, 'rider-ride-payment-change')).toHaveCount(0);
      await expect(tid(page, 'rider-ride-payment-retry')).toHaveCount(0);
      await expect(tid(page, 'rider-receipt')).not.toContainText('Attempt payment');
      await expect(tid(page, 'rider-receipt-payment-refresh')).toBeEnabled();
      await expect(tid(page, 'rider-cash-payment-confirm')).toHaveCount(0);
      await expect(tid(page, 'rider-ride-payment-reported')).toHaveCount(0);
    } finally {
      companion?.close();
      await context.close();
    }
  });

  test('Home quote with ordered stops uses one waypoint route through every stop marker', async ({ browser, request }) => {
    const rider = await createAccount(request, uniqueCredentials('rider'));
    const context = await newRiderContext(browser);
    try {
      const page = await context.newPage();
      await installRiderSnappedRouteFixture(page);
      await openApp(page, RIDER_URL, PICKUP);
      await login(page, 'rider', rider);
      await expect(tid(page, 'rider-home')).toBeVisible();

      // Destination first gates Add stop; every editor edit re-quotes live.
      await expect(tid(page, 'rider-stop-add')).toHaveCount(0);
      await selectPlace(page, { query: 'E2E Destination' });
      await expect(tid(page, 'rider-dropoff')).toContainText('Destination');
      await expect(tid(page, 'rider-dropoff')).toContainText('1 E2E Way');
      await expect(tid(page, 'rider-route-summary')).toBeVisible({ timeout: 30_000 });

      const routeRequests: Array<{
        method: string;
        body?: Record<string, unknown>;
      }> = [];
      const priceRequests: Array<{
        method: string;
        body?: Record<string, unknown>;
      }> = [];
      const onRequest = (outgoing: Request): void => {
        const { pathname } = new URL(outgoing.url());
        if (pathname.endsWith('/api/v1/navigation/route')) {
          routeRequests.push({
            method: outgoing.method(),
            ...(outgoing.postData() ? { body: outgoing.postDataJSON() as Record<string, unknown> } : {}),
          });
        } else if (pathname.endsWith('/api/v1/estimates/price')) {
          priceRequests.push({
            method: outgoing.method(),
            ...(outgoing.postData() ? { body: outgoing.postDataJSON() as Record<string, unknown> } : {}),
          });
        }
      };
      page.on('request', onRequest);
      try {
        await openItineraryEditor(page);
        await expect(tid(page, 'rider-itinerary-editor-destination')).toContainText('Destination');
        await expect(tid(page, 'rider-itinerary-editor-destination')).toContainText('1 E2E Way');
        await tid(page, 'rider-itinerary-editor-add-stop').click();
        await selectPlace(page, { alreadyOpen: true, query: 'E2E Transit' });
        await expect(tid(page, 'rider-itinerary-editor-stop-0')).toContainText('2 E2E Way');

        const finalRouteResponsePromise = page.waitForResponse((response) => {
          if (
            !response.url().includes('/api/v1/navigation/route')
            || response.request().method() !== 'POST'
          ) {
            return false;
          }
          const body = response.request().postDataJSON() as { stops?: unknown[] };
          return Array.isArray(body.stops) && body.stops.length === 2;
        });
        await tid(page, 'rider-itinerary-editor-add-stop').click();
        await selectPlace(page, { alreadyOpen: true, query: 'E2E Museum' });
        await expect(tid(page, 'rider-itinerary-editor-stop-1')).toContainText('3 E2E Way');
        const routeResponse = await finalRouteResponsePromise;
        expect(routeResponse.status()).toBe(200);
        await expect.poll(() => {
          const body = priceRequests.at(-1)?.body;
          const stops = body?.stops as unknown[] | undefined;
          return Array.isArray(stops) ? stops.length : 0;
        }).toBe(2);

        // Close preserves the applied draft edits.
        await tid(page, 'rider-itinerary-editor-close').click();
        await expect(tid(page, 'rider-itinerary-editor')).toHaveCount(0);
        await expect(tid(page, 'rider-stops')).toContainText('2 E2E Way');
        await expect(tid(page, 'rider-stops')).toContainText('3 E2E Way');

        const expectedStops = [
          { lat: 40.76, lng: -73.98, address: '2 E2E Way' },
          { lat: 40.755, lng: -73.99, address: '3 E2E Way' },
        ];
        expect(routeRequests.every((entry) => entry.method === 'POST')).toBe(true);
        expect(routeRequests.length).toBeGreaterThanOrEqual(2);
        const lastRoute = routeRequests.at(-1);
        expect(lastRoute?.method).toBe('POST');
        expect(lastRoute?.body).toMatchObject({
          pickup_lat: PICKUP.latitude,
          pickup_lng: PICKUP.longitude,
          dropoff_lat: 40.758,
          dropoff_lng: -73.9855,
          stops: expectedStops,
        });
        const lastPrice = priceRequests.at(-1);
        expect(lastPrice?.method).toBe('POST');
        expect(lastPrice?.body).toMatchObject({ stops: expectedStops });

        const routeBody = await routeResponse.json() as SnappedRouteResponse;
        expectReadyRouteResponse(
          routeBody,
          routeResponse.request().postDataJSON() as WaypointRouteBody,
        );

        // Home renders one map marker per ordered stop and a single destination.
        // Web markers expose labels only (no coordinates; never in aria-label);
        // the request/response assertions above prove the snapped display seam.
        await expect(page.locator('[aria-label="Stop 1"]')).toBeVisible();
        await expect(page.locator('[aria-label="Stop 2"]')).toBeVisible();
        await expect(page.locator('[aria-label="Pickup"]')).toBeVisible();
        await expect(page.locator('[aria-label="Destination"]')).toHaveCount(1);
        await expect(tid(page, 'rider-route-summary')).toBeVisible();
      } finally {
        page.off('request', onRequest);
      }
    } finally {
      await context.close();
    }
  });

  test('Home quote with 8 stops uses one waypoint route request and no per-leg GET storm', async ({ browser, request }) => {
    test.slow();
    const rider = await createAccount(request, uniqueCredentials('rider'));
    const context = await newRiderContext(browser);
    try {
      const page = await context.newPage();
      await installRiderSnappedRouteFixture(page);
      const syntheticStops = Array.from({ length: 8 }, (_, index) => ({
        id: `eight-stop-${index + 1}`,
        name: `E2E Eight Stop ${index + 1}`,
        address: `${index + 1} Eight Stop Way`,
        lat: 40.72 + index * 0.004,
        lng: -74 + index * 0.001,
      }));
      await page.route('**/api/v1/places/autocomplete*', async (route) => {
        const url = new URL(route.request().url());
        const query = (url.searchParams.get('q') ?? '').toLowerCase();
        const match = /eight stop (\d+)/.exec(query);
        if (!match) {
          await route.continue();
          return;
        }
        const place = syntheticStops[Number(match[1]) - 1] ?? syntheticStops[0];
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ places: place ? [place] : [] }),
        });
      });
      await openApp(page, RIDER_URL, PICKUP);
      await login(page, 'rider', rider);
      await expect(tid(page, 'rider-home')).toBeVisible();

      await expect(tid(page, 'rider-stop-add')).toHaveCount(0);
      await selectPlace(page, { query: 'E2E Destination' });
      await expect(tid(page, 'rider-dropoff')).toContainText('1 E2E Way');
      await expect(tid(page, 'rider-route-summary')).toBeVisible({ timeout: 30_000 });

      const routeRequests: Array<{
        method: string;
        body?: Record<string, unknown>;
      }> = [];
      const priceRequests: Array<{ method: string; body?: Record<string, unknown> }> = [];
      const onRequest = (outgoing: Request): void => {
        const { pathname } = new URL(outgoing.url());
        if (pathname.endsWith('/api/v1/navigation/route')) {
          routeRequests.push({
            method: outgoing.method(),
            ...(outgoing.postData() ? { body: outgoing.postDataJSON() as Record<string, unknown> } : {}),
          });
        } else if (pathname.endsWith('/api/v1/estimates/price')) {
          priceRequests.push({
            method: outgoing.method(),
            ...(outgoing.postData() ? { body: outgoing.postDataJSON() as Record<string, unknown> } : {}),
          });
        }
      };
      page.on('request', onRequest);
      try {
        await openItineraryEditor(page);
        let finalRouteResponsePromise: ReturnType<Page['waitForResponse']> | undefined;
        for (const [index, place] of syntheticStops.entries()) {
          if (index === syntheticStops.length - 1) {
            finalRouteResponsePromise = page.waitForResponse((response) => {
              if (
                !response.url().includes('/api/v1/navigation/route')
                || response.request().method() !== 'POST'
              ) {
                return false;
              }
              const body = response.request().postDataJSON() as { stops?: unknown[] };
              return Array.isArray(body.stops) && body.stops.length === 8;
            });
          }
          await tid(page, 'rider-itinerary-editor-add-stop').click();
          await selectPlace(page, { alreadyOpen: true, query: place.name });
          await expect(tid(page, `rider-itinerary-editor-stop-${index}`))
            .toContainText(place.address);
        }
        await expect(tid(page, 'rider-itinerary-editor-add-stop')).toBeDisabled();
        if (!finalRouteResponsePromise) throw new Error('missing final route wait');
        const routeResponse = await finalRouteResponsePromise;
        expect(routeResponse.status()).toBe(200);
        await tid(page, 'rider-itinerary-editor-close').click();
        await expect(tid(page, 'rider-itinerary-editor')).toHaveCount(0);
        await expect(tid(page, 'rider-stop-add')).toBeDisabled();
        await expect(tid(page, 'rider-stops')).toContainText('1 Eight Stop Way');
        await expect.poll(() => {
          const body = priceRequests.at(-1)?.body;
          const stops = body?.stops as unknown[] | undefined;
          return Array.isArray(stops) ? stops.length : 0;
        }).toBe(8);

        const expectedStops = syntheticStops.map((place) => ({
          lat: place.lat,
          lng: place.lng,
          address: place.address,
        }));
        expect(routeRequests.every((entry) => entry.method === 'POST')).toBe(true);
        expect(routeRequests.length).toBeGreaterThanOrEqual(8);
        const lastRoute = routeRequests.at(-1);
        expect(lastRoute?.method).toBe('POST');
        expect(lastRoute?.body).toMatchObject({
          pickup_lat: PICKUP.latitude,
          pickup_lng: PICKUP.longitude,
          dropoff_lat: 40.758,
          dropoff_lng: -73.9855,
          stops: expectedStops,
        });
        const lastPrice = priceRequests.at(-1);
        expect(lastPrice?.method).toBe('POST');
        expect(lastPrice?.body).toMatchObject({ stops: expectedStops });

        const routeBody = await routeResponse.json() as SnappedRouteResponse;
        expectReadyRouteResponse(
          routeBody,
          routeResponse.request().postDataJSON() as WaypointRouteBody,
        );
        await expect(page.locator('[aria-label="Stop 1"]')).toBeVisible();
        await expect(page.locator('[aria-label="Stop 8"]')).toBeVisible();
      } finally {
        page.off('request', onRequest);
      }
    } finally {
      await context.close();
    }
  });

  test('destination change while in progress sends only pending stops in one waypoint route', async ({ browser, request }) => {
    test.slow();
    const rider = await createAccount(request, uniqueCredentials('rider'));
    const driver = await createAccount(request, uniqueCredentials('driver'));
    const context = await newRiderContext(browser);
    let companion: SocketCompanion | undefined;
    try {
      companion = await prepareDriverCompanion(request, driver);
      const page = await context.newPage();
      await installRiderSnappedRouteFixture(page);
      await page.route('**/api/v1/places/autocomplete*', async (route) => {
        const url = new URL(route.request().url());
        const query = url.searchParams.get('q') ?? '';
        if (!/new destination/i.test(query)) {
          await route.continue();
          return;
        }
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            places: [{
              id: 'new-destination',
              name: 'E2E New Destination',
              address: '9 New Destination Way',
              lat: 40.745,
              lng: -74.01,
            }],
          }),
        });
      });
      await openApp(page, RIDER_URL, PICKUP);
      await login(page, 'rider', rider);
      await expect(tid(page, 'rider-home')).toBeVisible();

      await expect(tid(page, 'rider-stop-add')).toHaveCount(0);
      await selectPlace(page, { query: 'E2E Destination' });
      await expect(tid(page, 'rider-dropoff')).toContainText('1 E2E Way');
      await expect(tid(page, 'rider-route-summary')).toBeVisible({ timeout: 30_000 });
      await openItineraryEditor(page);
      await addStopFromEditor(page, 'E2E Transit');
      await expect(tid(page, 'rider-itinerary-editor-stop-0')).toContainText('2 E2E Way');
      await addStopFromEditor(page, 'E2E Museum');
      await expect(tid(page, 'rider-itinerary-editor-stop-1')).toContainText('3 E2E Way');
      await tid(page, 'rider-itinerary-editor-close').click();
      await expect(tid(page, 'rider-itinerary-editor')).toHaveCount(0);
      await expect(tid(page, 'rider-stops')).toContainText('2 E2E Way');
      await expect(tid(page, 'rider-stops')).toContainText('3 E2E Way');
      const tier = tid(page, 'rider-tier-sedan');
      await expect(tier).toBeVisible({ timeout: 30_000 });
      await tier.click();
      await tid(page, 'rider-request').click();
      await expect(tid(page, 'rider-request-confirm')).toBeVisible();
      await tid(page, 'rider-request-confirm-submit').click();
      await expect(tid(page, 'rider-matching')).toBeVisible({ timeout: 45_000 });
      const { id: rideId } = await waitForRideStatus(request, rider, ['pending']);
      await acceptRideAsDriver(request, driver, rideId);
      await expect(tid(page, 'rider-trip')).toBeVisible({ timeout: 45_000 });

      const routeBodies: Array<Record<string, unknown>> = [];
      const onRequest = (outgoing: Request): void => {
        if (
          outgoing.method() === 'POST'
          && new URL(outgoing.url()).pathname.endsWith('/api/v1/navigation/route')
        ) {
          routeBodies.push(outgoing.postDataJSON() as Record<string, unknown>);
        }
      };
      page.on('request', onRequest);
      try {
        await completeRideAsDriver(request, driver, PICKUP, async () => {
          const { token } = await apiLogin(request, driver);
          const pendingStopRoutePromise = page.waitForResponse((response) => {
            if (
              !response.url().includes('/api/v1/navigation/route')
              || response.request().method() !== 'POST'
            ) {
              return false;
            }
            const stops = ((response.request().postDataJSON() as WaypointRouteBody).stops ?? []);
            return stops.length === 1
              && stops[0]?.lat === 40.755
              && stops[0]?.lng === -73.99;
          });
          const passed = await request.post(
            `${API_BASE_URL}/api/v1/driver/rides/${rideId}/stops/1/pass`,
            {
              headers: {
                Authorization: `Bearer ${token}`,
                'Idempotency-Key': `e2e-pass-${rideId}-${Date.now()}`,
              },
            },
          );
          if (!passed.ok()) {
            throw new Error(`pass stop failed: ${passed.status()} ${await passed.text()}`);
          }
          // Stop progress refreshes the rider route with only the remaining pending stop.
          await expect.poll(() => routeBodies.some((body) => {
            const stops = body.stops as Array<{ lat?: number; lng?: number }> | undefined;
            return Array.isArray(stops)
              && stops.length === 1
              && stops[0]?.lat === 40.755
              && stops[0]?.lng === -73.99;
          })).toBe(true);
          const pendingStopRoute = await pendingStopRoutePromise;
          expect(pendingStopRoute.status()).toBe(200);
          expectReadyRouteResponse(
            await pendingStopRoute.json() as SnappedRouteResponse,
            pendingStopRoute.request().postDataJSON() as WaypointRouteBody,
          );

          await tid(page, 'rider-change-destination').click();
          await selectPlace(page, { alreadyOpen: true, query: 'New Destination' });
          await expect(tid(page, 'rider-confirm-destination')).toBeVisible();
          routeBodies.length = 0;
          const destinationPutPromise = page.waitForResponse((response) =>
            response.request().method() === 'PUT'
            && response.url().includes('/api/v1/rides/')
            && response.url().endsWith('/destination'),
          );
          const destinationRoutePromise = page.waitForResponse((response) =>
            response.url().includes('/api/v1/navigation/route')
            && response.request().method() === 'POST',
          );
          await tid(page, 'rider-confirm-destination').click();
          const destinationPut = await destinationPutPromise;
          expect(destinationPut.status()).toBe(200);
          const destinationPutBody = await destinationPut.json() as {
            ride?: Record<string, unknown>;
          };
          const newDestinationRaw = { lat: 40.745, lng: -74.01 };
          const newDestinationSnap = riderSnappedPoint(newDestinationRaw);
          expect(destinationPutBody.ride?.dropoff_lat).toBe(newDestinationRaw.lat);
          expect(destinationPutBody.ride?.dropoff_lng).toBe(newDestinationRaw.lng);
          expect(destinationPutBody.ride?.dropoff_snapped_lat).toBeCloseTo(newDestinationSnap.lat, 9);
          expect(destinationPutBody.ride?.dropoff_snapped_lng).toBeCloseTo(newDestinationSnap.lng, 9);
          const destinationRoute = await destinationRoutePromise;
          expect(destinationRoute.status()).toBe(200);
          expect(routeBodies).toHaveLength(1);
          const body = routeBodies[0];
          expect(body).toMatchObject({
            pickup_lat: PICKUP.latitude,
            pickup_lng: PICKUP.longitude,
            dropoff_lat: 40.745,
            dropoff_lng: -74.01,
            stops: [{ lat: 40.755, lng: -73.99, address: '3 E2E Way' }],
          });
          // The passed stop and the destination sentinel are not sent as stops.
          const sentStops = body?.stops as Array<{ lat: number; lng: number }>;
          expect(sentStops).toHaveLength(1);
          expect(sentStops.some((stop) => stop.lat === 40.745 && stop.lng === -74.01)).toBe(false);
          expect(sentStops.some((stop) => stop.lat === 40.76 && stop.lng === -73.98)).toBe(false);

          const route = await destinationRoute.json() as SnappedRouteResponse;
          expectReadyRouteResponse(
            route,
            destinationRoute.request().postDataJSON() as WaypointRouteBody,
          );
          const rawPassedStop = { lat: 40.76, lng: -73.98 };
          const snappedPassedStop = riderSnappedPoint(rawPassedStop);
          expect(routePointIndex(route.polyline, rawPassedStop)).toBe(-1);
          expect(routePointIndex(route.polyline, snappedPassedStop)).toBe(-1);
          expect(route.snapped_waypoints.some((waypoint) =>
            waypoint.raw_lat === rawPassedStop.lat && waypoint.raw_lng === rawPassedStop.lng))
            .toBe(false);
          await expect(page.locator('[aria-label="Pickup"]')).toBeVisible();
          await expect(page.locator('[aria-label="Destination"]')).toHaveCount(1);
          await expect(page.locator('[aria-label="Stop 1"]')).toBeVisible();
          await expect(page.locator('[aria-label="Stop 2"]')).toHaveCount(0);
        });
      } finally {
        page.off('request', onRequest);
      }
    } finally {
      companion?.close();
      await context.close();
    }
  });

  test('itinerary editor reorders, removes, changes destination and keeps hidden stops across clear', async ({ browser, request }) => {
    test.slow();
    const rider = await createAccount(request, uniqueCredentials('rider'));
    const context = await newRiderContext(browser);
    try {
      const page = await context.newPage();
      await installRiderSnappedRouteFixture(page);
      await openApp(page, RIDER_URL, PICKUP);
      await login(page, 'rider', rider);
      await expect(tid(page, 'rider-home')).toBeVisible();
      await expect(tid(page, 'rider-stop-add')).toHaveCount(0);
      await selectPlace(page, { query: 'E2E Destination' });
      await expect(tid(page, 'rider-dropoff')).toContainText('1 E2E Way');
      await expect(tid(page, 'rider-route-summary')).toBeVisible({ timeout: 30_000 });

      await openItineraryEditor(page);
      await addStopFromEditor(page, 'E2E Transit');
      await expect(tid(page, 'rider-itinerary-editor-stop-0')).toContainText('2 E2E Way');
      await addStopFromEditor(page, 'E2E Museum');
      await expect(tid(page, 'rider-itinerary-editor-stop-1')).toContainText('3 E2E Way');
      await tid(page, 'rider-itinerary-editor-close').click();
      await expect(tid(page, 'rider-itinerary-editor')).toHaveCount(0);

      const waitForRouteStops = (
        addresses: readonly string[],
        dropoff?: { readonly lat: number; readonly lng: number },
      ) => page.waitForResponse((response) => {
        if (
          !response.url().includes('/api/v1/navigation/route')
          || response.request().method() !== 'POST'
        ) {
          return false;
        }
        const body = response.request().postDataJSON() as {
          stops?: Array<{ address?: string }>;
          dropoff_lat?: number;
          dropoff_lng?: number;
        };
        const stops = body.stops ?? [];
        const matchesStops = stops.length === addresses.length
          && stops.every((stop, index) => stop.address === addresses[index]);
        const matchesDropoff = dropoff === undefined
          || (body.dropoff_lat === dropoff.lat && body.dropoff_lng === dropoff.lng);
        return matchesStops && matchesDropoff;
      });

      await openItineraryEditor(page);
      const movedRoutePromise = waitForRouteStops(['3 E2E Way', '2 E2E Way']);
      await tid(page, 'rider-itinerary-editor-move-up-1').click();
      const movedRoute = await movedRoutePromise;
      expect(movedRoute.status()).toBe(200);
      expectReadyRouteResponse(
        await movedRoute.json() as SnappedRouteResponse,
        movedRoute.request().postDataJSON() as WaypointRouteBody,
      );
      await expect(tid(page, 'rider-itinerary-editor-stop-0')).toContainText('3 E2E Way');
      await expect(tid(page, 'rider-itinerary-editor-stop-1')).toContainText('2 E2E Way');
      await expect(page.getByText('Stop moved to position 1')).toBeVisible();

      const removedRoutePromise = waitForRouteStops(['3 E2E Way']);
      await tid(page, 'rider-itinerary-editor-remove-1').click();
      const removedRoute = await removedRoutePromise;
      expect(removedRoute.status()).toBe(200);
      expectReadyRouteResponse(
        await removedRoute.json() as SnappedRouteResponse,
        removedRoute.request().postDataJSON() as WaypointRouteBody,
      );
      await expect(tid(page, 'rider-itinerary-editor-stop-0')).toContainText('3 E2E Way');
      await expect(tid(page, 'rider-itinerary-editor-stop-1')).toHaveCount(0);

      await tid(page, 'rider-itinerary-editor-change-destination').click();
      await expect(tid(page, 'rider-place-search')).toBeVisible();
      const changedDestinationRoutePromise = waitForRouteStops(
        ['3 E2E Way'],
        { lat: 40.76, lng: -73.98 },
      );
      await selectPlace(page, { alreadyOpen: true, query: 'E2E Transit' });
      await expect(tid(page, 'rider-itinerary-editor')).toBeVisible();
      const changedDestinationRoute = await changedDestinationRoutePromise;
      expect(changedDestinationRoute.status()).toBe(200);
      expectReadyRouteResponse(
        await changedDestinationRoute.json() as SnappedRouteResponse,
        changedDestinationRoute.request().postDataJSON() as WaypointRouteBody,
      );
      await expect(tid(page, 'rider-itinerary-editor-destination')).toContainText('Destination');
      await expect(tid(page, 'rider-itinerary-editor-destination')).toContainText('2 E2E Way');
      await expect(tid(page, 'rider-itinerary-editor-stop-0')).toContainText('3 E2E Way');

      await tid(page, 'rider-itinerary-editor-close').click();
      await expect(tid(page, 'rider-itinerary-editor')).toHaveCount(0);
      await expect(tid(page, 'rider-dropoff')).toContainText('2 E2E Way');
      await expect(tid(page, 'rider-stops')).toContainText('3 E2E Way');

      // Clearing Destination hides stops/Add stop but keeps hidden draft stops.
      await tid(page, 'rider-dropoff-clear').click();
      await expect(tid(page, 'rider-dropoff')).toContainText('Where to?');
      await expect(tid(page, 'rider-stops')).toHaveCount(0);
      await expect(tid(page, 'rider-stop-add')).toHaveCount(0);
      await expect(tid(page, 'rider-itinerary-editor')).toHaveCount(0);

      // The next Destination restores the hidden stops and Add stop.
      await selectPlace(page, { query: 'E2E Destination' });
      await expect(tid(page, 'rider-dropoff')).toContainText('1 E2E Way');
      await expect(tid(page, 'rider-stops')).toContainText('3 E2E Way');
      await expect(tid(page, 'rider-stop-add')).toBeVisible();

      const tier = page.locator('[data-testid^="rider-tier-"]').first();
      await expect(tier).toBeVisible({ timeout: 30_000 });
      await tier.click();
      const review = tid(page, 'rider-request');
      await expect(review).toBeEnabled();
      await review.click();
      await expect(tid(page, 'rider-request-confirm')).toBeVisible();
      await expect(tid(page, 'rider-request-confirm-dropoff')).toContainText('Destination');
      await expect(tid(page, 'rider-request-confirm-dropoff')).toContainText('1 E2E Way');
      await expect(tid(page, 'rider-request-confirm-stop-0')).toContainText('3 E2E Way');
    } finally {
      await context.close();
    }
  });

  test('nearby drivers inline refresh + timer auto-refetches every 10s and shows verbatim errors', async ({ browser, request }) => {
    test.slow();
    const rider = await createAccount(request, uniqueCredentials('rider'));
    const context = await newRiderContext(browser);
    try {
      const page = await context.newPage();
      let nearbyRequests = 0;
      let nearbyMode: 'count' | 'empty' | 'error' = 'count';
      await page.route('**/api/v1/geo/nearby-drivers*', async (route) => {
        if (route.request().method() !== 'GET') {
          await route.continue();
          return;
        }
        nearbyRequests += 1;
        if (nearbyMode === 'error') {
          await route.fulfill({
            status: 500,
            contentType: 'application/json',
            body: JSON.stringify({
              error: { code: 'INTERNAL', message: 'Nearby lookup failed.' },
            }),
          });
          return;
        }
        const drivers = nearbyMode === 'empty'
          ? []
          : [{ driver_id: 'nearby-1' }, { driver_id: 'nearby-2' }];
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ drivers }),
        });
      });
      await page.clock.install();
      await openApp(page, RIDER_URL, PICKUP);
      await login(page, 'rider', rider);
      await expect(tid(page, 'rider-home')).toBeVisible();

      const nearby = tid(page, 'rider-nearby-drivers');
      const retry = tid(page, 'rider-nearby-drivers-retry');
      const timer = tid(page, 'rider-nearby-drivers-timer');
      await expect(nearby).toBeVisible();
      await expect(nearby).toContainText('Nearby drivers available');
      await expect(retry).toHaveAttribute('aria-label', 'Refresh nearby drivers');
      await expect(timer).toHaveText(/^\d{2}s$/);
      await expect(nearby.getByRole('button', { name: /^Retry$/ })).toHaveCount(0);
      await expect(nearby).not.toContainText(/\bRetry\b/);

      const notice = nearby.getByText('Nearby drivers available');
      const nearbyBox = await nearby.boundingBox();
      const noticeBox = await notice.boundingBox();
      const retryBox = await retry.boundingBox();
      const timerBox = await timer.boundingBox();
      expect(nearbyBox).not.toBeNull();
      expect(noticeBox).not.toBeNull();
      expect(retryBox).not.toBeNull();
      expect(timerBox).not.toBeNull();
      if (!nearbyBox || !noticeBox || !retryBox || !timerBox) return;
      expect((retryBox.y + retryBox.height / 2) - (timerBox.y + timerBox.height / 2))
        .toBeLessThanOrEqual(6);
      expect(retryBox.x).toBeLessThan(timerBox.x);
      expect(noticeBox.x + noticeBox.width).toBeLessThanOrEqual(retryBox.x + 1);
      expect(retryBox.width).toBeGreaterThanOrEqual(48);
      expect(retryBox.height).toBeGreaterThanOrEqual(48);

      // Auto refresh at 00s resets the countdown to 10s.
      const beforeAuto = nearbyRequests;
      await page.clock.runFor(10_000);
      await expect.poll(() => nearbyRequests).toBeGreaterThan(beforeAuto);
      await expect(nearby).toContainText('Nearby drivers available');
      await expect(timer).toHaveText('10s');

      // Manual icon click retries immediately, supersedes and resets to 10s.
      await page.clock.runFor(3_000);
      await expect(timer).toHaveText('07s');
      const beforeManual = nearbyRequests;
      await retry.click();
      await expect.poll(() => nearbyRequests).toBe(beforeManual + 1);
      await expect(timer).toHaveText('10s');
      await retry.click();
      await expect.poll(() => nearbyRequests).toBe(beforeManual + 2);
      await expect(timer).toHaveText('10s');
      await expect(nearby).toContainText('Nearby drivers available');

      // Zero count keeps the clear zero-count wording.
      nearbyMode = 'empty';
      await retry.click();
      await expect.poll(() => nearbyRequests).toBe(beforeManual + 3);
      await expect(nearby).toContainText('No nearby drivers');
      await expect(timer).toHaveText('10s');

      // Error text is verbatim and the refresh control stays visible beside it.
      nearbyMode = 'error';
      await retry.click();
      await expect.poll(() => nearbyRequests).toBe(beforeManual + 4);
      await expect(nearby).toContainText('Nearby lookup failed.');
      await expect(nearby).not.toContainText('No nearby drivers');
      await expect(retry).toBeVisible();
      await expect(timer).toBeVisible();
      await expect(timer).toHaveText('10s');
    } finally {
      await context.close();
    }
  });
});
