/**
 * One-shot UI verification for the UI-planning agents.
 *
 * The e2e suite proves *behaviour* end to end. This script exists for the other
 * question an agent asks when reviewing a UI claim: "what does the screen
 * actually look like right now?". It drives a real Flutter web build in Edge,
 * runs a named story, prints a compact text digest of the semantics tree and
 * writes exactly one screenshot. The agent reads that PNG — a screenshot is the
 * only evidence that a widget rendered.
 *
 * Why a script and not a Playwright spec: a spec's cost is its assertions and
 * its failure output. The agents need a bounded, repeatable read with a stable
 * token footprint, and they must not have to write app code to get one.
 *
 * Usage:
 *   node e2e/scripts/ui-check.mjs --story rider-home
 *   node e2e/scripts/ui-check.mjs --story driver-earnings --build
 *   node e2e/scripts/ui-check.mjs --list
 *
 * Output: a digest + `shot: <path>`. Pass --json for the digest as JSON.
 * `--baseline <png>` prints `unchanged`/`changed` and saves the new PNG beside
 * it, so a repeat check costs no image tokens unless something moved.
 *
 * Assumes the API is already running on 8080 (the web build's default
 * API_BASE_URL). It serves the app's build/web itself on a free port.
 */

import { chromium } from '@playwright/test';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { copyFile, mkdir, readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const E2E_DIR = resolve(HERE, '..');
const REPO_ROOT = resolve(E2E_DIR, '..');
const STORY_DIR = join(E2E_DIR, 'ui-stories');
const OUT_DIR = join(REPO_ROOT, '.tmp', 'ui');

const VIEWPORT = { width: 1280, height: 1000 };
const PASSWORD = 'SecurePass1';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.wasm': 'application/wasm',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ico': 'image/x-icon',
};

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

function usage() {
  console.log(`Usage: node e2e/scripts/ui-check.mjs --story <name|path> [options]

Options:
  --story <name|path>   story from e2e/ui-stories/ (or a .json path)   [required]
  --build               build the app's web target first (slow, ~90s)
  --mock                stub the API + WebSocket + map tiles from e2e/ui-stories/fixtures/
  --live                hit a real running app + API instead of a local build
                        (default base URL per app; override with --base-url or UI_BASE_URL)
  --base-url <url>      base URL for --live (default rider :8092 / driver :8091)
  --token <jwt>         seed a real access token and skip the base story's
                        registration steps (the live sweep registers once)
  --headed              show the browser window
  --json                print the digest as JSON instead of text
  --no-shot             skip the screenshot (text digest only)
  --out <path>          screenshot path (default .tmp/ui/<story>-<run>.png)
  --baseline <png>      compare against a baseline; prints unchanged/changed
  --fail-on-issues      exit 1 when errors or off-screen/zero-size nodes exist
  --list                list stories and exit
  --timeout <ms>        per-wait timeout (default 20000)`);
}

function parseArgs(argv) {
  const args = { story: null, build: false, mock: false, live: false, baseUrl: null, token: null, headed: false, json: false, shot: true, failOnIssues: false, list: false, timeout: 20_000 };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--story') args.story = argv[++i];
    else if (a === '--build') args.build = true;
    else if (a === '--mock') args.mock = true;
    else if (a === '--live') args.live = true;
    else if (a === '--base-url') args.baseUrl = argv[++i];
    else if (a === '--token') args.token = argv[++i];
    else if (a === '--headed') args.headed = true;
    else if (a === '--json') args.json = true;
    else if (a === '--no-shot') args.shot = false;
    else if (a === '--out') args.out = argv[++i];
    else if (a === '--baseline') args.baseline = argv[++i];
    else if (a === '--fail-on-issues') args.failOnIssues = true;
    else if (a === '--list') args.list = true;
    else if (a === '--timeout') args.timeout = Number(argv[++i]);
    else if (a === '-h' || a === '--help') { usage(); process.exit(0); }
    else { console.error(`unknown argument: ${a}`); usage(); process.exit(2); }
  }
  return args;
}

// ---------------------------------------------------------------------------
// Stories
// ---------------------------------------------------------------------------

