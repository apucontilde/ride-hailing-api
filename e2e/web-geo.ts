/**
 * Shared browser-geolocation primitives for the Expo web apps.
 *
 * On web there is no adb-style device GPS: `navigator.geolocation` is supplied
 * by the browser. Playwright's `BrowserContext.setGeolocation` (per context) is
 * the primary mechanism here; `pinPageLocation` adds the optional DevTools
 * Protocol override (Chromium/Edge only) for tabs sharing one context.
 *
 * This module only moves the mocked browser fix. It never fabricates app or
 * server state: every assertion in the specs still goes through the real API,
 * WebSocket and committed testIDs.
 *
 * All public helpers validate coordinates honestly (finite, in range) and fail
 * loudly instead of silently clamping a typo into a different city.
 */

import type { Browser, BrowserContext, Page } from '@playwright/test';

export interface GeoPosition {
  readonly latitude: number;
  readonly longitude: number;
}

/** Extra options shared by the context geolocation helpers. */
export interface GeoOptions {
  /**
   * Origin to grant geolocation for (for example `http://127.0.0.1:8092` or a
   * full URL; the path is stripped). Omit to grant for all origins in the
   * context. Geolocation itself still needs a secure context (localhost/HTTPS).
   */
  readonly origin?: string;
  /** Optional `GeolocationCoordinates.accuracy` override in meters. */
  readonly accuracy?: number;
}

export interface NudgeOptions extends GeoOptions {
  /** Base position; defaults to the last position pinned on this context. */
  readonly from?: GeoPosition;
  /** Compass bearing in degrees (0 = north, 90 = east). Default 0. */
  readonly bearingDeg?: number;
}

export interface MoveOptions extends GeoOptions {
  /** Total travel time; default 1000 ms. Must be finite and >= 0. */
  readonly durationMs?: number;
  /** Number of interpolation steps; default 30. Must be an integer >= 1. */
  readonly steps?: number;
  /** Aborting stops the loop and rejects with an AbortError. */
  readonly signal?: AbortSignal;
}

export interface HoldOptions extends GeoOptions {
  /** Refresh interval; default 4000 ms. Must be finite and > 0. */
  readonly intervalMs?: number;
  /** How long to hold; default 30000 ms. Must be finite and >= 0. */
  readonly durationMs?: number;
  /** Tiny deterministic circular jitter in meters; default 1 (0 disables). */
  readonly jitterMeters?: number;
  /** Aborting stops the hold cleanly and resolves. */
  readonly signal?: AbortSignal;
}

const EARTH_RADIUS_M = 6_371_008.8;
const DEFAULT_MOVE_DURATION_MS = 1_000;
const DEFAULT_MOVE_STEPS = 30;
const DEFAULT_HOLD_INTERVAL_MS = 4_000;
const DEFAULT_HOLD_DURATION_MS = 30_000;
const DEFAULT_HOLD_JITTER_M = 1;
const DEFAULT_CDP_ACCURACY_M = 10;

// Remember the last position applied via these helpers so `nudgePosition` has
// an honest base without querying browser internals (Playwright exposes no
// getter for the current geolocation override).
const lastPositionByContext = new WeakMap<BrowserContext, GeoPosition>();

function toRadians(deg: number): number {
  return (deg * Math.PI) / 180;
}

function toDegrees(rad: number): number {
  return (rad * 180) / Math.PI;
}

function normalizeLongitude(lng: number): number {
  // Keep longitude in [-180, 180].
  const wrapped = ((((lng + 180) % 360) + 360) % 360) - 180;
  return wrapped === -180 && lng > 0 ? 180 : wrapped;
}

function validateLatitude(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new TypeError(`${label} must be a finite number`);
  }
  if (value < -90 || value > 90) {
    throw new RangeError(`${label} must be between -90 and 90 (got ${value})`);
  }
  return value;
}

function validateLongitude(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new TypeError(`${label} must be a finite number`);
  }
  if (value < -180 || value > 180) {
    throw new RangeError(`${label} must be between -180 and 180 (got ${value})`);
  }
  return value;
}

