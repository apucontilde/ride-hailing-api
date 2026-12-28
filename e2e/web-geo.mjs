#!/usr/bin/env node
/**
 * Manual browser-geolocation helper for the Expo web apps.
 *
 * Attaches to an Edge/Chrome started with remote debugging and applies a
 * per-page DevTools Protocol geolocation override:
 *
 *   msedge.exe --remote-debugging-port=9222 --user-data-dir=%TEMP%\edge-geo
 *
 * Then (from the repo root):
 *
 *   node e2e/web-geo.mjs list
 *   node e2e/web-geo.mjs set --lat 40.7128 --lng -74.006 --match localhost:8092
 *   node e2e/web-geo.mjs nudge --meters 120 --bearing 90 --match localhost:8091
 *   node e2e/web-geo.mjs move --from 40.7168,-74.006 --to 40.7128,-74.006 --duration 5000 --match localhost:8091
 *   node e2e/web-geo.mjs hold --interval 3000 --duration 30000 --match localhost:8091
 *
 * Pass --dry-run to validate arguments and print the CDP actions without a
 * browser. Pass --keep-alive to keep the CDP session attached after set/nudge/
 * move/hold so the override stays active until Ctrl+C (CDP overrides are
 * released when the client session disconnects).
 *
 * This script only moves the browser's mocked geolocation fix. It never
 * touches app state or the API; geolocation still requires a secure context
 * (localhost or HTTPS). See e2e/README.md for the zero-script DevTools Sensors
 * recipe.
 */

import path from 'node:path';
import os from 'node:os';
import { chromium } from 'playwright';

const DEFAULT_CDP_URL = 'http://127.0.0.1:9222';
const DEFAULT_DURATION_MS = 5_000;
const DEFAULT_STEPS = 20;
const DEFAULT_HOLD_INTERVAL_MS = 3_000;
const DEFAULT_HOLD_DURATION_MS = 30_000;
const DEFAULT_HOLD_JITTER_M = 1;
const DEFAULT_ACCURACY_M = 10;
const EARTH_RADIUS_M = 6_371_008.8;

const GLOBAL_FLAGS = new Set([
  'dry-run',
  'help',
  'h',
  'cdp',
  'port',
  'match',
  'launch',
  'keep-alive',
  'profile',
  'url',
  'channel',
]);

const COMMAND_FLAGS = {
  list: new Set([]),
  set: new Set(['lat', 'lng', 'accuracy']),
  nudge: new Set(['meters', 'bearing', 'from', 'accuracy']),
  move: new Set(['from', 'to', 'duration', 'steps', 'accuracy']),
  hold: new Set(['from', 'lat', 'lng', 'interval', 'duration', 'jitter', 'accuracy']),
};

const COMMANDS = new Set(Object.keys(COMMAND_FLAGS));

class CliError extends Error {
  constructor(message, exitCode = 2) {
    super(message);
    this.name = 'CliError';
    this.exitCode = exitCode;
  }
}

function fail(message, exitCode = 2) {
  throw new CliError(message, exitCode);
}

// ---------------------------------------------------------------------------
// Coordinate math (mirrors e2e/web-geo.ts)
// ---------------------------------------------------------------------------

function toRadians(deg) {
  return (deg * Math.PI) / 180;
}

function toDegrees(rad) {
  return (rad * 180) / Math.PI;
}

function normalizeLongitude(lng) {
  const wrapped = ((((lng + 180) % 360) + 360) % 360) - 180;
  return wrapped === -180 && lng > 0 ? 180 : wrapped;
}

function validateLatitude(value, label) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    fail(`${label} must be a finite number`);
  }
  if (value < -90 || value > 90) {
    fail(`${label} must be between -90 and 90 (got ${value})`);
  }
  return value;
}

function validateLongitude(value, label) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    fail(`${label} must be a finite number`);
  }
  if (value < -180 || value > 180) {
    fail(`${label} must be between -180 and 180 (got ${value})`);
  }
  return value;
}

function validatePosition(position, label = 'position') {
  return {
    latitude: validateLatitude(position.latitude, `${label} latitude`),
    longitude: validateLongitude(position.longitude, `${label} longitude`),
  };
}

