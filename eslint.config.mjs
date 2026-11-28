// Flat ESLint config for the Expo POC workspace.
//
// Boundaries are enforced structurally, not by naming convention: workspace
// package names are discovered from apps/*/package.json and
// packages/*/package.json at config load, so adding a new app or package does
// not require editing this file. Relative imports are resolved back to their
// workspace folder by path.
//
// Allowed dependency direction (see rider_app_plans/[expo]_...):
//   apps/*     -> ui, theme, core, api-client, mapkit (+ tokens, test-kit)
//   ui         -> theme, tokens only (never apps, never core)
//   theme      -> tokens
//   core       -> api-client
//   mapkit     -> tokens
//   tokens     -> nothing
//   api-client -> nothing (generated transport only)
//   test-kit   -> api-client (fixtures are typed by the generated client)
import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import globals from 'globals';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(fileURLToPath(import.meta.url));

function discoverWorkspaces() {
  const found = new Map();
  for (const kind of ['apps', 'packages']) {
    const parent = join(ROOT, kind);
    if (!existsSync(parent)) continue;
    for (const entry of readdirSync(parent, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const folder = entry.name;
      const pkgPath = join(parent, folder, 'package.json');
      let name = `@ride-hailing/${folder}`;
      let scripts = {};
      if (existsSync(pkgPath)) {
        try {
          const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
          if (typeof pkg.name === 'string') name = pkg.name;
          if (pkg.scripts && typeof pkg.scripts === 'object') scripts = pkg.scripts;
        } catch {
          // A half-written package.json must not make lint crash; the folder
          // name is still enough for boundary resolution.
        }
      }
      found.set(name, { kind, folder, dir: join(parent, folder), scripts });
    }
  }
  return found;
}

export const workspaces = discoverWorkspaces();

const ALLOWED = {
  apps: new Set(['ui', 'theme', 'core', 'api-client', 'mapkit', 'tokens', 'test-kit']),
  ui: new Set(['theme', 'tokens']),
  theme: new Set(['tokens']),
  core: new Set(['api-client']),
  mapkit: new Set(['tokens']),
  tokens: new Set(),
  'api-client': new Set(),
  'test-kit': new Set(['api-client']),
};

function workspaceOf(filePath) {
  const rel = relative(ROOT, filePath).replaceAll('\\', '/');
  const match = /^(apps|packages)\/([^/]+)(\/|$)/.exec(rel);
  return match ? { kind: match[1], folder: match[2] } : null;
}

function resolveTarget(source, filePath, importer) {
  if (typeof source !== 'string') return null;
  if (source.startsWith('.')) {
    const abs = resolve(dirname(filePath), source);
    const rel = relative(ROOT, abs).replaceAll('\\', '/');
    const match = /^(apps|packages)\/([^/]+)(\/|$)/.exec(rel);
    return match ? { kind: match[1], folder: match[2] } : null;
  }
  if (source === '@' || source.startsWith('@/')) return importer;
  const direct = workspaces.get(source);
  if (direct) return { kind: direct.kind, folder: direct.folder };
  for (const prefix of ['@ride-hailing/', '@ride-hailing-api/', '@ridehail/']) {
    if (!source.startsWith(prefix)) continue;
    const short = source.slice(prefix.length);
    for (const workspace of workspaces.values()) {
      if (workspace.folder === short) return { kind: workspace.kind, folder: workspace.folder };
    }
  }
  return null;
}

const boundaries = {
  meta: {
    type: 'problem',
    docs: { description: 'enforce workspace import boundaries' },
    schema: [],
  },
  create(context) {
    const filename = context.filename || context.getFilename();
    const importer = workspaceOf(filename);
    if (!importer) return {};

    const check = (node, source) => {
      const target = resolveTarget(source, filename, importer);
      if (!target) return; // npm dependency outside the workspace graph
      if (target.kind === importer.kind && target.folder === importer.folder) return;

      if (target.kind === 'apps') {
        context.report({
          node,
          message: importer.kind === 'apps'
            ? 'No app may import another app ({{source}}).'
            : 'Shared packages may not import apps ({{source}}).',
          data: { source },
        });
        return;
      }

      const allowed = importer.kind === 'apps' ? ALLOWED.apps : (ALLOWED[importer.folder] ?? new Set());
      if (!allowed.has(target.folder)) {
        context.report({
          node,
          message: '{{from}} may not import {{to}} ({{source}}).',
          data: { from: importer.folder, to: target.folder, source },
        });
      }
    };

    return {
      ImportDeclaration(node) {
        check(node, node.source.value);
      },
      ExportNamedDeclaration(node) {
        if (node.source) check(node, node.source.value);
      },
      ExportAllDeclaration(node) {
        check(node, node.source.value);
      },
      ImportExpression(node) {
        if (node.source?.type === 'Literal') check(node, node.source.value);
      },
      'CallExpression[callee.name="require"]'(node) {
        const arg = node.arguments[0];
        if (arg?.type === 'Literal') check(node, arg.value);
      },
    };
  },
};

const noAppLiterals = {
  meta: {
    type: 'problem',
    docs: { description: 'no app identity literals in shared packages' },
    schema: [{ type: 'object', properties: { folders: { type: 'array', items: { type: 'string' } } }, additionalProperties: false }],
  },
  create(context) {
    const importer = workspaceOf(context.filename || context.getFilename());
    if (importer?.kind !== 'packages') return {};
    return {
      Literal(node) {
        if (typeof node.value !== 'string') return;
        if (/rider_app|driver_app|apps\/(rider|driver)/.test(node.value)) {
          context.report({ node, message: 'No app literals in shared code: "{{value}}".', data: { value: node.value } });
        }
      },
    };
  },
};

export default [
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      '**/build/**',
      '**/coverage/**',
      '**/.expo/**',
      // Generated/derived output: Metro/Flutter bundles, Storybook static
      // builds and visual baselines are not Expo workspace source.
      '**/*.bundle.{js,mjs,cjs}',
      '**/storybook-static/**',
      '**/baselines/**',
      '**/.dart_tool/**',
      // Legacy Flutter tree: compiled Dart-to-JS output lives here; it is
      // owned by the Flutter toolchain, not by this ESLint workspace.
      'rider_app/**',
      'driver_app/**',
      'shared/**',
      'e2e/**', // retained as-is; its own harness owns its linting
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended.map((config) => ({ ...config, files: ['**/*.{ts,tsx}'] })),
  {
    files: ['**/*.{js,mjs,cjs,ts,tsx,jsx}'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      globals: { ...globals.browser, ...globals.node },
    },
    plugins: { 'ride-hailing': { rules: { boundaries, 'no-app-literals': noAppLiterals } } },
    rules: {
      'ride-hailing/boundaries': 'error',
    },
  },
  {
    files: ['**/*.{ts,tsx}'],
    rules: {
      'no-undef': 'off', // typescript-eslint owns undefined-symbol checks in TS
    },
  },
  {
    files: ['packages/**/*.{js,mjs,cjs,ts,tsx,jsx}'],
    rules: {
      'ride-hailing/no-app-literals': ['error', { folders: ['ui', 'theme', 'core', 'mapkit', 'tokens', 'api-client', 'test-kit'] }],
    },
  },
];