/** Validate and copy a position; throws TypeError/RangeError with the field name. */
export function validatePosition(position: GeoPosition, label = 'position'): GeoPosition {
  if (!position || typeof position !== 'object') {
    throw new TypeError(`${label} must be an object with latitude and longitude`);
  }
  return {
    latitude: validateLatitude(position.latitude, `${label}.latitude`),
    longitude: validateLongitude(position.longitude, `${label}.longitude`),
  };
}

function validateAccuracy(accuracy: number | undefined): number | undefined {
  if (accuracy === undefined) return undefined;
  if (typeof accuracy !== 'number' || !Number.isFinite(accuracy)) {
    throw new TypeError('accuracy must be a finite number of meters');
  }
  if (accuracy <= 0) {
    throw new RangeError(`accuracy must be > 0 meters (got ${accuracy})`);
  }
  return accuracy;
}

function validateNonNegative(value: number, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new TypeError(`${label} must be a finite number`);
  }
  if (value < 0) {
    throw new RangeError(`${label} must be >= 0 (got ${value})`);
  }
  return value;
}

function validatePositive(value: number, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new TypeError(`${label} must be a finite number`);
  }
  if (value <= 0) {
    throw new RangeError(`${label} must be > 0 (got ${value})`);
  }
  return value;
}

/** Normalize a full URL or origin to its origin component. */
export function normalizeOrigin(origin: string | undefined): string | undefined {
  if (origin === undefined) return undefined;
  if (typeof origin !== 'string' || origin.trim() === '') {
    throw new TypeError('origin must be a non-empty URL or origin string');
  }
  let parsed: URL;
  try {
    parsed = new URL(origin.trim());
  } catch {
    throw new TypeError(`origin must be an absolute URL/origin (got ${JSON.stringify(origin)})`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new TypeError(`origin must use http or https (got ${JSON.stringify(origin)})`);
  }
  return parsed.origin;
}

function originOfUrl(url: string): string | undefined {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return undefined;
    return parsed.origin;
  } catch {
    return undefined;
  }
}

function abortError(signal?: AbortSignal): Error {
  const reason: unknown = signal?.reason;
  if (reason instanceof Error) return reason;
  if (typeof reason === 'string' && reason.length > 0) {
    const error = new Error(reason);
    error.name = 'AbortError';
    return error;
  }
  const error = new Error('Aborted');
  error.name = 'AbortError';
  return error;
}

function isAbortError(error: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true;
  return error instanceof Error && error.name === 'AbortError';
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw abortError(signal);
}