function destinationPoint(from, meters, bearingDeg = 0) {
  const start = validatePosition(from, 'from');
  const distance = validateNonNegative(meters, 'meters');
  if (!Number.isFinite(bearingDeg)) fail('bearing must be a finite number');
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

function toUnitVector(position) {
  const lat = toRadians(position.latitude);
  const lng = toRadians(position.longitude);
  const cosLat = Math.cos(lat);
  return [cosLat * Math.cos(lng), cosLat * Math.sin(lng), Math.sin(lat)];
}

function fromUnitVector(x, y, z) {
  const norm = Math.hypot(x, y, z);
  const nx = norm === 0 ? 0 : x / norm;
  const ny = norm === 0 ? 0 : y / norm;
  const nz = norm === 0 ? 0 : z / norm;
  return {
    latitude: toDegrees(Math.asin(Math.max(-1, Math.min(1, nz)))),
    longitude: normalizeLongitude(toDegrees(Math.atan2(ny, nx))),
  };
}

function interpolateGreatCircle(from, to, t) {
  const start = validatePosition(from, 'from');
  const end = validatePosition(to, 'to');
  if (t <= 0) return start;
  if (t >= 1) return end;
  const a = toUnitVector(start);
  const b = toUnitVector(end);
  const dot = Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2]));
  const omega = Math.acos(dot);
  if (omega < 1e-12) return start;
  const sinOmega = Math.sin(omega);
  if (Math.abs(sinOmega) < 1e-12) {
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

function validateNonNegative(value, label) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    fail(`${label} must be a finite number`);
  }
  if (value < 0) fail(`${label} must be >= 0 (got ${value})`);
  return value;
}

function validatePositive(value, label) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    fail(`${label} must be > 0 (got ${value})`);
  }
  return value;
}

function formatPosition(position) {
  return `${position.latitude.toFixed(6)}, ${position.longitude.toFixed(6)}`;
}

// ---------------------------------------------------------------------------
// Argument parsing
// ---------------------------------------------------------------------------

function parseFiniteNumber(raw, flag) {
  if (typeof raw !== 'string' || raw.trim() === '') {
    fail(`--${flag} requires a number`);
  }
  const value = Number(raw.trim());
  if (!Number.isFinite(value)) {
    fail(`--${flag} must be a finite number (got ${JSON.stringify(raw)})`);
  }
  return value;
}

function parseDurationMs(raw, flag, defaultValue) {
  if (raw === undefined) return defaultValue;
  const match = /^(\d+(?:\.\d+)?)(ms|s)?$/i.exec(String(raw).trim());
  if (!match) {
    fail(`--${flag} must be milliseconds (e.g. 5000) or seconds with an "s" suffix (e.g. 5s), got ${JSON.stringify(raw)}`);
  }
  const amount = Number(match[1]);
  const value = (match[2] ?? '').toLowerCase() === 's' ? amount * 1000 : amount;
  if (!Number.isFinite(value)) fail(`--${flag} must be finite`);
  return value;
}

function parseLatLng(raw, flag) {
  if (typeof raw !== 'string') fail(`--${flag} requires "lat,lng"`);
  const parts = raw.split(',');
  if (parts.length !== 2) {
    fail(`--${flag} must be formatted as "lat,lng" (got ${JSON.stringify(raw)})`);
  }
  const latitude = validateLatitude(parseFiniteNumber(parts[0], `${flag} latitude`), `${flag} latitude`);
  const longitude = validateLongitude(parseFiniteNumber(parts[1], `${flag} longitude`), `${flag} longitude`);
  return { latitude, longitude };
}

