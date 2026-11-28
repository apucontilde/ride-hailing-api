#!/usr/bin/env node
// Verification runner for the Expo POC.
//
// Root npm scripts delegate the steps whose implementation lives in other
// workspaces (tokens, ui, e2e) here. A candidate command is used only when its
// package.json script or script file actually exists, so this scaffold can be
// verified before those workspaces land. `npm run verify` is strict: a missing
// step fails. `npm run verify:partial` (or --allow-skip) reports SKIP instead.
//
// No dependencies are installed or resolved by this file; it only spawns the
// commands that the workspace declares.
import { spawn } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

function discoverWorkspaces() {
  const found = [];
  for (const kind of ['apps', 'packages']) {
    const parent = join(ROOT, kind);
    if (!existsSync(parent)) continue;
    for (const entry of readdirSync(parent, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const pkgPath = join(parent, entry.name, 'package.json');
      let name = `@ride-hailing/${entry.name}`;
      let scripts = {};
      if (existsSync(pkgPath)) {
        try {
          const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
          if (typeof pkg.name === 'string') name = pkg.name;
          if (pkg.scripts && typeof pkg.scripts === 'object') scripts = pkg.scripts;
        } catch {
          // Ignore malformed manifests here; the folder name still resolves.
        }
      }
      found.push({ kind, folder: entry.name, name, scripts });
    }
  }
  return found;
}

const WORKSPACES = discoverWorkspaces();

function workspaceScript(folder, scriptNames) {
  const workspace = WORKSPACES.find((candidate) => candidate.folder === folder);
  if (!workspace) return null;
  for (const script of scriptNames) {
    if (typeof workspace.scripts[script] === 'string') {
      return ['npm', 'run', script, '-w', workspace.name];
    }
  }
  return null;
}

function scriptFile(relativePath) {
  return existsSync(join(ROOT, relativePath)) ? ['node', relativePath] : null;
}

const STEPS = [
  {
    name: 'api:check',
    description: 'generated client matches docs/swagger.json and the error/estimate contract',
    candidates: [() => ['node', 'packages/api-client/scripts/check-generated.mjs']],
  },
  {
    name: 'tokens:build',
    description: 'emit packages/tokens/dist/{rider,driver}',
    candidates: [
      () => workspaceScript('tokens', ['build', 'tokens:build']),
      () => scriptFile('packages/tokens/scripts/build.mjs'),
      () => scriptFile('scripts/build-tokens.mjs'),
    ],
  },
  {
    name: 'design:check',
    description: 'token aliases, WCAG-AA contrast and touch-target gates',
    candidates: [
      () => workspaceScript('tokens', ['check', 'design:check', 'check:contrast']),
      () => scriptFile('packages/tokens/scripts/check-contrast.mjs'),
      () => scriptFile('scripts/check-design.mjs'),
    ],
  },
  {
    name: 'design:parity',
    description: 'rider/driver primitive parity',
    candidates: [
      () => workspaceScript('tokens', ['parity', 'design:parity', 'check:parity']),
      () => scriptFile('packages/tokens/scripts/check-parity.mjs'),
      () => scriptFile('scripts/check-parity.mjs'),
    ],
  },
  {
    name: 'lint',
    description: 'ESLint plus workspace boundaries',
    candidates: [() => ['npm', 'run', 'lint']],
  },
  {
    name: 'test:unit',
    description: 'contract and logic unit tests',
    candidates: [() => ['npm', 'run', 'test:unit']],
  },
  {
    name: 'test:visual',
    description: 'Storybook baselines in rider and driver token modes',
    candidates: [
      () => workspaceScript('ui', ['test:visual', 'visual:test', 'test:visual:storybook']),
      () => scriptFile('packages/ui/scripts/test-visual.mjs'),
      () => scriptFile('scripts/test-visual.mjs'),
    ],
  },
  {
    name: 'build:apps',
    description: 'build Expo web bundles for both apps',
    candidates: [() => scriptFile('scripts/build-apps.mjs')],
  },
  {
    name: 'test',
    description: 'Playwright core loop on web (existing e2e harness)',
    candidates: [() => ['npm', '--prefix', 'e2e', 'test']],
  },
];

function parseArgs(argv) {
  const opts = { step: null, only: null, allowSkip: false, dryRun: false, list: false, help: false };
  for (const arg of argv) {
    if (arg === '--allow-skip') opts.allowSkip = true;
    else if (arg === '--dry-run') opts.dryRun = true;
    else if (arg === '--list') opts.list = true;
    else if (arg === '--help' || arg === '-h') opts.help = true;
    else if (arg.startsWith('--step=')) opts.step = arg.slice('--step='.length);
    else if (arg.startsWith('--only=')) opts.only = arg.slice('--only='.length).split(',').map((s) => s.trim()).filter(Boolean);
    else throw new Error(`unknown argument: ${arg}`);
  }
  return opts;
}

function resolveStep(step) {
  for (const candidate of step.candidates) {
    const command = candidate();
    if (command) return command;
  }
  return null;
}

function run(command) {
  return new Promise((resolvePromise) => {
    // Node 26 on Windows cannot spawn npm.cmd with shell:false (EINVAL). Prefer
    // npm's JS CLI through the current Node executable; fall back to a shell on
    // Windows when npm_execpath is unavailable (e.g. direct `node` invocation).
    const isNpm = command[0] === 'npm';
    const npmCli = isNpm ? process.env.npm_execpath : null;
    const viaNode = isNpm && npmCli && npmCli.endsWith('.js');
    const executable = viaNode
      ? process.execPath
      : process.platform === 'win32' && isNpm ? 'npm.cmd' : command[0];
    const args = viaNode ? [npmCli, ...command.slice(1)] : command.slice(1);
    const child = spawn(executable, args, {
      cwd: ROOT,
      stdio: 'inherit',
      shell: process.platform === 'win32' && isNpm && !viaNode,
    });
    child.on('error', (error) => {
      console.error(`verify: could not start ${command.join(' ')}: ${error.message}`);
      resolvePromise(1);
    });
    child.on('close', (code) => resolvePromise(code ?? 1));
  });
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log('Usage: node scripts/verify.mjs [--step=NAME] [--only=a,b] [--allow-skip] [--dry-run] [--list]');
    return 0;
  }
  if (opts.list) {
    for (const step of STEPS) console.log(`${step.name}  ${step.description}`);
    return 0;
  }

  let selected = STEPS;
  if (opts.step) {
    selected = STEPS.filter((step) => step.name === opts.step);
    if (selected.length === 0) {
      console.error(`verify: unknown step "${opts.step}". Use --list.`);
      return 2;
    }
  } else if (opts.only) {
    selected = STEPS.filter((step) => opts.only.includes(step.name));
  }

  const skipped = [];
  const failed = [];
  for (const [index, step] of selected.entries()) {
    const command = resolveStep(step);
    const label = `[${index + 1}/${selected.length}] ${step.name}`;
    if (!command) {
      if (opts.step) {
        console.error(`${label}: not implemented yet (no package script or script file found)`);
        return 2;
      }
      console.log(`${label}: SKIP (${step.description})`);
      skipped.push(step.name);
      continue;
    }
    if (opts.dryRun) {
      console.log(`${label}: ${command.join(' ')}`);
      continue;
    }
    console.log(`${label}: ${command.join(' ')}`);
    const code = await run(command);
    if (code !== 0) {
      failed.push(`${step.name} (exit ${code})`);
      if (!opts.step) break; // fail fast; later gates are meaningless
    }
  }

  if (failed.length > 0) {
    console.error(`verify: FAILED — ${failed.join(', ')}`);
    return 1;
  }
  if (skipped.length > 0 && !opts.allowSkip) {
    console.error(`verify: INCOMPLETE — not implemented: ${skipped.join(', ')}. Use --allow-skip while scaffolding.`);
    return 2;
  }
  console.log(`verify: OK${skipped.length ? ` (${skipped.length} skipped)` : ''}`);
  return 0;
}

process.exitCode = await main();