function delay(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(abortError(signal));
  if (ms <= 0) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout>;
    const onAbort = (): void => {
      globalThis.clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      reject(abortError(signal));
    };
    timer = globalThis.setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function toUnitVector(position: GeoPosition): [number, number, number] {
  const lat = toRadians(position.latitude);
  const lng = toRadians(position.longitude);
  const cosLat = Math.cos(lat);
  return [cosLat * Math.cos(lng), cosLat * Math.sin(lng), Math.sin(lat)];
}

function fromUnitVector(x: number, y: number, z: number): GeoPosition {
  const norm = Math.hypot(x, y, z);
  const nx = norm === 0 ? 0 : x / norm;
  const ny = norm === 0 ? 0 : y / norm;
  const nz = norm === 0 ? 0 : z / norm;
  const latitude = toDegrees(Math.asin(Math.max(-1, Math.min(1, nz))));
  const longitude = normalizeLongitude(toDegrees(Math.atan2(ny, nx)));
  return { latitude, longitude };
}

/** Great-circle distance in meters between two points (haversine, WGS84 mean radius). */
export function geoDistanceMeters(from: GeoPosition, to: GeoPosition): number {
  const a = validatePosition(from, 'from');
  const b = validatePosition(to, 'to');
  const dLat = toRadians(b.latitude - a.latitude);
  const dLng = toRadians(b.longitude - a.longitude);
  const lat1 = toRadians(a.latitude);
  const lat2 = toRadians(b.latitude);
  const h = Math.sin(dLat / 2) ** 2
    + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Destination point reached by travelling `meters` along `bearingDeg` on a sphere. */
export function destinationPoint(
  from: GeoPosition,
  meters: number,
  bearingDeg = 0,
): GeoPosition {
  const start = validatePosition(from, 'from');
  const distance = validateNonNegative(meters, 'meters');
  if (typeof bearingDeg !== 'number' || !Number.isFinite(bearingDeg)) {
    throw new TypeError('bearingDeg must be a finite number');
  }
  if (distance === 0) return start;
  const angular = distance / EARTH_RADIUS_M;
  const bearing = toRadians(bearingDeg);
  const lat1 = toRadians(start.latitude);
  const lng1 = toRadians(start.longitude);
  const sinLat2 = Math.sin(lat1) * Math.cos(angular)
    + Math.cos(lat1) * Math.sin(angular) * Math.cos(bearing);
  const lat2 = Math.asin(Math.max(-1, Math.min(1, sinLat2)));
  const lng2 = lng1 + Math.atan2(
    Math.sin(bearing) * Math.sin(angular) * Math.cos(lat1),
    Math.cos(angular) - Math.sin(lat1) * Math.sin(lat2),
  );
  return {
    latitude: toDegrees(lat2),
    longitude: normalizeLongitude(toDegrees(lng2)),
  };
}

/** Great-circle interpolation (`t` in [0, 1]) between two positions. */
export function interpolateGreatCircle(
  from: GeoPosition,
  to: GeoPosition,
  t: number,
): GeoPosition {
  const start = validatePosition(from, 'from');
  const end = validatePosition(to, 'to');
  if (typeof t !== 'number' || !Number.isFinite(t)) {
    throw new TypeError('t must be a finite number between 0 and 1');
  }
  if (t < 0 || t > 1) {
    throw new RangeError(`t must be between 0 and 1 (got ${t})`);
  }
  if (t === 0) return start;
  if (t === 1) return end;

  const a = toUnitVector(start);
  const b = toUnitVector(end);
  const dot = Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2]));
  const omega = Math.acos(dot);
  if (omega < 1e-12) return start;
  const sinOmega = Math.sin(omega);
  if (Math.abs(sinOmega) < 1e-12) {
    // Nearly antipodal: normalized vector lerp is a deterministic fallback.
    return fromUnitVector(
      a[0] + (b[0] - a[0]) * t,
      a[1] + (b[1] - a[1]) * t,
      a[2] + (b[2] - a[2]) * t,
    );
  }
  const weightA = Math.sin((1 - t) * omega) / sinOmega;
  const weightB = Math.sin(t * omega) / sinOmega;
  return fromUnitVector(
    weightA * a[0] + weightB * b[0],
    weightA * a[1] + weightB * b[1],
    weightA * a[2] + weightB * b[2],
  );
}

function toPlaywrightGeolocation(position: GeoPosition, accuracy?: number): {
  latitude: number;
  longitude: number;
  accuracy?: number;
} {
  return {
    latitude: position.latitude,
    longitude: position.longitude,
    ...(accuracy === undefined ? {} : { accuracy }),
  };
}

async function grantAndSet(
  context: BrowserContext,
  position: GeoPosition,
  options: GeoOptions,
  grant: boolean,
): Promise<GeoPosition> {
  const validated = validatePosition(position);
  const origin = normalizeOrigin(options.origin);
  const accuracy = validateAccuracy(options.accuracy);
  if (grant) {
    await context.grantPermissions(
      ['geolocation'],
      origin === undefined ? undefined : { origin },
    );
  }
  await context.setGeolocation(toPlaywrightGeolocation(validated, accuracy));
  lastPositionByContext.set(context, validated);
  return validated;
}

/**
 * Grant geolocation for the origin and pin a deterministic fix on this context.
 * Thin wrapper over `grantPermissions` + `setGeolocation`.
 */
export async function pinLocation(
  context: BrowserContext,
  position: GeoPosition,
  options: GeoOptions = {},
): Promise<GeoPosition> {
  return grantAndSet(context, position, options, true);
}

/**
 * Nudge the pinned fix by `meters` along `bearingDeg` (default north) and apply
 * it. Without `options.from`, the base is the last position set on this context
 * by `pinLocation`/`nudgePosition`/`moveLocation`/`holdLocation`.
 */