function parseArgs(argv) {
  const values = new Map();
  const flags = new Set();
  const provided = new Set();
  let command;

  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === '-h' || token === '--help') {
      flags.add('help');
      continue;
    }
    if (token.startsWith('--')) {
      const eq = token.indexOf('=');
      const name = eq >= 0 ? token.slice(2, eq) : token.slice(2);
      if (name === '') fail('empty option name');
      const isBoolean = name === 'dry-run' || name === 'launch' || name === 'keep-alive' || name === 'help';
      if (!GLOBAL_FLAGS.has(name) && !Object.values(COMMAND_FLAGS).some((set) => set.has(name))) {
        fail(`unknown option --${name}`);
      }
      if (isBoolean) {
        if (eq >= 0) fail(`--${name} does not take a value`);
        flags.add(name);
        provided.add(name);
        continue;
      }
      let raw;
      if (eq >= 0) {
        raw = token.slice(eq + 1);
      } else {
        raw = argv[index + 1];
        if (raw === undefined || raw.startsWith('--')) fail(`--${name} requires a value`);
        index += 1;
      }
      values.set(name, raw);
      provided.add(name);
      continue;
    }
    if (token.startsWith('-') && token.length > 1) {
      fail(`unknown option ${token}`);
    }
    if (command === undefined) {
      command = token;
      continue;
    }
    fail(`unexpected argument ${JSON.stringify(token)}`);
  }

  if (flags.has('help')) return { help: true };

  if (command === undefined) {
    fail('missing command (one of: list, set, nudge, move, hold)');
  }
  if (!COMMANDS.has(command)) {
    fail(`unknown command ${JSON.stringify(command)} (expected one of: list, set, nudge, move, hold)`);
  }
  const allowed = COMMAND_FLAGS[command];
  for (const name of provided) {
    if (GLOBAL_FLAGS.has(name) || allowed.has(name)) continue;
    fail(`--${name} is not valid for "${command}"`);
  }
  if (flags.has('keep-alive') && command === 'list') {
    fail('--keep-alive is only valid for set, nudge, move, hold');
  }
  if (values.has('url') && !flags.has('launch')) {
    fail('--url requires --launch');
  }
  if (values.has('profile') && !flags.has('launch')) {
    fail('--profile requires --launch');
  }
  if (values.has('channel') && !flags.has('launch')) {
    fail('--channel requires --launch');
  }

  let cdp = values.get('cdp') ?? DEFAULT_CDP_URL;
  if (values.has('port')) {
    if (values.has('cdp')) fail('pass either --cdp or --port, not both');
    const port = parseFiniteNumber(values.get('port'), 'port');
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      fail(`--port must be an integer between 1 and 65535 (got ${port})`);
    }
    cdp = `http://127.0.0.1:${port}`;
  }
  try {
    const parsed = new URL(cdp);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:' && parsed.protocol !== 'ws:' && parsed.protocol !== 'wss:') {
      fail(`--cdp must be an http(s) or ws(s) URL (got ${JSON.stringify(cdp)})`);
    }
  } catch (error) {
    if (error instanceof CliError) throw error;
    fail(`--cdp must be an absolute URL (got ${JSON.stringify(cdp)})`);
  }

  const match = values.get('match');
  if (match !== undefined && match.trim() === '') fail('--match must be a non-empty URL substring');

  const channel = values.get('channel') ?? 'msedge';
  if (!['msedge', 'chrome', 'chromium'].includes(channel)) {
    fail(`--channel must be msedge, chrome, or chromium (got ${JSON.stringify(channel)})`);
  }

  const accuracyRaw = values.get('accuracy');
  let accuracy = DEFAULT_ACCURACY_M;
  if (accuracyRaw !== undefined) {
    accuracy = parseFiniteNumber(accuracyRaw, 'accuracy');
    if (accuracy <= 0) fail(`--accuracy must be > 0 meters (got ${accuracy})`);
  }

  const commandSpec = {
    name: command,
  };

  switch (command) {
    case 'set': {
      if (!values.has('lat')) fail('set requires --lat');
      if (!values.has('lng')) fail('set requires --lng');
      commandSpec.position = {
        latitude: validateLatitude(parseFiniteNumber(values.get('lat'), 'lat'), '--lat'),
        longitude: validateLongitude(parseFiniteNumber(values.get('lng'), 'lng'), '--lng'),
      };
      commandSpec.accuracy = accuracy;
      break;
    }
    case 'nudge': {
      if (!values.has('meters')) fail('nudge requires --meters');
      const meters = parseFiniteNumber(values.get('meters'), 'meters');
      if (meters <= 0) fail(`--meters must be > 0 (got ${meters})`);
      const bearing = values.has('bearing')
        ? parseFiniteNumber(values.get('bearing'), 'bearing')
        : 0;
      commandSpec.meters = meters;
      commandSpec.bearingDeg = bearing;
      commandSpec.from = values.has('from') ? parseLatLng(values.get('from'), 'from') : undefined;
      commandSpec.accuracy = accuracy;
      break;
    }
    case 'move': {
      if (!values.has('from')) fail('move requires --from lat,lng');
      if (!values.has('to')) fail('move requires --to lat,lng');
      const durationMs = parseDurationMs(values.get('duration'), 'duration', DEFAULT_DURATION_MS);
      if (durationMs < 0) fail('--duration must be >= 0');
      let steps = DEFAULT_STEPS;
      if (values.has('steps')) {
        steps = parseFiniteNumber(values.get('steps'), 'steps');
        if (!Number.isInteger(steps) || steps < 1) {
          fail(`--steps must be an integer >= 1 (got ${steps})`);
        }
      }
      commandSpec.from = parseLatLng(values.get('from'), 'from');
      commandSpec.to = parseLatLng(values.get('to'), 'to');
      commandSpec.durationMs = durationMs;
      commandSpec.steps = steps;
      commandSpec.accuracy = accuracy;
      break;
    }
    case 'hold': {
      const intervalMs = parseDurationMs(values.get('interval'), 'interval', DEFAULT_HOLD_INTERVAL_MS);
      validatePositive(intervalMs, '--interval');
      const durationMs = parseDurationMs(values.get('duration'), 'duration', DEFAULT_HOLD_DURATION_MS);
      validateNonNegative(durationMs, '--duration');
      let jitterMeters = DEFAULT_HOLD_JITTER_M;
      if (values.has('jitter')) {
        jitterMeters = validateNonNegative(parseFiniteNumber(values.get('jitter'), 'jitter'), '--jitter');
      }
      if (values.has('from') && (values.has('lat') || values.has('lng'))) {
        fail('hold accepts either --from lat,lng or --lat/--lng, not both');
      }
      if (values.has('from')) {
        commandSpec.target = parseLatLng(values.get('from'), 'from');
      } else if (values.has('lat') || values.has('lng')) {
        if (!values.has('lat') || !values.has('lng')) fail('hold requires both --lat and --lng (or --from lat,lng)');
        commandSpec.target = {
          latitude: validateLatitude(parseFiniteNumber(values.get('lat'), 'lat'), '--lat'),
          longitude: validateLongitude(parseFiniteNumber(values.get('lng'), 'lng'), '--lng'),
        };
      } else {
        commandSpec.target = undefined; // read current override from the page
      }
      commandSpec.intervalMs = intervalMs;
      commandSpec.durationMs = durationMs;
      commandSpec.jitterMeters = jitterMeters;
      commandSpec.accuracy = accuracy;
      break;
    }
    default:
      break;
  }

  return {
    help: false,
    command: commandSpec,
    dryRun: flags.has('dry-run'),
    keepAlive: flags.has('keep-alive'),
    launch: flags.has('launch'),
    cdp,
    match,
    profile: values.get('profile') ?? path.join(os.tmpdir(), 'ride-hailing-web-geo-profile'),
    url: values.get('url'),
    channel,
  };
}

