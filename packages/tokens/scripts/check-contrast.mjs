/**
 * design:check — WCAG AA contrast + minimum touch targets for both roles.
 *
 * Reads the token sources directly (no build required) and resolves DTCG
 * `{path.to.token}` aliases with the same rules as the Style Dictionary build.
 */
import { flattenValues, readTokens, resolveAllValues } from './token-utils.mjs';

const HEX = /^#[0-9a-f]{6}$/i;

const base = readTokens('base.json');
const roles = {
  'rider-light': readTokens('rider.json'),
  'rider-dark': readTokens('rider-dark.json'),
  'driver-light': readTokens('driver-light.json'),
  'driver-dark': readTokens('driver-dark.json'),
};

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
  ['fg / mapBg', 'color.fg', 'color.mapBg', 4.5],
  ['muted / bg', 'color.muted', 'color.bg', 4.5],
  ['muted / surface', 'color.muted', 'color.surface', 4.5],
  ['actionInk / action', 'color.actionInk', 'color.action', 4.5],
  ['dangerInk / danger', 'color.dangerInk', 'color.danger', 4.5],
  ['danger text / bg', 'color.danger', 'color.bg', 4.5],
  ['danger text / surface', 'color.danger', 'color.surface', 4.5],
  ['danger / bg', 'color.danger', 'color.bg', 3],
  ['danger / surface', 'color.danger', 'color.surface', 3],
  // Selected tier/payment rows render action-colored normal text.
  ['action text / bg', 'color.action', 'color.bg', 4.5],
  ['action text / surface', 'color.action', 'color.surface', 4.5],
  ['action / bg', 'color.action', 'color.bg', 3],
  ['action / surface', 'color.action', 'color.surface', 3],
  // Large text (display/title/heading scale) has a 3:1 floor.
  ['large fg / bg', 'color.fg', 'color.bg', 3],
  ['large fg / surface', 'color.fg', 'color.surface', 3],
  ['large action / surface', 'color.action', 'color.surface', 3],
];
const MIN_TOUCH = {
  'rider-light': 48,
  'rider-dark': 48,
  'driver-light': 56,
  'driver-dark': 56,
};

const failures = [];
const check = (label, actual, minimum, suffix = ':1') => {
  const ok = actual >= minimum;
  console.log(
    `  ${ok ? 'PASS' : 'FAIL'}  ${label.padEnd(22)} ${actual.toFixed(2)}${suffix} (min ${minimum}${suffix})`,
  );
  if (!ok) failures.push(`${label}: ${actual.toFixed(2)}${suffix} < ${minimum}${suffix}`);
};

let baseValues;
try {
  baseValues = flattenValues(base);
} catch (error) {
  console.error(`\ndesign:check FAILED (1):\n- base: ${error.message}`);
  process.exit(1);
}

for (const role of Object.keys(roles)) {
  console.log(`\n[${role}]`);
  let tokens;
  try {
    tokens = resolveAllValues({ ...baseValues, ...flattenValues(roles[role]) });
  } catch (error) {
    failures.push(`${role}: ${error.message}`);
    console.log(`  FAIL  token resolution: ${error.message}`);
    continue;
  }

  for (const [label, fgPath, bgPath, minimum] of PAIRS) {
    const fg = tokens[fgPath];
    const bg = tokens[bgPath];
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

  const touch = tokens['size.touchMin'];
  const px = typeof touch === 'string' ? Number.parseFloat(touch) : Number.NaN;
  check('touch target', px, MIN_TOUCH[role], 'px');
}

if (failures.length > 0) {
  console.error(`\ndesign:check FAILED (${failures.length}):\n- ${failures.join('\n- ')}`);
  process.exitCode = 1;
} else {
  console.log('\ndesign:check OK — WCAG AA contrast and touch targets pass for rider + driver.');
}
