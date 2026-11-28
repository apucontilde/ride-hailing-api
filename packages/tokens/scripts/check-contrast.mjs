/**
 * design:check — WCAG AA contrast + minimum touch targets for both roles.
 *
 * Reads the token sources directly (no build required) and resolves aliases
 * with the same `{path.to.token}` syntax Style Dictionary uses.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (name) => JSON.parse(readFileSync(join(root, 'src', name), 'utf8'));
const ALIAS = /^\{([^{}]+)\}$/;
const HEX = /^#[0-9a-f]{6}$/i;

const base = read('base.json');
const roles = { rider: read('rider.json'), driver: read('driver.json') };

const pathGet = (obj, path) =>
  path.split('.').reduce((node, key) => (node == null ? undefined : node[key]), obj);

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

function luminance(hex) {
  if (!HEX.test(hex)) throw new Error(`Expected 6-digit hex color, got ${JSON.stringify(hex)}`);
  const [r, g, b] = hex
    .slice(1)
    .match(/../g)
    .map((part) => {
      const c = parseInt(part, 16) / 255;
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(fg, bg) {
  const a = luminance(fg);
  const b = luminance(bg);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

// Normal text needs 4.5:1; large text and non-text UI affordances need 3:1.
const PAIRS = [
  ['fg / bg', 'color.fg', 'color.bg', 4.5],
  ['fg / surface', 'color.fg', 'color.surface', 4.5],
  ['muted / bg', 'color.muted', 'color.bg', 4.5],
  ['muted / surface', 'color.muted', 'color.surface', 4.5],
  ['actionInk / action', 'color.actionInk', 'color.action', 4.5],
  ['action / bg', 'color.action', 'color.bg', 3],
  ['action / surface', 'color.action', 'color.surface', 3],
];
const MIN_TOUCH = { rider: 48, driver: 56 };

const failures = [];
const check = (label, actual, minimum, suffix = ':1') => {
  const ok = actual >= minimum;
  console.log(
    `  ${ok ? 'PASS' : 'FAIL'}  ${label.padEnd(22)} ${actual.toFixed(2)}${suffix} (min ${minimum}${suffix})`,
  );
  if (!ok) failures.push(`${label}: ${actual.toFixed(2)}${suffix} < ${minimum}${suffix}`);
};

for (const role of Object.keys(roles)) {
  console.log(`\n[${role}]`);
  let tokens;
  try {
    tokens = resolveAll(merge(structuredClone(base), roles[role]));
  } catch (error) {
    failures.push(`${role}: ${error.message}`);
    console.log(`  FAIL  token resolution: ${error.message}`);
    continue;
  }

  for (const [label, fgPath, bgPath, minimum] of PAIRS) {
    const fg = pathGet(tokens, fgPath);
    const bg = pathGet(tokens, bgPath);
    if (typeof fg !== 'string' || typeof bg !== 'string') {
      failures.push(`${role} ${label}: missing color token (${fgPath}, ${bgPath})`);
      console.log(`  FAIL  ${label.padEnd(22)} missing token`);
      continue;
    }
    try {
      check(label, contrast(fg, bg), minimum);
    } catch (error) {
      failures.push(`${role} ${label}: ${error.message}`);
      console.log(`  FAIL  ${label.padEnd(22)} ${error.message}`);
    }
  }

  const touch = pathGet(roles[role], 'size.touchMin');
  const px = typeof touch === 'string' ? Number.parseFloat(touch) : Number.NaN;
  check('touch target', px, MIN_TOUCH[role], 'px');
}

if (failures.length > 0) {
  console.error(`\ndesign:check FAILED (${failures.length}):\n- ${failures.join('\n- ')}`);
  process.exitCode = 1;
} else {
  console.log('\ndesign:check OK — WCAG AA contrast and touch targets pass for rider + driver.');
}