function printHelp() {
  const text = `Usage: node e2e/web-geo.mjs <command> [options]

Inject a browser geolocation fix into an Expo web app page through the Chrome
DevTools Protocol (Edge/Chrome). No app or API changes; localhost/HTTPS is a
secure context, LAN-IP http is not.

Commands:
  list                              List open pages (URLs and titles)
  set --lat <deg> --lng <deg>       Pin a position (default accuracy 10 m)
  nudge --meters <m>                Move from the current/--from fix by meters
        [--bearing <deg>]           Compass bearing, 0 = north (default 0)
        [--from <lat,lng>]          Explicit base instead of reading the page
  move --from <lat,lng> --to <lat,lng>
       [--duration <ms|s>]          Travel time (default 5000 ms)
       [--steps <n>]                Interpolation steps (default 20)
  hold [--from <lat,lng> | --lat <deg> --lng <deg>]
       [--interval <ms|s>]          Refresh interval (default 3000 ms)
       [--duration <ms|s>]          Hold duration (default 30000 ms)
       [--jitter <m>]               Tiny refresh ring radius (default 1 m)
  (set/nudge/move/hold also accept --accuracy <m>)

Global options:
  --match <url-substring>             Select one page by URL substring, e.g.
                                      localhost:8092 (rider) or localhost:8091
                                      (driver). Required when multiple pages are
                                      open; ambiguous matches list the pages.
  --cdp <url>                         CDP endpoint (default http://127.0.0.1:9222)
  --port <n>                          Shorthand for http://127.0.0.1:<n>
  --dry-run                           Validate and print CDP actions, no browser
  --keep-alive                        Keep the CDP session attached after the
                                      command until Ctrl+C. CDP overrides are
                                      released when the CLI disconnects, so use
                                      this for interactive set/nudge/move tests
                                      (hold already stays for its duration).
  --launch                            Launch a Playwright persistent Edge/Chrome
                                      instead of attaching to a running one
        [--profile <dir>]             Persistent profile dir (launch only)
        [--url <url>]                 Open this URL in the launched browser
        [--channel msedge|chrome|chromium]  Browser channel (default msedge)

Examples:
  # Start Edge with remote debugging (one profile per role/window):
  msedge.exe --remote-debugging-port=9222 --user-data-dir=%TEMP%\\edge-geo

  node e2e/web-geo.mjs list
  node e2e/web-geo.mjs set --lat 40.7128 --lng -74.006 --match localhost:8092 --keep-alive
  node e2e/web-geo.mjs nudge --meters 80 --bearing 180 --match localhost:8091 --keep-alive
  node e2e/web-geo.mjs move --from 40.7168,-74.006 --to 40.7128,-74.006 --duration 5s --match localhost:8091
  node e2e/web-geo.mjs hold --from 40.7128,-74.006 --interval 3s --duration 30s --match localhost:8091
  node e2e/web-geo.mjs list --dry-run

Zero-script fallback: Edge/Chrome DevTools -> More tools -> Sensors -> Location
-> Other, set latitude/longitude once per window/tab (two windows or profiles
for rider + driver). See e2e/README.md for the full recipe.
`;
  console.log(text);
}

