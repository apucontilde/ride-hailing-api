#!/usr/bin/env node
/**
 * Dual-mode Storybook visual gate.
 *
 * Builds the static Storybook, serves it locally, and screenshots every story
 * in both rider and driver token modes with Playwright. PNGs are committed
 * under packages/ui/baselines; a second run diffs against them and fails on
 * unreviewed changes (`--update` accepts them).
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { dirname, extname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const STORYBOOK = join(ROOT, 'packages', 'ui', 'storybook-static');
const BASELINES = join(ROOT, 'packages', 'ui', 'baselines');
const MANIFEST = join(BASELINES, 'manifest.json');
const MODES = ['rider-light', 'rider-dark', 'driver-light', 'driver-dark'];
const VIEWPORT = { width: 520, height: 720 };
const UPDATE = process.argv.includes('--update') || process.env.UPDATE_BASELINES === '1';
const SKIP_BUILD = process.env.SKIP_STORYBOOK_BUILD === '1';
const STORYBOOK_BIN = join(ROOT, 'node_modules', 'storybook', 'dist', 'bin', 'dispatcher.js');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.map': 'application/json; charset=utf-8',
};

function run(command, args) {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(command, args, { cwd: ROOT, stdio: 'inherit', shell: false });
    child.on('error', rejectPromise);
    child.on('close', (code) => {
      if (code === 0) resolvePromise();
      else rejectPromise(new Error(`${command} ${args.join(' ')} exited with ${code}`));
    });
  });
}

function staticServer() {
  const server = createServer((request, response) => {
    void (async () => {
      try {
        const pathname = decodeURIComponent(new URL(request.url ?? '/', 'http://localhost').pathname);
        const requested = pathname === '/' ? '/index.html' : pathname;
        const file = resolve(STORYBOOK, `.${requested}`);
        const rel = relative(STORYBOOK, file);
        if (rel.startsWith('..') || rel.startsWith(sep) || rel === '') {
          response.writeHead(403).end('forbidden');
          return;
        }
        const body = await readFile(file);
        response.writeHead(200, {
          'Content-Type': MIME[extname(file).toLowerCase()] ?? 'application/octet-stream',
          'Cache-Control': 'no-store',
        });
        response.end(body);
      } catch {
        response.writeHead(404).end('not found');
      }
    })();
  });
  return server;
}

async function launchBrowser() {
  let playwright;
  try {
    playwright = await import('playwright');
  } catch {
    throw new Error('playwright is not installed. Run `npm install` at the repo root.');
  }
  const candidates = process.env.PLAYWRIGHT_CHANNEL
    ? [{ channel: process.env.PLAYWRIGHT_CHANNEL }]
    : process.platform === 'win32'
      ? [{ channel: 'msedge' }, {}]
      : [{}, { channel: 'msedge' }];
  let lastError;
  console.log(`visual: launching browser (${candidates.map((c) => c.channel ?? 'bundled').join(' → ')})`);
  for (const candidate of candidates) {
    try {
      return {
        browser: await playwright.chromium.launch({
          headless: true,
          timeout: 30_000,
          // Software raster keeps anti-aliased corners byte-identical between
          // pages/runs; GPU rendering can drift by a few channel values.
          args: ['--force-color-profile=srgb', '--font-render-hinting=none', '--disable-gpu'],
          ...candidate,
        }),
        channel: candidate.channel ?? 'bundled chromium',
      };
    } catch (error) {
      lastError = error;
    }
  }
  throw new Error(
    [
      'No Playwright browser could be launched.',
      'Install the bundled browser with: npx playwright install chromium',
      `Last launch error: ${lastError instanceof Error ? lastError.message : String(lastError)}`,
    ].join('\n'),
  );
}

function slug(value) {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

function baselinePath(story) {
  return join(slug(story.title), slug(story.name));
}

async function main() {
  if (!SKIP_BUILD) {
    console.log('visual: building Storybook');
    // Spawn the Storybook CLI with node directly: an npm/cmd wrapper on
    // Windows keeps inherited stdio open long after the build has finished.
    await run(process.execPath, [
      STORYBOOK_BIN,
      'build',
      '--output-dir',
      'packages/ui/storybook-static',
    ]);
  } else if (!existsSync(join(STORYBOOK, 'index.json'))) {
    throw new Error('Storybook build is missing; rerun without SKIP_STORYBOOK_BUILD=1.');
  }

  const index = JSON.parse(await readFile(join(STORYBOOK, 'index.json'), 'utf8'));
  const filter = process.env.STORY_FILTER?.trim().toLowerCase();
  const stories = Object.values(index.entries)
    .filter((entry) => entry.type === 'story')
    .map((entry) => ({ id: entry.id, title: entry.title, name: entry.name }))
    .filter((story) => !filter || story.id.toLowerCase().includes(filter))
    .sort((a, b) => a.id.localeCompare(b.id));
  if (stories.length === 0) throw new Error('No stories found in the Storybook index.');

  const previous = existsSync(MANIFEST) ? JSON.parse(await readFile(MANIFEST, 'utf8')) : null;
  const previousIds = previous ? previous.stories.map((story) => story.id).sort() : [];
  const currentIds = stories.map((story) => story.id).sort();
  const storySetChanged = previous !== null && JSON.stringify(previousIds) !== JSON.stringify(currentIds);

  await mkdir(BASELINES, { recursive: true });
  const server = staticServer();
  await new Promise((resolvePromise) => server.listen(0, '127.0.0.1', resolvePromise));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Could not bind the static server.');
  const base = `http://127.0.0.1:${address.port}`;

  let launched;
  try {
    launched = await launchBrowser();
  } catch (error) {
    server.close();
    throw error;
  }
  const { browser, channel } = launched;
  console.log(`visual: browser ready (${channel})`);

  const created = [];
  const changed = [];
  const failed = [];
  let unchanged = 0;
  const manifestStories = [];

  try {
    const context = await browser.newContext({
      viewport: VIEWPORT,
      deviceScaleFactor: 1,
      reducedMotion: 'reduce',
    });
    for (const story of stories) {
      const perStory = [];
      for (const mode of MODES) {
        const url =
          `${base}/iframe.html?id=${encodeURIComponent(story.id)}&viewMode=story` +
          `&globals=tokenMode:${mode}`;
        console.log(`visual: ${story.id} / ${mode}`);
        const page = await context.newPage();
        const pageErrors = [];
        try {
          page.on('pageerror', (error) => pageErrors.push(error.stack ?? error.message));
          await page.goto(url, { waitUntil: 'load' });
          await page.waitForFunction(
            () => {
              const root = document.querySelector('#storybook-root');
              return Boolean(root && root.childElementCount > 0);
            },
            null,
            { timeout: 30_000 },
          );
          await page.addStyleTag({
            content:
              '*,*::before,*::after { animation: none !important; transition: none !important; caret-color: transparent !important; }',
          });
          // document.fonts.ready can stay pending forever in a headless
          // embedded page; bound it so a font never blocks the gate.
          await page.evaluate(
            () =>
              Promise.race([
                document.fonts?.ready ?? Promise.resolve(),
                new Promise((resolvePromise) => setTimeout(resolvePromise, 1000)),
              ]),
          );
          const modeElement = page.locator('[data-token-mode]').first();
          await modeElement.waitFor({ state: 'attached' });
          const observedMode = await modeElement.getAttribute('data-token-mode');
          const observedAppearance = await modeElement.getAttribute('data-appearance');
          const expectedMode = mode.startsWith('driver') ? 'driver' : 'rider';
          const expectedAppearance = mode.endsWith('-dark') ? 'dark' : 'light';
          if (observedMode !== expectedMode || observedAppearance !== expectedAppearance) {
            throw new Error(
              `token mode switch failed: expected ${expectedMode}/${expectedAppearance}, got ${String(observedMode)}/${String(observedAppearance)}`,
            );
          }
          const screenshot = await page.screenshot({ animations: 'disabled' });
          const relativePath = join(baselinePath(story), `${mode}.png`);
          const target = join(BASELINES, relativePath);
          const hash = createHash('sha256').update(screenshot).digest('hex');
          perStory.push({ mode, baseline: relativePath.replaceAll('\\', '/'), sha256: hash });

          if (!existsSync(target)) {
            await mkdir(dirname(target), { recursive: true });
            await writeFile(target, screenshot);
            created.push(relativePath);
          } else {
            const existing = await readFile(target);
            if (existing.equals(screenshot)) {
              unchanged += 1;
            } else if (UPDATE) {
              await writeFile(target, screenshot);
              changed.push(`${relativePath} (accepted)`);
            } else {
              changed.push(relativePath);
            }
          }

          if (story.title === 'Compositions/DriverLedgerStates') {
            for (const viewport of [
              { width: 390, height: 844, label: '390x844' },
              { width: 412, height: 915, label: '412x915' },
            ]) {
              await page.setViewportSize({ width: viewport.width, height: viewport.height });
              // useWindowDimensions updates asynchronously after a resize; wait
              // for the next paint so the screenshot is not a stale layout.
              await page.evaluate(
                () =>
                  new Promise((resolvePromise) => {
                    requestAnimationFrame(() => requestAnimationFrame(() => resolvePromise(undefined)));
                  }),
              );
              const composed = await page.screenshot({ animations: 'disabled' });
              const composedRelative = join(
                baselinePath(story),
                `${viewport.label}-${mode}.png`,
              );
              const composedTarget = join(BASELINES, composedRelative);
              await mkdir(dirname(composedTarget), { recursive: true });
              if (!existsSync(composedTarget)) {
                await writeFile(composedTarget, composed);
                created.push(composedRelative);
              } else {
                const existing = await readFile(composedTarget);
                if (existing.equals(composed)) {
                  unchanged += 1;
                } else if (UPDATE) {
                  await writeFile(composedTarget, composed);
                  changed.push(`${composedRelative} (accepted)`);
                } else {
                  changed.push(composedRelative);
                }
              }
            }
          }
        } catch (error) {
          const detail = pageErrors.length > 0 ? ` | page: ${pageErrors.join('; ')}` : '';
          failed.push(
            `${story.id} / ${mode}: ${error instanceof Error ? error.message : String(error)}${detail}`,
          );
        } finally {
          await page.close();
        }
      }
      manifestStories.push({ id: story.id, title: story.title, name: story.name, modes: perStory });
    }
    await context.close();
  } finally {
    await browser.close();
    server.close();
  }

  const manifest = {
    generatedBy: 'node scripts/visual-baselines.mjs',
    renderer: channel,
    viewport: VIEWPORT,
    modes: MODES,
    stories: manifestStories,
  };
  if (UPDATE || created.length > 0 || !previous) {
    await writeFile(MANIFEST, `${JSON.stringify(manifest, null, 2)}\n`);
  }

  const total = stories.length * MODES.length;
  console.log(
    `visual: ${stories.length} stories × ${MODES.length} modes = ${total} screenshots ` +
      `(created ${created.length}, unchanged ${unchanged}, changed ${changed.length})`,
  );
  for (const path of created) console.log(`  created  ${path.replaceAll('\\', '/')}`);
  for (const path of changed) console.log(`  changed  ${path}`);

  const problems = [...failed];
  if (storySetChanged) {
    problems.push(
      'story set changed since the accepted manifest; review the new/removed stories and run `npm run visual:baselines:update`',
    );
  }
  if (changed.length > 0 && !UPDATE) {
    problems.push('baseline diffs are unreviewed; run `npm run visual:baselines:update` only after approving them');
  }
  if (problems.length > 0) {
    for (const problem of problems) console.error(`visual: ${problem}`);
    process.exitCode = 1;
  }
}

try {
  await main();
} catch (error) {
  console.error(`visual: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
