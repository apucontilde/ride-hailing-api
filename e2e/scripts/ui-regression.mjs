/**
 * UI regression sweep — the "agentic check" that runs after the live e2e suite.
 *
 * `ui-check.mjs` answers "what does this one screen look like?". This script
 * answers "did anything move?" for a whole app in one bounded read. It runs
 * each live story against an app that is already served (the e2e suite's
 * http-server, or a developer's own build) and reduces every digest to one
 * line. A screenshot is only opened when the digest shows a change, an error or
 * a layout issue — that is the whole token-efficiency argument: nine stories
 * cost nine lines, not nine images.
 *
 * Usage:
 *   node e2e/scripts/ui-regression.mjs --app rider
 *   node e2e/scripts/ui-regression.mjs --app driver --base-url http://127.0.0.1:8091
 *   node e2e/scripts/ui-regression.mjs --app rider --fail-on-change
 *
 * Exit 0 when every story rendered cleanly; 1 when a story failed or, with
 * --fail-on-change, when a screen's digest differs from its stored baseline.
 */

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const E2E_DIR = resolve(HERE, '..');
const REPO_ROOT = resolve(E2E_DIR, '..');
const STORY_DIR = join(E2E_DIR, 'ui-stories');
const BASELINE_DIR = join(REPO_ROOT, '.tmp', 'ui', 'baselines');
const OUT_DIR = join(REPO_ROOT, '.tmp', 'ui');

// The live stories. Each one registers its own user against the real API, so
// they are listed explicitly rather than globbed: a new story must be added
// here on purpose, because a sweep that silently grows is a sweep that silently
// slows down.
// Location search, driver matching and the active ride need a real booking (or
// a real places provider), so the live sweep leaves them to the ride-offer
// spec. The mocked suite covers their layout without an API.
const LIVE_STORIES = {
  rider: ['rider-home', 'rider-history', 'rider-profile'],
  driver: ['driver-home', 'driver-profile', 'driver-earnings'],
};

// One registration per sweep instead of one per story. Registering three times
// in a row trips the API's register throttle (RATE_LIMIT_REGISTER, default 5 per
// 60 s), which shows up as "too many requests" on the third screen. A single
// token seeded into every story removes that failure mode entirely.
const DEFAULT_API_BASE = process.env.E2E_API_BASE_URL ?? 'http://127.0.0.1:8080';
const TOKEN_TTL_MS = 15 * 60_000;

const tokenCache = new Map();

function apiFetch(apiBase, path, init) {
  const url = `${apiBase.replace(/\/$/, '')}${path}`;
  return fetch(url, init).then(async (res) => {
    const body = await res.text();
    let json = null;
    try {
      json = body ? JSON.parse(body) : null;
    } catch {
      json = null;
    }
    if (!res.ok) {
      const detail = json?.message ?? json?.error ?? body.slice(0, 120);
      throw new Error(`${init?.method ?? 'GET'} ${path} → ${res.status} ${detail}`);
    }
    return json;
  });
}

async function getToken(app, apiBase) {
  const cached = tokenCache.get(app);
  if (cached && Date.now() - cached.at < TOKEN_TTL_MS) return cached.token;

  const stamp = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
  const email = `ui.sweep.${stamp}@test.com`;
  const phone = `+1${stamp.slice(-10)}`;
  const password = 'Test1234!';
  const json = { 'content-type': 'application/json' };

  await apiFetch(apiBase, '/api/v1/auth/register', {
    method: 'POST',
    headers: json,
    body: JSON.stringify({ email, phone, password }),
  });
  const login = () =>
    apiFetch(apiBase, '/api/v1/auth/login', {
      method: 'POST',
      headers: json,
      body: JSON.stringify({ email, password }),
    });

  const first = await login();
  let token = first?.access_token;
  if (!token) throw new Error('login returned no access_token');

  if (app === 'driver') {
    // `/auth/register` creates a rider; `/driver/register` promotes the same
    // user to a driver so `/driver/me` succeeds on cold start.
    await apiFetch(apiBase, '/api/v1/driver/register', {
      method: 'POST',
      headers: { ...json, authorization: `Bearer ${token}` },
      body: JSON.stringify({}),
    });
    // The promotion does not change the already-issued JWT's role claim, so the
    // app would get 403 from `/driver/me` and bounce to login. Re-issue.
    const promoted = await login();
    token = promoted?.access_token ?? token;
  }

  tokenCache.set(app, { token, at: Date.now() });
  return token;
}

const DEFAULT_BASE = {
  rider: process.env.RIDER_URL ?? 'http://127.0.0.1:8092',
  driver: process.env.DRIVER_URL ?? 'http://127.0.0.1:8091',
};

function parseArgs(argv) {
  const args = {
    app: 'rider',
    baseUrl: null,
    apiBase: null,
    stories: null,
    failOnChange: false,
    updateBaseline: false,
    json: false,
    shot: true,
    timeout: 120_000,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--app') args.app = argv[++i];
    else if (a === '--base-url') args.baseUrl = argv[++i];
    else if (a === '--api-base') args.apiBase = argv[++i];
    else if (a === '--stories') args.stories = argv[++i].split(',').map((s) => s.trim()).filter(Boolean);
    else if (a === '--fail-on-change') args.failOnChange = true;
    else if (a === '--update-baseline') args.updateBaseline = true;
    else if (a === '--json') args.json = true;
    else if (a === '--no-shot') args.shot = false;
    else if (a === '--timeout') args.timeout = Number(argv[++i]);
    else if (a === '-h' || a === '--help') {
      console.log('usage: ui-regression.mjs --app <rider|driver> [--base-url <url>] [--stories a,b] [--fail-on-change] [--update-baseline] [--json] [--no-shot]');
      process.exit(0);
    } else {
      console.error(`unknown argument: ${a}`);
      process.exit(2);
    }
  }
  return args;
}