// ---------------------------------------------------------------------------
// Dry-run output
// ---------------------------------------------------------------------------

function printDryRun(options, spec) {
  if (options.launch) {
    const channel = options.channel === 'chromium' ? 'chromium' : options.channel;
    console.log(`[dry-run] launchPersistentContext channel=${channel} profile=${options.profile}${options.url ? ` url=${options.url}` : ''}`);
  } else {
    console.log(`[dry-run] connectOverCDP ${options.cdp}`);
  }

  if (spec.name === 'list') {
    console.log(`[dry-run] list open pages${options.match ? ` (filter --match ${JSON.stringify(options.match)})` : ''}`);
    return;
  }

  console.log(
    `[dry-run] select one page${options.match ? ` whose URL contains ${JSON.stringify(options.match)}` : ' (the only open page)'}; list pages and exit non-zero if ambiguous/none`,
  );

  const grantLine = 'grantPermissions(["geolocation"], { origin: <matched page origin> })';
  switch (spec.name) {
    case 'set': {
      console.log(`[dry-run] ${grantLine}`);
      console.log(
        `[dry-run] Emulation.setGeolocationOverride { latitude: ${spec.position.latitude}, longitude: ${spec.position.longitude}, accuracy: ${spec.accuracy} }`,
      );
      console.log('[dry-run] report current override via navigator.geolocation.getCurrentPosition');
      break;
    }
    case 'nudge': {
      console.log(`[dry-run] ${grantLine}`);
      if (spec.from) {
        const target = destinationPoint(spec.from, spec.meters, spec.bearingDeg);
        console.log(
          `[dry-run] Emulation.setGeolocationOverride { latitude: ${target.latitude}, longitude: ${target.longitude}, accuracy: ${spec.accuracy} } (offset ${spec.meters} m at ${spec.bearingDeg} deg from ${formatPosition(spec.from)})`,
        );
      } else {
        console.log('[dry-run] read current override from matched page via navigator.geolocation.getCurrentPosition');
        console.log(
          `[dry-run] Emulation.setGeolocationOverride { latitude: <current+${spec.meters} m at ${spec.bearingDeg} deg>, longitude: <...>, accuracy: ${spec.accuracy} }`,
        );
      }
      console.log('[dry-run] report current override via navigator.geolocation.getCurrentPosition');
      break;
    }
    case 'move': {
      console.log(`[dry-run] ${grantLine}`);
      console.log(
        `[dry-run] move ${formatPosition(spec.from)} -> ${formatPosition(spec.to)} in ${spec.durationMs} ms over ${spec.steps} steps (great-circle)`,
      );
      for (let step = 1; step <= spec.steps; step += 1) {
        const point = step === spec.steps
          ? spec.to
          : interpolateGreatCircle(spec.from, spec.to, step / spec.steps);
        console.log(
          `[dry-run]   Emulation.setGeolocationOverride step ${step}/${spec.steps} { latitude: ${point.latitude}, longitude: ${point.longitude}, accuracy: ${spec.accuracy} }`,
        );
      }
      console.log('[dry-run] report current override via navigator.geolocation.getCurrentPosition');
      break;
    }
    case 'hold': {
      console.log(`[dry-run] ${grantLine}`);
      if (spec.target) {
        console.log(
          `[dry-run] Emulation.setGeolocationOverride { latitude: ${spec.target.latitude}, longitude: ${spec.target.longitude}, accuracy: ${spec.accuracy} }`,
        );
      } else {
        console.log('[dry-run] read current override from matched page via navigator.geolocation.getCurrentPosition');
        console.log('[dry-run] Emulation.setGeolocationOverride { latitude: <current>, longitude: <current>, accuracy: ' + spec.accuracy + ' }');
      }
      console.log(
        `[dry-run] refresh every ${spec.intervalMs} ms for ${spec.durationMs} ms with ${spec.jitterMeters} m jitter`,
      );
      console.log('[dry-run] report current override via navigator.geolocation.getCurrentPosition');
      break;
    }
    default:
      break;
  }

  if (options.keepAlive) {
    console.log('[dry-run] keep CDP session attached until Ctrl+C (--keep-alive)');
  }
}