export async function nudgePosition(
  context: BrowserContext,
  meters: number,
  options: NudgeOptions = {},
): Promise<GeoPosition> {
  const distance = validateNonNegative(meters, 'meters');
  const bearing = options.bearingDeg ?? 0;
  const base = options.from === undefined
    ? lastPositionByContext.get(context)
    : validatePosition(options.from, 'from');
  if (base === undefined) {
    throw new Error(
      'nudgePosition needs a base position: call pinLocation first or pass { from: { latitude, longitude } }',
    );
  }
  const next = destinationPoint(base, distance, bearing);
  return grantAndSet(context, next, options, true);
}

/**
 * Move the pinned fix along a great-circle path from `from` to `to`, updating
 * `setGeolocation` at every step (driver approach, rider pickup pin, etc.).
 * Returns the final position; aborting rejects with an AbortError.
 */
export async function moveLocation(
  context: BrowserContext,
  from: GeoPosition,
  to: GeoPosition,
  options: MoveOptions = {},
): Promise<GeoPosition> {
  const start = validatePosition(from, 'from');
  const end = validatePosition(to, 'to');
  const durationMs = validateNonNegative(
    options.durationMs ?? DEFAULT_MOVE_DURATION_MS,
    'durationMs',
  );
  const steps = options.steps ?? DEFAULT_MOVE_STEPS;
  if (!Number.isInteger(steps) || steps < 1) {
    throw new RangeError(`steps must be an integer >= 1 (got ${steps})`);
  }
  validateAccuracy(options.accuracy);
  const origin = normalizeOrigin(options.origin);
  throwIfAborted(options.signal);

  await context.grantPermissions(
    ['geolocation'],
    origin === undefined ? undefined : { origin },
  );
  if (durationMs === 0) {
    return grantAndSet(context, end, { ...options, origin: undefined }, false);
  }
  const stepDelay = durationMs / steps;
  let current = start;
  lastPositionByContext.set(context, start);
  for (let step = 1; step <= steps; step += 1) {
    await delay(stepDelay, options.signal);
    const next = step === steps
      ? end
      : interpolateGreatCircle(start, end, step / steps);
    current = await grantAndSet(context, next, { ...options, origin: undefined }, false);
  }
  return current;
}

/**
 * Hold a position for a long test by refreshing the fix periodically so a
 * driver never goes stale (server freshness is 30 s). Every tick applies a tiny
 * deterministic circular jitter so the browser emits a fresh geolocation update
 * even while stationary. Resolves when `durationMs` elapses or `signal` aborts.
 */
export async function holdLocation(
  context: BrowserContext,
  position: GeoPosition,
  options: HoldOptions = {},
): Promise<void> {
  const target = validatePosition(position);
  const intervalMs = validatePositive(
    options.intervalMs ?? DEFAULT_HOLD_INTERVAL_MS,
    'intervalMs',
  );
  const durationMs = validateNonNegative(
    options.durationMs ?? DEFAULT_HOLD_DURATION_MS,
    'durationMs',
  );
  const jitterMeters = validateNonNegative(
    options.jitterMeters ?? DEFAULT_HOLD_JITTER_M,
    'jitterMeters',
  );
  validateAccuracy(options.accuracy);
  if (options.signal?.aborted) return;

  await grantAndSet(context, target, options, true);
  if (durationMs === 0) return;

  const deadline = Date.now() + durationMs;
  let tick = 0;
  try {
    for (;;) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) break;
      await delay(Math.min(intervalMs, remaining), options.signal);
      if (Date.now() >= deadline) break;
      tick += 1;
      const refresh = jitterMeters === 0
        ? target
        : destinationPoint(target, jitterMeters, (tick * 120) % 360);
      await grantAndSet(context, refresh, { ...options, origin: undefined }, false);
    }
  } catch (error) {
    if (isAbortError(error, options.signal)) return;
    throw error;
  }
}

/** Optional per-page CDP geolocation controller (Chromium/Edge only). */
export interface PageGeolocation {
  readonly page: Page;
  /** Replace this page's override (does not affect other tabs in the context). */
  setPosition(position: GeoPosition, options?: GeoOptions): Promise<GeoPosition>;
  /** Clear the override and detach the CDP session. */
  close(): Promise<void>;
}