function storyPath(nameOrPath) {
  if (nameOrPath.endsWith('.json') || nameOrPath.includes('/') || nameOrPath.includes('\\')) {
    return resolve(process.cwd(), nameOrPath);
  }
  return join(STORY_DIR, `${nameOrPath}.json`);
}

function listStories() {
  if (!existsSync(STORY_DIR)) {
    console.log('no stories directory');
    return;
  }
  for (const f of readdirSync(STORY_DIR).filter((f) => f.endsWith('.json')).sort()) {
    const story = JSON.parse(readFileSync(join(STORY_DIR, f), 'utf8'));
    console.log(`${f.replace(/\.json$/, '')} — ${story.description ?? story.app ?? ''}`);
  }
}

// Replace {{email}}, {{phone}}, {{password}}, {{run}} so every run registers a
// fresh identity (the real API rejects duplicate emails).
function substitute(value, vars) {
  return String(value).replace(/\{\{(\w+)\}\}/g, (_, key) => vars[key] ?? '');
}

function storyVars() {
  const run = `${Date.now()}-${Math.floor(Math.random() * 1000)}`;
  const digits = String(Date.now()).slice(-10);
  return {
    run,
    email: `ui.check.${run}@test.com`,
    phone: `+1${digits}`,
    password: PASSWORD,
  };
}

// ---------------------------------------------------------------------------
// Static server for build/web
// ---------------------------------------------------------------------------

function startStaticServer(root) {
  return new Promise((resolvePromise, reject) => {
    const server = createServer(async (req, res) => {
      try {
        const url = new URL(req.url ?? '/', 'http://localhost');
        let path = decodeURIComponent(url.pathname);
        if (path === '/' || path === '') path = '/index.html';
        const file = resolve(root, `.${path}`);
        if (!file.startsWith(resolve(root))) {
          res.writeHead(403);
          res.end();
          return;
        }
        let body;
        try {
          body = await readFile(file);
        } catch {
          // SPA fallback: unknown paths still boot the app.
          body = await readFile(join(root, 'index.html'));
        }
        res.writeHead(200, {
          'Content-Type': MIME[extname(file)] ?? 'application/octet-stream',
          'Cache-Control': 'no-cache',
        });
        res.end(body);
      } catch (err) {
        res.writeHead(500);
        res.end(String(err));
      }
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => resolvePromise(server));
  });
}

// ---------------------------------------------------------------------------
// Semantics helpers (same selectors as e2e/helpers.ts, inlined so this script
// stays a standalone .mjs with no TS toolchain)
// ---------------------------------------------------------------------------

const LEAF = 'flt-semantics:not(:has(flt-semantics))';

// A Flutter `AppBar` that has a `leading` widget merges its title text into the
// header node whose only *leaf* child is the leading button. The title then
// lives in the header's own text nodes, invisible to a leaf-only selector:
//
//   { leaf: false, text: "BackDrive With Us" }   <- header, owns "Drive With Us"
//   { leaf: true,  text: "Back" }                <- leading button only
//
// Reading each node's *own* text (its direct text nodes, excluding children)
// recovers the title without also matching ancestor concatenations — which
// would make every assertion trivially true against the root node.

async function tapText(page, text, role, timeout) {
  const selector = role ? `flt-semantics[role="${role}"]:not(:has(flt-semantics))` : LEAF;
  const loc = page.locator(selector).filter({ hasText: text }).first();
  await loc.waitFor({ state: 'visible', timeout });
  const box = await loc.boundingBox();
  if (!box) throw new Error(`semantics node "${text}" has no bounding box`);
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
}

async function waitForText(page, text, timeout) {
  // Leaf nodes still win (they are the clickable/textual targets), but a merged
  // header whose own text carries the title must count too.
  await page.waitForFunction(
    ({ needle }) => {
      // A node's own text = its textContent minus every nested semantics child.
      // The title may sit in a non-semantics wrapper, so filtering direct text
      // nodes is not enough; subtracting children's text is.
      const ownText = (el) => {
        let t = el.textContent ?? '';
        for (const child of el.querySelectorAll('flt-semantics')) {
          t = t.replace(child.textContent ?? '', '');
        }
        return t.trim();
      };
      return [...document.querySelectorAll('flt-semantics')].some((el) =>
        ownText(el).includes(needle),
      );
    },
    { needle: text },
    { timeout },
  );
}

async function fillField(page, label, value, timeout) {
  let last = '';
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    // A Flutter TextField exposes its decoration's hintText as the DOM
    // placeholder when there is no labelText (the location-search AppBar field
    // does this), so match either.
    const input = page
      .locator(
        `input[aria-label^="${label}"], textarea[aria-label^="${label}"], ` +
          `input[placeholder^="${label}"], textarea[placeholder^="${label}"]`,
      )
      .first();
    await input.waitFor({ state: 'visible', timeout });
    await input.click();
    await input.fill(value);
    // Flutter's EditableText mirrors the DOM input and can rebuild it a frame
    // after the input event. An immediate read sees the value the app is about
    // to discard, so settle one frame first and verify what survived.
    await page.waitForTimeout(120);
    last = await input.inputValue();
    if (last === value) return;
    await page.waitForTimeout(250);
  }
  throw new Error(`could not fill "${label}" with "${value}" (last: "${last}")`);
}

