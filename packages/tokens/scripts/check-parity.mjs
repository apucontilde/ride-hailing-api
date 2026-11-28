/**
 * design:parity — enforces the one-primitive-truth rule.
 *
 * 1. Role files may contain only aliases of base.json primitives, plus the
 *    three explicitly allowed density/mode overrides with their locked values.
 *    Any other raw value (hex, px, ms, radius, ...) is a failure.
 * 2. The resolved rider and driver token sets must agree on every primitive.
 * 3. Both roles must expose the same semantic paths (no one-sided tokens).
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (name) => JSON.parse(readFileSync(join(root, 'src', name), 'utf8'));
const ALIAS = /^\{([^{}]+)\}$/;

const base = read('base.json');
const roles = { rider: read('rider.json'), driver: read('driver.json') };

const ALLOWED_OVERRIDES = {
  'size.touchMin': { rider: '48px', driver: '56px' },
  'font.size.base': { rider: '16px', driver: '18px' },
  'app.mode': { rider: 'light', driver: 'dark' },
};

// The locked per-role delta table (design-language.md), plus its derived line token.
const EXPECTED_SEMANTICS = {
  rider: {
    'color.bg': '#FAFAF8',
    'color.surface': '#FFFFFF',
    'color.fg': '#1C1C1A',
    'color.muted': '#73736E',
    'color.action': '#2F6F4F',
    'color.actionInk': '#FFFFFF',
    'color.line': '#E0E2D9',
    'color.mapBg': '#F1F2ED',
    'color.mapGrid': '#E0E2D9',
    'color.route': '#2F6F4F',
    ...Object.fromEntries(Object.entries(ALLOWED_OVERRIDES).map(([path, values]) => [path, values.rider])),
  },
  driver: {
    'color.bg': '#171816',
    'color.surface': '#22231F',
    'color.fg': '#F4F4EF',
    'color.muted': '#A6A79F',
    'color.action': '#7BC47F',
    'color.actionInk': '#10240F',
    'color.line': '#30322C',
    'color.mapBg': '#1B1C19',
    'color.mapGrid': '#30322C',
    'color.route': '#7BC47F',
    ...Object.fromEntries(Object.entries(ALLOWED_OVERRIDES).map(([path, values]) => [path, values.driver])),
  },
};

const pathGet = (obj, path) =>
  path.split('.').reduce((node, key) => (node == null ? undefined : node[key]), obj);

function leaves(obj, prefix = '') {
  const out = [];
  for (const [key, value] of Object.entries(obj)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
      out.push(...leaves(value, path));
    } else {
      out.push({ path, value });
    }
  }
  return out;
}

function merge(target, source) {
  for (const [key, value] of Object.entries(source)) {
    if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
      if (target[key] === null || typeof target[key] !== 'object') target[key] = {};
      merge(target[key], value);
    } else {
      target[key] = value;
    }
  }
  return target;
}

function resolveValue(value, tokens, trail, stack = []) {
  if (typeof value !== 'string' || !ALIAS.test(value)) return value;
  const ref = value.match(ALIAS)[1];
  if (stack.includes(ref)) throw new Error(`Circular alias at ${trail}: {${ref}}`);
  const target = pathGet(tokens, ref);
  if (target === undefined) throw new Error(`Unresolved alias {${ref}} at ${trail}`);
  if (target !== null && typeof target === 'object') {
    throw new Error(`Alias {${ref}} at ${trail} points to a token group, not a value`);
  }
  return resolveValue(target, tokens, trail, [...stack, ref]);
}

function resolveAll(tokens) {
  const out = structuredClone(tokens);
  const visit = (node, trail) => {
    for (const [key, value] of Object.entries(node)) {
      const path = [...trail, key].join('.');
      if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
        visit(value, [...trail, key]);
      } else {
        node[key] = resolveValue(value, tokens, path);
      }
    }
  };
  visit(out, []);
  return out;
}

const failures = [];
const fail = (message) => failures.push(message);
const primitiveLeaves = leaves(base);
const primitivePaths = new Set(primitiveLeaves.map(({ path }) => path));
const semanticPaths = {};

for (const role of Object.keys(roles)) {
  console.log(`\n[${role}]`);
  let rawCount = 0;
  let aliasCount = 0;

  for (const { path, value } of leaves(roles[role])) {
    if (primitivePaths.has(path)) {
      fail(`${role}: role file shadows primitive "${path}"`);
      continue;
    }
    if (Object.hasOwn(ALLOWED_OVERRIDES, path)) {
      const expected = ALLOWED_OVERRIDES[path][role];
      if (value !== expected) {
        fail(`${role}: ${path} must be ${JSON.stringify(expected)}, got ${JSON.stringify(value)}`);
      } else {
        rawCount += 1;
      }
      continue;
    }
    if (typeof value === 'string' && ALIAS.test(value)) {
      const ref = value.match(ALIAS)[1];
      if (!primitivePaths.has(ref)) {
        fail(`${role}: ${path} aliases "${ref}", which is not a base.json primitive`);
      } else {
        aliasCount += 1;
      }
      continue;
    }
    fail(
      `${role}: raw value ${JSON.stringify(value)} at "${path}" — role files may only alias primitives (allowed raw paths: ${Object.keys(ALLOWED_OVERRIDES).join(', ')})`,
    );
  }

  semanticPaths[role] = new Set(leaves(roles[role]).map(({ path }) => path));
  console.log(`  ${aliasCount} primitive aliases, ${rawCount} locked overrides`);
}

for (const [a, b] of [
  ['rider', 'driver'],
  ['driver', 'rider'],
]) {
  for (const path of semanticPaths[a]) {
    if (!semanticPaths[b].has(path)) fail(`semantic path "${path}" exists in ${a} but not ${b}`);
  }
}

console.log('\n[primitive parity]');
let resolved;
try {
  resolved = {
    rider: resolveAll(merge(structuredClone(base), roles.rider)),
    driver: resolveAll(merge(structuredClone(base), roles.driver)),
  };
} catch (error) {
  fail(`token resolution: ${error.message}`);
}
if (resolved) {
  for (const { path, value } of primitiveLeaves) {
    const riderValue = pathGet(resolved.rider, path);
    const driverValue = pathGet(resolved.driver, path);
    const same =
      JSON.stringify(riderValue) === JSON.stringify(value) &&
      JSON.stringify(driverValue) === JSON.stringify(value);
    if (!same) {
      fail(
        `primitive drift at "${path}": base=${JSON.stringify(value)} rider=${JSON.stringify(riderValue)} driver=${JSON.stringify(driverValue)}`,
      );
    }
  }
  if (failures.length === 0) {
    console.log(`  PASS  ${primitiveLeaves.length} primitives identical in rider + driver`);
  }

  console.log('\n[locked semantic values]');
  for (const role of Object.keys(EXPECTED_SEMANTICS)) {
    for (const [path, expected] of Object.entries(EXPECTED_SEMANTICS[role])) {
      const actual = pathGet(resolved[role], path);
      if (actual !== expected) {
        fail(
          `${role}: locked ${path} must be ${JSON.stringify(expected)}, resolved to ${JSON.stringify(actual)}`,
        );
      }
    }
  }
  if (failures.length === 0) {
    console.log(
      `  PASS  ${Object.keys(EXPECTED_SEMANTICS.rider).length} locked semantic values per role`,
    );
  }
}

if (failures.length > 0) {
  console.error(`\ndesign:parity FAILED (${failures.length}):\n- ${failures.join('\n- ')}`);
  process.exitCode = 1;
} else {
  console.log('\ndesign:parity OK — role files are alias-only; both token sets share one primitive truth.');
}