/**
 * Pin a position on ONE page via `Emulation.setGeolocationOverride`. Use this
 * when two tabs share one browser context but need different positions; normal
 * specs should use two contexts + `pinLocation`/`moveLocation`. Chromium/Edge
 * only (the CDP session does not exist on Firefox/WebKit).
 */
export async function pinPageLocation(
  page: Page,
  position: GeoPosition,
  options: GeoOptions = {},
): Promise<PageGeolocation> {
  const initial = validatePosition(position);
  const origin = normalizeOrigin(options.origin ?? originOfUrl(page.url()));
  let accuracy = validateAccuracy(options.accuracy) ?? DEFAULT_CDP_ACCURACY_M;
  if (origin !== undefined) {
    await page.context().grantPermissions(['geolocation'], { origin });
  }
  const session = await page.context().newCDPSession(page);
  const apply = async (next: GeoPosition, nextAccuracy: number): Promise<void> => {
    await session.send('Emulation.setGeolocationOverride', {
      latitude: next.latitude,
      longitude: next.longitude,
      accuracy: nextAccuracy,
    });
  };
  try {
    await apply(initial, accuracy);
  } catch (error) {
    await session.detach().catch(() => undefined);
    throw error;
  }
  return {
    page,
    async setPosition(nextPosition, nextOptions = {}) {
      const next = validatePosition(nextPosition);
      if (nextOptions.origin !== undefined) {
        await page.context().grantPermissions(['geolocation'], {
          origin: normalizeOrigin(nextOptions.origin),
        });
      }
      if (nextOptions.accuracy !== undefined) {
        accuracy = validateAccuracy(nextOptions.accuracy) as number;
      }
      await apply(next, accuracy);
      return next;
    },
    async close() {
      try {
        await session.send('Emulation.clearGeolocationOverride');
      } catch {
        // Older Chromium builds may not expose clear; detaching enough below.
      }
      await session.detach().catch(() => undefined);
    },
  };
}

export interface RoleTarget {
  readonly url: string;
  readonly position: GeoPosition;
}

export interface RolePairOptions {
  readonly rider: RoleTarget;
  readonly driver: RoleTarget;
  readonly viewport?: { readonly width: number; readonly height: number };
  readonly locale?: string;
}

export interface RolePage {
  readonly context: BrowserContext;
  readonly page: Page;
  readonly origin: string;
}

export interface RolePair {
  readonly rider: RolePage;
  readonly driver: RolePage;
  readonly close: () => Promise<void>;
}

async function openRolePage(
  browser: Browser,
  target: RoleTarget,
  options: { viewport: { width: number; height: number }; locale: string },
): Promise<RolePage> {
  const origin = normalizeOrigin(target.url);
  if (origin === undefined) {
    throw new TypeError('role URL must be an absolute http(s) URL');
  }
  const context = await browser.newContext({
    viewport: options.viewport,
    locale: options.locale,
  });
  try {
    await pinLocation(context, target.position, { origin });
    const page = await context.newPage();
    await page.goto(target.url, { waitUntil: 'domcontentloaded' });
    return { context, page, origin };
  } catch (error) {
    await context.close().catch(() => undefined);
    throw error;
  }
}

/**
 * Create two independent Playwright contexts — the rider on its origin, the
 * driver on its own origin — each with its own geolocation, permission grant
 * and viewport. Independent contexts keep session tokens isolated (the apps
 * are served from different origins on purpose) and let each role move
 * independently. Close via `pair.close()`; both contexts are closed even if
 * the driver side fails to open.
 */
export async function openRolePair(
  browser: Browser,
  options: RolePairOptions,
): Promise<RolePair> {
  const viewport = options.viewport ?? { width: 1280, height: 1000 };
  const locale = options.locale ?? 'en-US';
  const rider = await openRolePage(browser, options.rider, { viewport, locale });
  try {
    const driver = await openRolePage(browser, options.driver, { viewport, locale });
    return {
      rider,
      driver,
      async close() {
        await Promise.allSettled([rider.context.close(), driver.context.close()]);
      },
    };
  } catch (error) {
    await rider.context.close().catch(() => undefined);
    throw error;
  }
}