async function collectDigest(page, storyName, url, errors) {
  const raw = await page.evaluate(() => {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    // A node's *own* text = its textContent minus every nested semantics child.
    // This is what makes an AppBar title visible when the header also contains
    // the leading button as a leaf child (see waitForText's note).
    const ownText = (el) => {
      let t = el.textContent ?? '';
      for (const child of el.querySelectorAll('flt-semantics')) {
        t = t.replace(child.textContent ?? '', '');
      }
      return t.trim();
    };
    const nodes = [...document.querySelectorAll('flt-semantics')];
    return nodes
      .map((el) => {
        const r = el.getBoundingClientRect();
        const leaf = !el.querySelector('flt-semantics');
        const text = leaf ? (el.textContent ?? '').trim() : ownText(el);
        const label = el.getAttribute('aria-label') ?? '';
        const tag = el.tagName.toLowerCase();
        return {
          tag,
          leaf,
          role: el.getAttribute('role') ?? '',
          text,
          label,
          x: Math.round(r.x),
          y: Math.round(r.y),
          w: Math.round(r.width),
          h: Math.round(r.height),
          checked: el.getAttribute('aria-checked') ?? '',
          offscreen:
            r.width > 0 && r.height > 0 &&
            (r.x < -1 || r.y < -1 || r.x + r.width > vw + 1 || r.y + r.height > vh + 1),
          zero: r.width <= 0 || r.height <= 0,
        };
      })
      .filter((n) => n.text || n.label || n.role);
  });

  const texts = [...new Set(raw.map((n) => n.text).filter(Boolean))].slice(0, 100);
  const buttons = raw.filter((n) => n.role === 'button').map((n) => n.text || n.label).filter(Boolean);
  // Text fields are real <input> elements *inside* the semantics nodes, not
  // semantics nodes themselves, so query them directly.
  const inputs = await page.evaluate(() =>
    [...document.querySelectorAll('input, textarea')]
      .map((el) => {
        const r = el.getBoundingClientRect();
        return {
          tag: el.tagName.toLowerCase(),
          label: el.getAttribute('aria-label') ?? '',
          placeholder: el.getAttribute('placeholder') ?? '',
          value: 'value' in el ? String(el.value).slice(0, 60) : '',
          w: Math.round(r.width),
          h: Math.round(r.height),
        };
      })
      .filter((i) => i.label || i.placeholder),
  );
  const issues = [];
  for (const n of raw) {
    if (n.zero && (n.text || n.label)) {
      issues.push(`zero-size: ${JSON.stringify(n.text || n.label)} [${n.role || n.tag}]`);
    }
    if (n.offscreen) {
      issues.push(
        `off-screen: ${JSON.stringify(n.text || n.label)} at ${n.x},${n.y} ${n.w}x${n.h}`,
      );
    }
  }

  return {
    story: storyName,
    url,
    title: await page.title(),
    viewport: { width: await page.evaluate(() => window.innerWidth), height: await page.evaluate(() => window.innerHeight) },
    nodes: raw.length,
    errors,
    issues,
    texts,
    buttons,
    inputs,
    scroll: await page.evaluate(() => ({ x: window.scrollX, y: window.scrollY })),
  };
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

const args = parseArgs(process.argv.slice(2));
if (args.list) {
  listStories();
  process.exit(0);
}
if (!args.story) {
  usage();
  process.exit(2);
}

const storyFile = storyPath(args.story);
if (!existsSync(storyFile)) {
  console.error(`story not found: ${storyFile}`);
  process.exit(2);
}
function loadStory(file, seen = new Set()) {
  if (seen.has(file)) throw new Error(`story extends cycle at ${file}`);
  seen.add(file);
  const story = JSON.parse(readFileSync(file, 'utf8'));
  if (!story.extends) return story;
  const base = loadStory(storyPath(story.extends), seen);
  const baseSteps = base.steps ?? [];
  const childSteps = story.steps ?? [];
  return {
    ...base,
    ...story,
    // Steps accumulate (the base registers the user, the child navigates), but
    // expectations do NOT: a child that navigated away from the base's screen
    // cannot satisfy the base's "Where to?" assertion. A child that omits
    // `expect` still inherits the base's.
    steps: [...baseSteps, ...childSteps],
    // Kept separate so `--token` can skip the base's registration steps while
    // still running the child's navigation.
    baseSteps,
    childSteps,
    expect: story.expect ?? base.expect ?? [],
  };
}

function loadFixture(name) {
  const dir = join(STORY_DIR, 'fixtures');
  const read = (file) => (existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {});
  return { ...read(join(dir, '_default.json')), ...read(join(dir, `${name}.json`)) };
}

const story = loadStory(storyFile);
const appKey = story.app ?? 'rider';
const app = appKey.endsWith('_app') ? appKey : `${appKey}_app`;
const appDir = join(REPO_ROOT, app);
const buildDir = join(appDir, 'build', 'web');

// --live runs against an app someone else already built and served (the e2e
// suite's http-server, or a developer's own build), so it never builds here.
if (!args.live && (args.build || !existsSync(join(buildDir, 'index.html')))) {
  if (!args.build && !existsSync(join(buildDir, 'index.html'))) {
    console.error(
      `no web build at ${buildDir}\n` +
        `run with --build (or \`flutter build web --release\` in ${appDir}) first.`,
    );
    process.exit(2);
  }
  console.log(`building ${app} web (this takes ~90s)...`);
  const { spawnSync } = await import('node:child_process');
  const isWindows = process.platform === 'win32';
  const res = spawnSync(
    isWindows ? 'cmd.exe' : 'flutter',
    isWindows ? ['/c', 'flutter.bat', 'build', 'web', '--release'] : ['build', 'web', '--release'],
    { cwd: appDir, stdio: 'inherit', shell: isWindows },
  );
  if (res.status !== 0) {
    console.error(`${app} build failed (status ${res.status})`);
    process.exit(res.status ?? 1);
  }
}

const vars = storyVars();
const errors = [];
const runId = vars.run.replace(/[^a-zA-Z0-9]/g, '');
const outFile = args.out ? resolve(process.cwd(), args.out) : join(OUT_DIR, `${story.name ?? 'ui'}-${runId}.png`);

// --live trusts an app + API that are already up (the e2e suite's servers).
// Anything else serves the local build/web on a free port, which is what the
// --mock suite uses so it needs no API at all.
function defaultBaseFor(key) {
  if (key === 'driver') return process.env.DRIVER_URL ?? 'http://127.0.0.1:8091';
  return process.env.RIDER_URL ?? 'http://127.0.0.1:8092';
}

let server = null;
let baseUrl;
if (args.live) {
  baseUrl = args.baseUrl ?? story.url ?? process.env.UI_BASE_URL ?? defaultBaseFor(appKey);
} else {
  server = await startStaticServer(buildDir);
  baseUrl = story.url ?? `http://127.0.0.1:${server.address().port}`;
}
const target = `${baseUrl}${story.path ?? '/'}${(story.path ?? '/').includes('?') ? '&' : '?'}e2e=1`;

const browser = await chromium.launch({ channel: 'msedge', headless: !args.headed });
const context = await browser.newContext({
  viewport: story.viewport ?? VIEWPORT,
  permissions: ['geolocation'],
  geolocation: story.geolocation ?? { latitude: 40.7128, longitude: -74.006 },
  locale: 'en-US',
});
const page = await context.newPage();
if (args.mock || args.token) {
  // Boot authenticated: AuthStorage reads `access_token` from localStorage on
  // web (shared/lib/src/auth/auth_key_value_store_web.dart:20). `--mock` seeds a
  // fake token (the API is stubbed); `--token` seeds a *real* one so a live run
  // can skip the registration flow entirely.
  const access = args.token ?? 'mock-access-token';
  const refresh = args.token ?? 'mock-refresh-token';
  await context.addInitScript(
    ({ a, r }) => {
      try {
        window.localStorage.setItem('access_token', a);
        window.localStorage.setItem('refresh_token', r);
      } catch {
        // localStorage can be unavailable in some contexts; the app degrades to
        // an in-memory session, so this is best-effort.
      }
    },
    { a: access, r: refresh },
  );
}

if (args.mock) {
  // Fixtures are keyed "METHOD /path" and merged over _default.json. Any
  // unmatched API call answers {} 200 so a screen never hangs on a missing
  // endpoint; fixtures supply the real shapes where the screen needs them.
  const fixture = loadFixture(story.name ?? args.story);
  await page.route('**/api/v1/**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const key = `${request.method()} ${url.pathname}`;
    const data = fixture[key] ?? fixture['*'] ?? {};
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(data),
    });
  });

}

