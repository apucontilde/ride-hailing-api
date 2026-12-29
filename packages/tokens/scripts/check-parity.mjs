/**
 * design:parity — enforces the one-primitive-truth rule on DTCG v5 token files.
 *
 * 1. Role files may contain only aliases of base.json primitives, plus the
 *    three explicitly allowed density/mode overrides with their locked values.
 *    Any other raw value (hex, px, ms, radius, ...) is a failure.
 * 2. Every leaf must use `$value`/`$type` (DTCG); legacy `value`/`type` or plain
 *    primitive leaves fail closed instead of being silently skipped.
 * 3. The resolved rider and driver token sets must agree on every primitive.
 * 4. Both roles must expose the same semantic paths (no one-sided tokens).
 */
import { ALIAS, flattenValues, readTokens, resolveAllValues, tokenLeaves } from './token-utils.mjs';

const base = readTokens('base.json');
const roles = {
  rider: readTokens('rider.json'),
  'rider-dark': readTokens('rider-dark.json'),
  driver: readTokens('driver.json'),
  'driver-light': readTokens('driver-light.json'),
  'driver-dark': readTokens('driver-dark.json'),
};

const ALLOWED_OVERRIDES = {
  'size.touchMin': {
    rider: { value: '48px', type: 'dimension' },
    'rider-dark': { value: '48px', type: 'dimension' },
    driver: { value: '56px', type: 'dimension' },
    'driver-light': { value: '56px', type: 'dimension' },
    'driver-dark': { value: '56px', type: 'dimension' },
  },
  'font.size.base': {
    rider: { value: '16px', type: 'dimension' },
    'rider-dark': { value: '16px', type: 'dimension' },
    driver: { value: '18px', type: 'dimension' },
    'driver-light': { value: '18px', type: 'dimension' },
    'driver-dark': { value: '18px', type: 'dimension' },
  },
  'app.mode': {
    rider: { value: 'light', type: 'string' },
    'rider-dark': { value: 'dark', type: 'string' },
    driver: { value: 'dark', type: 'string' },
    'driver-light': { value: 'light', type: 'string' },
    'driver-dark': { value: 'dark', type: 'string' },
  },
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
    'color.danger': '#B42318',
    'color.dangerInk': '#FFFFFF',
    'color.line': '#E0E2D9',
    'color.mapBg': '#F1F2ED',
    'color.mapGrid': '#E0E2D9',
    'color.route': '#2F6F4F',
    ...Object.fromEntries(
      Object.entries(ALLOWED_OVERRIDES).map(([path, values]) => [path, values.rider.value]),
    ),
  },
  'rider-dark': {
    'color.bg': '#171816',
    'color.surface': '#22231F',
    'color.fg': '#F4F4EF',
    'color.muted': '#A6A79F',
    'color.action': '#7BC47F',
    'color.actionInk': '#10240F',
    'color.danger': '#F97066',
    'color.dangerInk': '#171816',
    'color.line': '#30322C',
    'color.mapBg': '#1B1C19',
    'color.mapGrid': '#30322C',
    'color.route': '#7BC47F',
    ...Object.fromEntries(
      Object.entries(ALLOWED_OVERRIDES).map(([path, values]) => [path, values['rider-dark'].value]),
    ),
  },
  driver: {
    'color.bg': '#171816',
    'color.surface': '#22231F',
    'color.fg': '#F4F4EF',
    'color.muted': '#A6A79F',
    'color.action': '#7BC47F',
    'color.actionInk': '#10240F',
    'color.danger': '#F97066',
    'color.dangerInk': '#171816',
    'color.line': '#30322C',
    'color.mapBg': '#1B1C19',
    'color.mapGrid': '#30322C',
    'color.route': '#7BC47F',
    ...Object.fromEntries(
      Object.entries(ALLOWED_OVERRIDES).map(([path, values]) => [path, values.driver.value]),
    ),
  },
  'driver-light': {
    'color.bg': '#FAFAF8',
    'color.surface': '#FFFFFF',
    'color.fg': '#1C1C1A',
    'color.muted': '#73736E',
    'color.action': '#2F6F4F',
    'color.actionInk': '#FFFFFF',
    'color.danger': '#B42318',
    'color.dangerInk': '#FFFFFF',
    'color.line': '#E0E2D9',
    'color.mapBg': '#F1F2ED',
    'color.mapGrid': '#E0E2D9',
    'color.route': '#2F6F4F',
    ...Object.fromEntries(
      Object.entries(ALLOWED_OVERRIDES).map(([path, values]) => [path, values['driver-light'].value]),
    ),
  },
  'driver-dark': {
    'color.bg': '#171816',
    'color.surface': '#22231F',
    'color.fg': '#F4F4EF',
    'color.muted': '#A6A79F',
    'color.action': '#7BC47F',
    'color.actionInk': '#10240F',
    'color.danger': '#F97066',
    'color.dangerInk': '#171816',
    'color.line': '#30322C',
    'color.mapBg': '#1B1C19',
    'color.mapGrid': '#30322C',
    'color.route': '#7BC47F',
    ...Object.fromEntries(
      Object.entries(ALLOWED_OVERRIDES).map(([path, values]) => [path, values['driver-dark'].value]),
    ),
  },
};

