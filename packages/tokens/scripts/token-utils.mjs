/**
 * Shared reader for Style Dictionary v5 DTCG token files.
 *
 * Leaves are shaped `{ "$value": ..., "$type": ... }` (group-level `$type` is
 * inherited). Aliases keep the `{path.to.token}` form. These helpers are used
 * by both gates so they resolve exactly the same source data the build does,
 * without importing Style Dictionary itself.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

export const ALIAS = /^\{([^{}]+)\}$/;
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

export function readTokens(name) {
  return JSON.parse(readFileSync(join(root, 'src', name), 'utf8'));
}

/**
 * Flatten token files into `[{ path, value, type, syntax }]`.
 * `syntax` is `dtcg`, `dtcg-inherited-type`, `legacy` or `primitive`, so gates
 * can reject non-DTCG leaves instead of silently mis-reading them.
 */
export function tokenLeaves(tokens, prefix = '', inheritedType) {
  const out = [];
  for (const [key, node] of Object.entries(tokens)) {
    if (key === '$type' || key === 'type') continue; // metadata, not a token leaf
    const path = prefix ? `${prefix}.${key}` : key;
    if (!isObject(node)) {
      out.push({ path, value: node, type: inheritedType, syntax: 'primitive' });
    } else if (Object.hasOwn(node, '$value')) {
      const type = node.$type ?? node.type ?? inheritedType;
      out.push({
        path,
        value: node.$value,
        type,
        syntax: node.$type ? 'dtcg' : 'dtcg-inherited-type',
      });
    } else if (Object.hasOwn(node, 'value') || Object.hasOwn(node, 'type')) {
      out.push({
        path,
        value: node.value,
        type: node.type ?? inheritedType,
        syntax: 'legacy',
      });
    } else {
      out.push(...tokenLeaves(node, path, node.$type ?? node.type ?? inheritedType));
    }
  }
  return out;
}

/** Flat dotted-path -> value map, used for alias resolution. */
export function flattenValues(tokens) {
  return Object.fromEntries(tokenLeaves(tokens).map(({ path, value }) => [path, value]));
}

function resolveOne(value, values, trail, stack) {
  if (typeof value !== 'string') return value;
  const match = value.match(ALIAS);
  if (!match) return value;
  const ref = match[1];
  if (stack.includes(ref)) throw new Error(`Circular alias at ${trail}: {${ref}}`);
  if (!Object.hasOwn(values, ref)) throw new Error(`Unresolved alias {${ref}} at ${trail}`);
  return resolveOne(values[ref], values, ref, [...stack, ref]);
}

/** Resolve every `{alias}` against the same flat map, with cycle detection. */
export function resolveAllValues(values) {
  const out = {};
  for (const [path, value] of Object.entries(values)) {
    out[path] = resolveOne(value, values, path, []);
  }
  return out;
}