// ---------------------------------------------------------------------------
// Browser / page interaction
// ---------------------------------------------------------------------------

function describePages(pages) {
  return pages
    .map((page, index) => `  ${index + 1}. ${page.url()}`)
    .join('\n');
}

function selectPage(pages, match) {
  if (pages.length === 0) {
    fail('no open pages in the browser; open the rider (:8092) or driver (:8091) app first', 1);
  }
  if (!match) {
    if (pages.length === 1) return pages[0];
    fail(
      `multiple pages are open; pass --match <url-substring> to choose one:\n${describePages(pages)}`,
    );
  }
  const matched = pages.filter((page) => page.url().includes(match));
  if (matched.length === 0) {
    fail(`no page URL contains ${JSON.stringify(match)}; open pages:\n${describePages(pages)}`, 1);
  }
  if (matched.length > 1) {
    fail(
      `--match ${JSON.stringify(match)} is ambiguous (${matched.length} pages); refine it:\n${describePages(matched)}`,
    );
  }
  return matched[0];
}

function pageOrigin(page) {
  const url = page.url();
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    fail(`matched page has no valid URL (${JSON.stringify(url)})`, 1);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    fail(`matched page must be an http(s) origin for geolocation (got ${url})`, 1);
  }
  return { origin: parsed.origin, protocol: parsed.protocol, hostname: parsed.hostname };
}

function warnIfInsecure(info) {
  const local = info.hostname === 'localhost' || info.hostname === '127.0.0.1' || info.hostname === '[::1]' || info.hostname === '::1';
  if (info.protocol === 'http:' && !local) {
    console.error(
      `warning: ${info.origin} is not a secure context; geolocation needs localhost/127.0.0.1 or HTTPS (or Edge/Chrome --unsafely-treat-insecure-origin-as-secure=${info.origin}).`,
    );
  }
}

