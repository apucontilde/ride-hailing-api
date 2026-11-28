#!/usr/bin/env node
/**
 * Builds Expo web exports for the POC app shells.
 *
 * Output: apps/rider/dist and apps/driver/dist (static files, any static server).
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const APPS = ['rider', 'driver'];

function run(command, args, cwd) {
  return new Promise((resolvePromise, rejectPromise) => {
    console.log(`\n=== ${command} ${args.join(' ')} (cwd=${cwd}) ===`);
    const child = spawn(command, args, {
      cwd,
      stdio: 'inherit',
      shell: process.platform === 'win32',
      env: {
        ...process.env,
        CI: '1',
        EXPO_NO_TELEMETRY: '1',
      },
    });
    child.on('error', rejectPromise);
    child.on('close', (code) => {
      if (code === 0) resolvePromise();
      else rejectPromise(new Error(`${command} ${args.join(' ')} exited with ${code}`));
    });
  });
}

async function main() {
  for (const app of APPS) {
    const cwd = join(ROOT, 'apps', app);
    const pkg = join(cwd, 'package.json');
    if (!existsSync(pkg)) {
      throw new Error(`Missing app package: ${pkg}`);
    }
    // Use npx to resolve the workspace-local expo CLI.
    await run('npx', ['expo', 'export', '--platform', 'web', '--output-dir', 'dist'], cwd);
    const index = join(cwd, 'dist', 'index.html');
    if (!existsSync(index)) {
      throw new Error(`Expected web export missing: ${index}`);
    }
    console.log(`built ${app} -> ${index}`);
  }
  console.log('\nbuild:apps OK');
}

main().catch((error) => {
  console.error(`build:apps: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
