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
import pngjs from 'pngjs';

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

// Chromium can vary individual antialiased pixels by a single RGB level
// between captures. Treat sub-perceptual noise (<=2 per channel) as unchanged
// so the gate fails on real visual regressions, not renderer jitter.
function sameVisual(existing, fresh, maxChannelDelta = 2) {
  if (existing.equals(fresh)) return true;
  try {
    const a = pngjs.PNG.sync.read(existing);
    const b = pngjs.PNG.sync.read(fresh);
    if (a.width !== b.width || a.height !== b.height || a.data.length !== b.data.length) {
      return false;
    }
    for (let i = 0; i < a.data.length; i += 1) {
      if (Math.abs(a.data[i] - b.data[i]) > maxChannelDelta) return false;
    }
    return true;
  } catch {
    return false;
  }
}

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

const PHONE_VIEWPORTS = [
  { width: 390, height: 844, label: '390x844' },
  { width: 412, height: 915, label: '412x915' },
];

/**
 * Accessibility checks for composed rider states. These run against the real
 * react-native-web DOM so bounding boxes, hit targets and accessible names are
 * measured rather than inferred from styles.
 */
async function auditRiderLayout(page) {
  return page.evaluate(() => {
    const problems = [];
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const controls = Array.from(
      document.querySelectorAll('[role="button"], button, input, textarea, select, [role="textbox"]'),
    );
    const hiddenBackground = (element) => {
      if (element.closest('[aria-hidden="true"], [inert]')) return true;
      for (let node = element; node && node !== document.documentElement; node = node.parentElement) {
        if (window.getComputedStyle(node).pointerEvents === 'none') return true;
      }
      return false;
    };
    const verticallyClipped = (element, rect) => {
      for (let node = element.parentElement; node && node !== document.documentElement; node = node.parentElement) {
        const overflowY = window.getComputedStyle(node).overflowY;
        if (overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'hidden' || overflowY === 'clip') {
          const clip = node.getBoundingClientRect();
          if (rect.top < clip.top - 1 || rect.bottom > clip.bottom + 1) return true;
        }
      }
      return false;
    };
    const measured = [];
    for (const element of controls) {
      if (hiddenBackground(element)) continue;
      const style = window.getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;
      if (style.visibility === 'hidden' || style.display === 'none' || Number(style.opacity) === 0) continue;
      const fullInset = style.position === 'absolute'
        && ['top', 'bottom', 'left', 'right'].every((side) => style[side] === '0px');
      const scrim = fullInset
        && rect.width >= vw * 0.8
        && rect.height >= vh * 0.8;
      if (scrim) continue;
      const tag = element.tagName.toLowerCase();
      const testID = element.getAttribute('data-testid') ?? '';
      const label = (
        element.getAttribute('aria-label')
        ?? (element.getAttribute('aria-labelledby')
          ? Array.from(element.getAttribute('aria-labelledby').split(/\s+/))
            .map((id) => document.getElementById(id)?.textContent ?? '')
            .join(' ')
          : '')
        ?? element.textContent
        ?? ''
      ).trim();
      const name = testID || label || element.outerHTML.slice(0, 80);
      if (!label) problems.push(`control without accessible name: ${name}`);
      if (rect.width < 47.9 || rect.height < 47.9) {
        problems.push(
          `touch target below 48px: ${name} (${rect.width.toFixed(1)}×${rect.height.toFixed(1)})`,
        );
      }
      if (rect.left < -0.5 || rect.right > vw + 0.5) {
        problems.push(
          `control clipped horizontally: ${name} (${rect.left.toFixed(1)}..${rect.right.toFixed(1)} of ${vw})`,
        );
      }
      measured.push({ element, rect, name, tag });
    }
    const scrollSnapshots = [];
    for (const node of document.querySelectorAll('*')) {
      if (
        node.scrollTop !== 0
        || node.scrollLeft !== 0
        || node.scrollHeight > node.clientHeight
        || node.scrollWidth > node.clientWidth
      ) {
        scrollSnapshots.push({ node, left: node.scrollLeft, top: node.scrollTop });
      }
    }
    const windowX = window.scrollX;
    const windowY = window.scrollY;
    const restoreScroll = () => {
      for (const snapshot of scrollSnapshots) {
        snapshot.node.scrollLeft = snapshot.left;
        snapshot.node.scrollTop = snapshot.top;
      }
      window.scrollTo(windowX, windowY);
    };
    for (const item of measured) {
      restoreScroll();
      let rect = item.element.getBoundingClientRect();
      if (
        rect.top < -0.5
        || rect.bottom > vh + 0.5
        || verticallyClipped(item.element, rect)
      ) {
        item.element.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
        rect = item.element.getBoundingClientRect();
      }
      if (
        rect.top < -0.5
        || rect.bottom > vh + 0.5
        || verticallyClipped(item.element, rect)
      ) {
        problems.push(
          `control unreachable vertically: ${item.name} (${rect.top.toFixed(1)}..${rect.bottom.toFixed(1)} of ${vh})`,
        );
      }
    }
    restoreScroll();
    const clippedRect = (element, rect) => {
      let left = rect.left;
      let top = rect.top;
      let right = rect.right;
      let bottom = rect.bottom;
      for (let node = element.parentElement; node && node !== document.documentElement; node = node.parentElement) {
        const style = window.getComputedStyle(node);
        const clipX = style.overflowX !== 'visible';
        const clipY = style.overflowY !== 'visible';
        if (!clipX && !clipY) continue;
        const clip = node.getBoundingClientRect();
        if (clipX) {
          left = Math.max(left, clip.left);
          right = Math.min(right, clip.right);
        }
        if (clipY) {
          top = Math.max(top, clip.top);
          bottom = Math.min(bottom, clip.bottom);
        }
      }
      left = Math.max(left, 0);
      top = Math.max(top, 0);
      right = Math.min(right, vw);
      bottom = Math.min(bottom, vh);
      if (right - left <= 0.5 || bottom - top <= 0.5) return null;
      return { left, top, right, bottom };
    };
    const visibleControls = measured
      .map((item) => ({ ...item, visible: clippedRect(item.element, item.rect) }))
      .filter((item) => item.visible !== null);
    for (let i = 0; i < visibleControls.length; i += 1) {
      for (let j = i + 1; j < visibleControls.length; j += 1) {
        const a = visibleControls[i];
        const b = visibleControls[j];
        if (a.element.contains(b.element) || b.element.contains(a.element)) continue;
        const overlapX = Math.min(a.visible.right, b.visible.right) - Math.max(a.visible.left, b.visible.left);
        const overlapY = Math.min(a.visible.bottom, b.visible.bottom) - Math.max(a.visible.top, b.visible.top);
        if (overlapX > 1 && overlapY > 1) {
          problems.push(`overlapping controls: ${a.name} and ${b.name}`);
        }
      }
    }
    for (const element of document.querySelectorAll('[role="img"], [role="progressbar"]')) {
      const label = (element.getAttribute('aria-label') ?? '').trim();
      if (!label) {
        problems.push(`semantic role without label: ${element.outerHTML.slice(0, 80)}`);
      }
    }
    for (const element of document.querySelectorAll('[dir="auto"]')) {
      if (['INPUT', 'TEXTAREA'].includes(element.tagName)) continue;
      if (element.scrollWidth > element.clientWidth + 1) {
        const testID = element.getAttribute('data-testid') ?? '';
        problems.push(
          `text clipped horizontally: ${testID || (element.textContent ?? '').trim().slice(0, 40)}`,
        );
      }
    }
    return problems;
  });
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
              '*,*::before,*::after { animation: none !important; transition: none !important; caret-color: transparent !important; } html, body, * { scrollbar-width: none !important; } *::-webkit-scrollbar { display: none !important; width: 0 !important; height: 0 !important; }',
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
          const riderComposition = story.title.startsWith('Compositions/Rider');
          const auditMode = riderComposition && mode.startsWith('rider');
          if (auditMode) {
            const auditProblems = await auditRiderLayout(page);
            for (const problem of auditProblems) {
              failed.push(`${story.id} / ${mode}: ${problem}`);
            }
          }
          const screenshot = await page.screenshot({ animations: 'disabled' });
          const relativePath = join(baselinePath(story), `${mode}.png`);
          const target = join(BASELINES, relativePath);
          const hash = createHash('sha256').update(screenshot).digest('hex');
          const manifestEntry = { mode, baseline: relativePath.replaceAll('\\', '/'), sha256: hash };
          perStory.push(manifestEntry);

          if (!existsSync(target)) {
            await mkdir(dirname(target), { recursive: true });
            await writeFile(target, screenshot);
            created.push(relativePath);
          } else {
            const existing = await readFile(target);
            if (existing.equals(screenshot)) {
              unchanged += 1;
            } else if (sameVisual(existing, screenshot)) {
              unchanged += 1;
              manifestEntry.sha256 = createHash('sha256').update(existing).digest('hex');
            } else if (UPDATE) {
              await writeFile(target, screenshot);
              changed.push(`${relativePath} (accepted)`);
            } else {
              changed.push(relativePath);
            }
          }

          const phoneCapture = story.title === 'Compositions/DriverLedgerStates'
            || story.title === 'Compositions/DriverCancellationStates'
            || story.title === 'Compositions/DriverAuthStates'
            || story.title === 'Compositions/DriverVehicleStates'
            || (riderComposition && mode.startsWith('rider'));
          if (phoneCapture) {
            for (const viewport of PHONE_VIEWPORTS) {
              await page.setViewportSize({ width: viewport.width, height: viewport.height });
              await page.waitForFunction(
                ({ width, height }) => window.innerWidth === width && window.innerHeight === height,
                { width: viewport.width, height: viewport.height },
              );
              // useWindowDimensions updates asynchronously after a resize; wait
              // for the next paints and a bounded settle so the screenshot/audit
              // never captures a stale or mid-transition layout.
              await page.evaluate(
                () =>
                  new Promise((resolvePromise) => {
                    requestAnimationFrame(() =>
                      requestAnimationFrame(() => setTimeout(() => resolvePromise(undefined), 120)),
                    );
                  }),
              );
              if (auditMode) {
                const auditProblems = await auditRiderLayout(page);
                for (const problem of auditProblems) {
                  failed.push(`${story.id} / ${mode} / ${viewport.label}: ${problem}`);
                }
              }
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
                if (existing.equals(composed) || sameVisual(existing, composed)) {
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
