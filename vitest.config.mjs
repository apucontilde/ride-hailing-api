// Root Vitest config for the Expo workspace.
//
// Only unit suites checked in under packages/*/test and apps/*/test belong
// here. Playwright specs under e2e/ are owned by e2e/playwright.config.ts and
// must never be collected by Vitest: loading @playwright/test's
// `test.describe()` outside its own runner throws immediately. CLI
// `--exclude` flags are applied per-project and do not reliably suppress
// collection, so the scoping lives in this config instead.
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: [
      'packages/**/test/**/*.{test,spec}.?(c|m)[jt]s?(x)',
      'apps/**/test/**/*.{test,spec}.?(c|m)[jt]s?(x)',
    ],
    exclude: [
      '**/node_modules/**',
      '**/dist/**',
      '**/build/**',
      '**/coverage/**',
      '**/.expo/**',
      '**/.dart_tool/**',
      '**/storybook-static/**',
      '**/baselines/**',
      '**/*.bundle.{js,mjs,cjs}',
      // Legacy Flutter tree (generated Dart JS lives under build/web and
      // .dart_tool); none of it is a Vitest suite.
      'rider_app/**',
      'driver_app/**',
      'shared/**',
      // Playwright's own harness owns these specs.
      '**/e2e/**',
      '**/{karma,rollup,webpack,vite,vitest,jest,ava,babel,nyc,cypress,playwright}.config.*',
    ],
  },
});
