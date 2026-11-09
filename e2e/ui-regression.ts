/**
 * Shared driver for the live UI regression sweep.
 *
 * `scripts/ui-regression.mjs` is the runnable form (a developer or an agent
 * calls it directly). This module is the Playwright-facing form: the specs and
 * the after-regression hook both need the same summary object, and both need it
 * to survive a non-zero exit without losing the digest.
 *
 * The contract is deliberately dumb — one JSON blob per app — because the point
 * of the sweep is a *bounded* read. A richer API would tempt callers into
 * pulling nine screenshots when one line per screen answers the question.
 */

import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

export interface UiStoryDigest {
  story: string;
  ok: boolean;
  nodes: number;
  errors: number;
  issues: number;
  texts: string[];
  failure?: string;
  shot?: string;
  changed?: boolean;
  baseline?: string;
}

export interface UiSweepSummary {
  app: string;
  baseUrl: string;
  runId: string;
  total: number;
  failed: number;
  changed: number;
  stories: UiStoryDigest[];
  ok: boolean;
}

export interface UiSweepOptions {
  app: 'rider' | 'driver';
  baseUrl: string;
  stories?: string[];
  /** Compare against `.tmp/ui/baselines/<story>.json` and fail on drift. */
  failOnChange?: boolean;
  /** Write/refresh the baselines instead of comparing. */
  updateBaseline?: boolean;
  /** Skip screenshots (text digest only) — the cheap mode. */
  noShot?: boolean;
  timeoutMs?: number;
}

const E2E_DIR = __dirname;
const SCRIPT = join(E2E_DIR, 'scripts', 'ui-regression.mjs');

/**
 * Run the sweep and return its summary. A failed sweep still returns the parsed
 * summary: `execFileSync` throws on a non-zero exit, but the child printed the
 * JSON first, so the digest is the evidence rather than the exit code alone.
 */
export function runUiSweep(options: UiSweepOptions): UiSweepSummary {
  const argv = [SCRIPT, '--app', options.app, '--base-url', options.baseUrl, '--json'];
  if (options.stories?.length) argv.push('--stories', options.stories.join(','));
  if (options.failOnChange) argv.push('--fail-on-change');
  if (options.updateBaseline) argv.push('--update-baseline');
  if (options.noShot) argv.push('--no-shot');

  try {
    const stdout = execFileSync(process.execPath, argv, {
      cwd: E2E_DIR,
      encoding: 'utf8',
      timeout: options.timeoutMs ?? 180_000,
      maxBuffer: 8 * 1024 * 1024,
    });
    return JSON.parse(stdout) as UiSweepSummary;
  } catch (err) {
    const e = err as { stdout?: string; message?: string };
    try {
      return JSON.parse(String(e.stdout ?? '')) as UiSweepSummary;
    } catch {
      throw new Error(`ui-regression produced no digest: ${e.message ?? err}`);
    }
  }
}

/** One-line summary per story — what an agent reads before opening an image. */
export function formatSweep(summary: UiSweepSummary): string {
  const lines = [
    `ui-regression ${summary.app} @ ${summary.baseUrl}: ${summary.total} stories, ` +
      `${summary.failed} failed, ${summary.changed} changed`,
  ];
  for (const s of summary.stories) {
    const flags = [
      s.ok ? 'ok' : 'FAIL',
      s.errors ? `${s.errors} errors` : '',
      s.issues ? `${s.issues} issues` : '',
      s.changed ? 'changed' : '',
    ]
      .filter(Boolean)
      .join(' · ');
    lines.push(`  ${s.story}: ${flags}`);
    if (s.failure) lines.push(`    ${s.failure.split('\n')[0]}`);
  }
  return lines.join('\n');
}