// Map tiles are third-party in both modes; a 1x1 PNG keeps the canvas happy and
// removes a tile outage from the digest. The digest is evidence about *our* UI,
// so a CDN problem must not read as a regression.
const pixel = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);
await page.route('**://tile.openstreetmap.org/**', (route) =>
  route.fulfill({ status: 200, contentType: 'image/png', body: pixel }),
);

// A live run must exercise the real socket; only --mock needs the stub (the app
// retries every 5 s and the retry loop would flood the digest with errors).
if (args.mock) {
  await page.routeWebSocket('**/ws**', (ws) => {
    ws.onMessage(() => {});
  });
}
page.on('pageerror', (e) => errors.push(`pageerror: ${e.message.slice(0, 300)}`));
page.on('console', (m) => {
  if (m.type() === 'error') errors.push(`console: ${m.text().slice(0, 300)}`);
});

let shotFile = null;
let failed = false;
let digest = null;
try {
  await page.goto(target, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('flutter-view', { state: 'attached', timeout: 60_000 });
  await page.waitForSelector('flt-semantics', { state: 'attached', timeout: 60_000 });

  // With a seeded token the app boots already signed in, so the base story's
  // registration steps would target buttons that are not on screen. Run only
  // the child's navigation steps.
  const steps = args.token ? (story.childSteps ?? story.steps ?? []) : (story.steps ?? []);
  for (const step of steps) {
    const timeout = step.timeout ?? args.timeout;
    switch (step.type) {
      case 'tap':
        await tapText(page, substitute(step.text, vars), step.role, timeout);
        break;
      case 'fill':
        await fillField(page, substitute(step.label, vars), substitute(step.value, vars), timeout);
        break;
      case 'wait':
        await page.waitForTimeout(step.ms ?? 1000);
        break;
      case 'waitFor':
        await waitForText(page, substitute(step.text, vars), timeout);
        break;
      case 'expect':
        await waitForText(page, substitute(step.text, vars), timeout);
        break;
      case 'shot':
        shotFile = join(dirname(outFile), `${step.name ?? 'step'}-${runId}.png`);
        await mkdir(dirname(shotFile), { recursive: true });
        await page.screenshot({ path: shotFile, fullPage: false });
        break;
      case 'click':
        // Coordinates for controls with no semantics label (e.g. the sidebar
        // hamburger, which renders a bare Icon).
        await page.mouse.click(step.x, step.y);
        break;
      case 'goto': {
        const url = substitute(step.url, vars);
        const withE2e = url.includes('e2e=1')
          ? url
          : `${url}${url.includes('?') ? '&' : '?'}e2e=1`;
        await page.goto(withE2e, { waitUntil: 'domcontentloaded' });
        break;
      }
      case 'reload':
        await page.reload({ waitUntil: 'domcontentloaded' });
        await page.waitForSelector('flt-semantics', { state: 'attached', timeout: 60_000 });
        break;
      case 'press':
        await page.keyboard.press(step.key);
        break;
      default:
        throw new Error(`unknown step type: ${step.type}`);
    }
  }

  for (const text of story.expect ?? []) {
    await waitForText(page, substitute(text, vars), args.timeout);
  }

  digest = await collectDigest(page, story.name ?? args.story, page.url(), errors);
  if (args.shot) {
    await mkdir(dirname(outFile), { recursive: true });
    await page.screenshot({ path: outFile, fullPage: false });
    shotFile = shotFile ?? outFile;
    digest.shot = shotFile;
  }
} catch (err) {
  failed = true;
  if (args.shot) {
    try {
      await mkdir(dirname(outFile), { recursive: true });
      await page.screenshot({ path: outFile, fullPage: false });
      shotFile = outFile;
    } catch {
      // Best-effort: a closed page cannot be screenshotted.
    }
  }
  // A failed story still needs a digest: without one, the only evidence is the
  // locator message and the agent cannot see what actually rendered.
  digest = await collectDigest(page, story.name ?? args.story, page.url(), errors).catch(() => ({
    story: story.name ?? args.story,
    url: page.url(),
    errors,
  }));
  digest.failure = String(err?.message ?? err);
} finally {
  await context.close().catch(() => {});
  await browser.close().catch(() => {});
  server?.close();
}

if (args.baseline && shotFile && existsSync(shotFile)) {
  const hash = createHash('sha256').update(await readFile(shotFile)).digest('hex');
  const baseline = resolve(process.cwd(), args.baseline);
  const before = existsSync(baseline)
    ? createHash('sha256').update(await readFile(baseline)).digest('hex')
    : null;
  const changed = before !== hash;
  digest.baseline = { path: baseline, changed, previous: before, current: hash };
  if (changed && before !== null) {
    // Save the new shot beside the baseline; never overwrite the baseline.
    const next = baseline.replace(/\.png$/, `.new.png`);
    await copyFile(shotFile, next);
    digest.baseline.newShot = next;
  }
}

if (args.json) {
  console.log(JSON.stringify(digest, null, 2));
} else {
  console.log(`=== ui-check: ${digest.story} ===`);
  console.log(`url: ${digest.url}`);
  if (digest.title) console.log(`title: ${digest.title}`);
  console.log(`nodes: ${digest.nodes ?? '?'}  errors: ${digest.errors?.length ?? 0}  issues: ${digest.issues?.length ?? 0}`);
  if (digest.failure) console.log(`FAILURE: ${digest.failure}`);
  for (const e of digest.errors ?? []) console.log(`  ! ${e}`);
  for (const i of digest.issues ?? []) console.log(`  - ${i}`);
  if (digest.texts?.length) {
    console.log('texts:');
    for (const t of digest.texts) console.log(`  ${JSON.stringify(t)}`);
  }
  if (digest.buttons?.length) console.log(`buttons: ${digest.buttons.map((b) => JSON.stringify(b)).join(', ')}`);
  if (digest.inputs?.length) {
    console.log('inputs:');
    for (const i of digest.inputs) {
      const value = i.value ? ` = ${JSON.stringify(i.value)}` : '';
      console.log(`  [${i.tag}] ${JSON.stringify(i.label)}${value} ${i.w}x${i.h}`);
    }
  }
  if (digest.baseline) {
    console.log(
      digest.baseline.changed
        ? `baseline: changed${digest.baseline.newShot ? ` (new: ${digest.baseline.newShot})` : ''}`
        : 'baseline: unchanged',
    );
  }
  if (digest.shot) console.log(`shot: ${digest.shot}`);
}

const bad = failed || (args.failOnIssues && ((digest.errors?.length ?? 0) > 0 || (digest.issues?.length ?? 0) > 0));
process.exit(bad ? 1 : 0);