const args = parseArgs(process.argv.slice(2));
const baseUrl = args.baseUrl ?? DEFAULT_BASE[args.app] ?? DEFAULT_BASE.rider;
const stories = args.stories ?? LIVE_STORIES[args.app] ?? [];

if (!stories.length) {
  console.error(`no live stories registered for app "${args.app}"`);
  process.exit(2);
}

const runId = `${Date.now()}`;
const summary = {
  app: args.app,
  baseUrl,
  runId,
  total: stories.length,
  failed: 0,
  changed: 0,
  stories: [],
};

// A story may still register on its own (when no token could be obtained), so a
// throttle is a test-data problem, not a UI regression: retry once after a pause
// before reporting it as failed.
const THROTTLE = /too many requests|429/i;

const apiBase = args.apiBase ?? DEFAULT_API_BASE;
let token = null;
try {
  token = await getToken(args.app, apiBase);
} catch (err) {
  // A token is an optimisation: if the API's auth endpoints are unreachable or
  // throttled, fall back to per-story registration exactly as before.
  console.error(`token seed skipped: ${String(err.message ?? err).slice(0, 160)}`);
}

function runStory(story, out) {
  const argv = ['scripts/ui-check.mjs', '--story', story, '--live', '--base-url', baseUrl, '--json'];
  if (token) argv.push('--token', token);
  if (args.shot) argv.push('--out', out);
  else argv.push('--no-shot');

  try {
    const stdout = execFileSync(process.execPath, argv, {
      cwd: E2E_DIR,
      encoding: 'utf8',
      timeout: args.timeout,
      maxBuffer: 8 * 1024 * 1024,
    });
    return { digest: JSON.parse(stdout), failure: null };
  } catch (err) {
    // ui-check prints the digest before exiting non-zero; keep it as evidence.
    const stdout = String(err.stdout ?? '');
    let digest = null;
    try {
      digest = JSON.parse(stdout);
    } catch {
      digest = null;
    }
    return { digest, failure: digest?.failure ?? String(err.message ?? err).slice(0, 200) };
  }
}

for (const story of stories) {
  const out = join(OUT_DIR, `regression-${story}-${runId}.png`);
  let { digest, failure } = runStory(story, out);
  // The throttle surfaces as an on-screen "too many requests" message, so the
  // failure string alone ("waitForFunction: Timeout") does not identify it.
  const throttled = () =>
    THROTTLE.test(failure ?? '') ||
    (digest?.texts ?? []).some((t) => THROTTLE.test(String(t)));
  if (throttled()) {
    const pause = Number(process.env.UI_RETRY_PAUSE_MS ?? 5000);
    await new Promise((r) => setTimeout(r, pause));
    ({ digest, failure } = runStory(story, out));
    if (!failure) failure = null;
  }

  const entry = {
    story,
    ok: !failure,
    nodes: digest?.nodes ?? 0,
    errors: digest?.errors?.length ?? 0,
    issues: digest?.issues?.length ?? 0,
    texts: digest?.texts?.slice(0, 8) ?? [],
    failure: failure ?? undefined,
    shot: args.shot ? out : undefined,
  };

  if (args.failOnChange || args.updateBaseline) {
    const baselineFile = join(BASELINE_DIR, `${story}.json`);
    const next = {
      texts: digest?.texts ?? [],
      buttons: digest?.buttons ?? [],
      issues: digest?.issues ?? [],
      errors: digest?.errors ?? [],
    };
    const before = existsSync(baselineFile) ? JSON.parse(readFileSync(baselineFile, 'utf8')) : null;
    const changed = before !== null && JSON.stringify(before) !== JSON.stringify(next);
    entry.changed = changed;
    if (changed) summary.changed += 1;
    if (args.updateBaseline || before === null) {
      await mkdir(BASELINE_DIR, { recursive: true });
      await writeFile(baselineFile, JSON.stringify(next, null, 2));
      entry.baseline = 'written';
    } else if (changed) {
      entry.baseline = 'changed';
    }
  }

  if (!entry.ok || entry.errors > 0 || entry.issues > 0) summary.failed += 1;
  summary.stories.push(entry);
}

summary.ok = summary.failed === 0 && (!args.failOnChange || summary.changed === 0);

if (args.json) {
  console.log(JSON.stringify(summary, null, 2));
} else {
  console.log(`=== ui-regression: ${summary.app} @ ${summary.baseUrl} ===`);
  console.log(`stories: ${summary.total}  failed: ${summary.failed}  changed: ${summary.changed}`);
  for (const s of summary.stories) {
    const flags = [s.ok ? 'ok' : 'FAIL', s.errors ? `${s.errors} errors` : '', s.issues ? `${s.issues} issues` : '', s.changed ? 'changed' : '']
      .filter(Boolean)
      .join(' · ');
    console.log(`  ${s.story}: ${flags}`);
    if (s.failure) console.log(`    ${s.failure.split('\n')[0]}`);
    if (s.texts.length) console.log(`    texts: ${s.texts.map((t) => JSON.stringify(t)).join(', ')}`);
  }
  const changed = summary.stories.filter((s) => s.changed);
  if (changed.length) {
    console.log('changed screens (open only these):');
    for (const s of changed) console.log(`  ${s.story}: ${s.shot ?? '(no shot)'}`);
  }
}

process.exit(summary.ok ? 0 : 1);