async function readCurrentOverride(page) {
  try {
    return await page.evaluate(() => new Promise((resolve) => {
      if (typeof navigator === 'undefined' || !navigator.geolocation) {
        resolve({ error: 'navigator.geolocation is unavailable' });
        return;
      }
      const timer = setTimeout(() => resolve({ error: 'timed out reading navigator.geolocation' }), 4000);
      navigator.geolocation.getCurrentPosition(
        (position) => {
          clearTimeout(timer);
          resolve({
            latitude: position.coords.latitude,
            longitude: position.coords.longitude,
            accuracy: position.coords.accuracy,
          });
        },
        (error) => {
          clearTimeout(timer);
          resolve({ error: error.message || `geolocation error code ${error.code}` });
        },
        { enableHighAccuracy: true, timeout: 3500, maximumAge: 0 },
      );
    }));
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

async function reportOverride(page, label = 'current override') {
  const current = await readCurrentOverride(page);
  if (current.error) {
    console.log(`${label}: unavailable (${current.error})`);
    return;
  }
  const accuracy = typeof current.accuracy === 'number' && Number.isFinite(current.accuracy)
    ? ` (accuracy ${current.accuracy} m)`
    : '';
  console.log(
    `${label}: ${current.latitude.toFixed(6)}, ${current.longitude.toFixed(6)}${accuracy}`,
  );
}

async function applyOverride(session, position, accuracy) {
  await session.send('Emulation.setGeolocationOverride', {
    latitude: position.latitude,
    longitude: position.longitude,
    accuracy,
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
}

function waitForInterrupt() {
  return new Promise((resolve) => {
    const done = () => {
      process.off('SIGINT', done);
      process.off('SIGTERM', done);
      resolve();
    };
    process.once('SIGINT', done);
    process.once('SIGTERM', done);
  });
}

async function listPages(pages, match) {
  if (pages.length === 0) {
    console.log('(no open pages)');
    return;
  }
  console.log(`Pages (${pages.length})${match ? ` — match filter ${JSON.stringify(match)}` : ''}:`);
  for (const [index, page] of pages.entries()) {
    let title = '';
    try {
      title = await page.title();
    } catch {
      title = '';
    }
    const marker = match && page.url().includes(match) ? '  [match]' : '';
    console.log(`  ${index + 1}. ${page.url()}${title ? ` — ${title}` : ''}${marker}`);
  }
}

async function withPages(options, fn) {
  if (options.launch) {
    let context;
    try {
      context = await chromium.launchPersistentContext(options.profile, {
        channel: options.channel === 'chromium' ? undefined : options.channel,
        headless: false,
        viewport: null,
        args: ['--no-first-run', '--no-default-browser-check'],
      });
    } catch (error) {
      fail(
        `could not launch persistent browser (channel ${options.channel}): ${error instanceof Error ? error.message : String(error)}`,
        1,
      );
    }
    try {
      if (options.url) {
        const blank = context.pages().find((page) => page.url() === 'about:blank');
        const target = blank ?? await context.newPage();
        await target.goto(options.url, { waitUntil: 'domcontentloaded' });
      } else if (context.pages().length === 0) {
        await context.newPage();
      }
      return await fn(context.pages());
    } finally {
      await context.close().catch(() => undefined);
    }
  }

  let browser;
  try {
    browser = await chromium.connectOverCDP(options.cdp);
  } catch (error) {
    fail(
      `could not connect to CDP at ${options.cdp}: ${error instanceof Error ? error.message : String(error)}\nStart Edge/Chrome with --remote-debugging-port=9222 (see e2e/README.md).`,
      1,
    );
  }
  try {
    const pages = browser.contexts().flatMap((context) => context.pages());
    return await fn(pages);
  } finally {
    // Disconnects this CDP client; does not close the user's browser.
    await browser.close().catch(() => undefined);
  }
}

async function runCommand(options, spec) {
  await withPages(options, async (pages) => {
    if (spec.name === 'list') {
      await listPages(pages, options.match);
      return;
    }
    const page = selectPage(pages, options.match);
    const originInfo = pageOrigin(page);
    warnIfInsecure(originInfo);
    const context = page.context();
    await context.grantPermissions(['geolocation'], { origin: originInfo.origin });
    const session = await context.newCDPSession(page);
    try {
      switch (spec.name) {
        case 'set': {
          await applyOverride(session, spec.position, spec.accuracy);
          console.log(
            `set ${formatPosition(spec.position)} (accuracy ${spec.accuracy} m) on ${page.url()}`,
          );
          await reportOverride(page);
          break;
        }
        case 'nudge': {
          let base = spec.from;
          if (!base) {
            const current = await readCurrentOverride(page);
            if (current.error) {
              fail(
                `nudge could not read the page's current position (${current.error}); pass --from lat,lng`,
                1,
              );
            }
            base = { latitude: current.latitude, longitude: current.longitude };
          }
          const target = destinationPoint(base, spec.meters, spec.bearingDeg);
          await applyOverride(session, target, spec.accuracy);
          console.log(
            `nudge ${spec.meters} m at ${spec.bearingDeg} deg from ${formatPosition(base)} -> ${formatPosition(target)} on ${page.url()}`,
          );
          await reportOverride(page);
          break;
        }
        case 'move': {
          if (spec.durationMs === 0) {
            await applyOverride(session, spec.to, spec.accuracy);
            console.log(`move ${formatPosition(spec.from)} -> ${formatPosition(spec.to)} (immediate) on ${page.url()}`);
          } else {
            const stepDelay = spec.durationMs / spec.steps;
            console.log(
              `move ${formatPosition(spec.from)} -> ${formatPosition(spec.to)} in ${spec.durationMs} ms over ${spec.steps} steps on ${page.url()}`,
            );
            for (let step = 1; step <= spec.steps; step += 1) {
              await sleep(stepDelay);
              const point = step === spec.steps
                ? spec.to
                : interpolateGreatCircle(spec.from, spec.to, step / spec.steps);
              await applyOverride(session, point, spec.accuracy);
              console.log(`  step ${step}/${spec.steps} -> ${formatPosition(point)}`);
            }
          }
          await reportOverride(page);
          break;
        }
        case 'hold': {
          let target = spec.target;
          if (!target) {
            const current = await readCurrentOverride(page);
            if (current.error) {
              fail(
                `hold could not read the page's current position (${current.error}); pass --from lat,lng or --lat/--lng`,
                1,
              );
            }
            target = { latitude: current.latitude, longitude: current.longitude };
          }
          await applyOverride(session, target, spec.accuracy);
          console.log(
            `hold ${formatPosition(target)} every ${spec.intervalMs} ms for ${spec.durationMs} ms on ${page.url()}`,
          );
          await reportOverride(page);
          const startedAt = Date.now();
          let tick = 0;
          for (;;) {
            const remaining = spec.durationMs - (Date.now() - startedAt);
            if (remaining <= 0) break;
            await sleep(Math.min(spec.intervalMs, remaining));
            if (Date.now() - startedAt >= spec.durationMs) break;
            tick += 1;
            const refresh = spec.jitterMeters === 0
              ? target
              : destinationPoint(target, spec.jitterMeters, (tick * 120) % 360);
            await applyOverride(session, refresh, spec.accuracy);
            console.log(`  refresh ${tick} -> ${formatPosition(refresh)}`);
          }
          await reportOverride(page);
          break;
        }
        default:
          break;
      }

      if (options.keepAlive) {
        console.log('keeping CDP session attached; press Ctrl+C to release the override.');
        await waitForInterrupt();
      } else if (spec.name !== 'list') {
        console.log(
          'note: CDP overrides are released when this CLI disconnects; pass --keep-alive to keep it active.',
        );
      }
    } finally {
      try {
        await session.send('Emulation.clearGeolocationOverride');
      } catch {
        // Older protocol clients may not expose clear; detaching releases it too.
      }
      await session.detach().catch(() => undefined);
    }
  });
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    printHelp();
    return;
  }
  if (options.dryRun) {
    printDryRun(options, options.command);
    return;
  }
  await runCommand(options, options.command);
}

try {
  await main();
} catch (error) {
  if (error instanceof CliError) {
    console.error(`web-geo: ${error.message}`);
    if (error.exitCode === 2) {
      console.error('Run "node e2e/web-geo.mjs --help" for usage.');
    }
    process.exitCode = error.exitCode;
  } else {
    console.error(`web-geo: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