const failures = [];
const fail = (message) => failures.push(message);

let primitiveLeaves = [];
console.log('[base syntax]');
try {
  primitiveLeaves = tokenLeaves(base);
} catch (error) {
  fail(`base: ${error.message}`);
}
const primitivePaths = new Set(primitiveLeaves.map(({ path }) => path));
const primitiveTypes = new Map(primitiveLeaves.map(({ path, type }) => [path, type]));
const semanticPaths = {};

for (const role of Object.keys(roles)) {
  console.log(`\n[${role}]`);
  let rawCount = 0;
  let aliasCount = 0;
  let leaves;
  try {
    leaves = tokenLeaves(roles[role]);
  } catch (error) {
    fail(`${role}: ${error.message}`);
    semanticPaths[role] = new Set();
    continue;
  }

  for (const leaf of leaves) {
    const { path, value, type } = leaf;
    if (primitivePaths.has(path)) {
      fail(`${role}: role file shadows primitive "${path}"`);
      continue;
    }
    if (Object.hasOwn(ALLOWED_OVERRIDES, path)) {
      const expected = ALLOWED_OVERRIDES[path][role];
      if (value !== expected.value || type !== expected.type) {
        fail(
          `${role}: ${path} must be ${JSON.stringify(expected.value)} (${expected.type}), got ${JSON.stringify(value)} (${type})`,
        );
      } else {
        rawCount += 1;
      }
      continue;
    }
    if (typeof value === 'string' && ALIAS.test(value)) {
      const ref = value.match(ALIAS)[1];
      if (!primitivePaths.has(ref)) {
        fail(`${role}: ${path} aliases "${ref}", which is not a base.json primitive`);
      } else if (type && primitiveTypes.get(ref) && type !== primitiveTypes.get(ref)) {
        fail(
          `${role}: ${path} type drift — ${type} alias points to ${ref} (${primitiveTypes.get(ref)})`,
        );
      } else {
        aliasCount += 1;
      }
      continue;
    }
    fail(
      `${role}: raw value ${JSON.stringify(value)} at "${path}" — role files may only alias primitives (allowed raw paths: ${Object.keys(ALLOWED_OVERRIDES).join(', ')})`,
    );
  }

  semanticPaths[role] = new Set(leaves.map(({ path }) => path));
  console.log(`  ${aliasCount} primitive aliases, ${rawCount} locked overrides`);
}

const roleNames = Object.keys(roles);
for (const a of roleNames) {
  for (const b of roleNames) {
    if (a === b) continue;
    for (const path of semanticPaths[a]) {
      if (!semanticPaths[b].has(path)) fail(`semantic path "${path}" exists in ${a} but not ${b}`);
    }
  }
}

console.log('\n[primitive parity]');
let resolved;
try {
  const baseValues = flattenValues(base);
  const roleValues = Object.fromEntries(
    roleNames.map((role) => [role, flattenValues(roles[role])]),
  );
  resolved = Object.fromEntries(
    roleNames.map((role) => [role, resolveAllValues({ ...baseValues, ...roleValues[role] })]),
  );
} catch (error) {
  fail(`token resolution: ${error.message}`);
}
if (resolved) {
  for (const { path, value } of primitiveLeaves) {
    const mismatches = roleNames.filter((role) =>
      JSON.stringify(resolved[role][path]) !== JSON.stringify(value),
    );
    if (mismatches.length > 0) {
      fail(`primitive drift at "${path}": base=${JSON.stringify(value)}; mismatched sets=${mismatches.join(', ')}`);
    }
  }
  if (failures.length === 0) {
    console.log(`  PASS  ${primitiveLeaves.length} primitives identical in rider + driver`);
  }

  console.log('\n[locked semantic values]');
  for (const role of Object.keys(EXPECTED_SEMANTICS)) {
    for (const [path, expected] of Object.entries(EXPECTED_SEMANTICS[role])) {
      const actual = resolved[role][path];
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
