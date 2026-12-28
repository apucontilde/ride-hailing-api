#!/usr/bin/env node
// Zero-dependency generator: docs/swagger.json -> src/generated/{schemas,types,operations}.ts
//
// The checked-in output is regenerated with `npm run api:generate`. It is
// verified byte-for-byte by `npm run api:check`. Do not hand-edit generated
// files. Spec gaps and the tooling-only overlays are listed in the manifest and
// in src/generation/overlays.mjs; no Go handler or wire contract is changed.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  definitions as overlayDefinitions,
  definitionPatches,
  operations as overlayOperations,
  KNOWN_SPEC_GAPS,
} from '../src/generation/overlays.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..', '..', '..');
const SPEC_PATH = join(ROOT, 'docs', 'swagger.json');
const OVERLAY_PATH = join(HERE, '..', 'src', 'generation', 'overlays.mjs');
const OUT_DIR = join(HERE, '..', 'src', 'generated');
const METHODS = new Set(['get', 'post', 'put', 'delete', 'patch']);

const sha256 = (text) => createHash('sha256').update(text).digest('hex');
const str = (value) => JSON.stringify(String(value));

function pascal(name) {
  const parts = String(name).split(/[^A-Za-z0-9]+/).filter(Boolean);
  return parts.map((part) => part[0].toUpperCase() + part.slice(1)).join('');
}

function methodName(rawId) {
  // Raw ids look like "postAuth-login", "getDriver-rides-ByID-status" or
  // "deleteDevices-ByID": the HTTP verb is glued to the first resource word,
  // so peel it off before pascalizing the remaining segments.
  const raw = String(rawId);
  const verb = ['get', 'post', 'put', 'delete', 'patch'].find((candidate) => raw.toLowerCase().startsWith(candidate));
  const rest = verb ? raw.slice(verb.length) : raw;
  const parts = rest.split(/[^A-Za-z0-9]+/).filter(Boolean);
  const special = { ByID: 'ById', ID: 'Id', SOS: 'Sos', ETA: 'Eta' };
  const body = parts.map((part) => {
    if (special[part]) return special[part];
    const canonical = part.toLowerCase();
    return canonical[0].toUpperCase() + canonical.slice(1);
  }).join('');
  return (verb ?? 'call') + body || 'operation';
}

function refName(ref) {
  return pascal(String(ref).split('/').pop());
}

// MSW (used by @ride-hailing/test-kit) matches ":param" segments; Swagger
// paths use "{param}". Descriptors carry the MSW form so handlers can match,
// while ApiClientBase substitutes both forms before a request is made — the
// wire path sent to the Go API is unchanged.
function operationPath(specPath) {
  return specPath.replace(/\{([^}]+)\}/g, ':$1');
}

function collectRefs(node, found) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const item of node) collectRefs(item, found);
    return;
  }
  if (typeof node.$ref === 'string') found.add(refName(node.$ref));
  for (const value of Object.values(node)) collectRefs(value, found);
}

// Swagger keys are raw names ("model.DeviceToken"); emitted schemas are
// PascalCased ("ModelDeviceTokenSchema"). Build the dependency graph in the
// emitted namespace — comparing raw keys against PascalCase refs drops every
// edge and leaves forward references that throw at module evaluation time.
function definitionDependencies(definitions) {
  const known = new Set(Object.keys(definitions).map(pascal));
  const deps = new Map();
  for (const [rawName, schema] of Object.entries(definitions)) {
    const found = new Set();
    collectRefs(schema, found);
    deps.set(pascal(rawName), [...found].filter((dep) => known.has(dep)));
  }
  return deps;
}

function cyclicDefinitions(definitions) {
  const deps = definitionDependencies(definitions);
  const index = new Map();
  const low = new Map();
  const stack = [];
  const onStack = new Set();
  const cyclic = new Set();
  let nextIndex = 0;

  // Tarjan SCC: a dependency cycle cannot be topologically ordered, so every
  // member of a cyclic component (not only the DFS back-edge target) must be
  // referenced through z.lazy. Otherwise a member declared first would read a
  // later member's const while it is still in the temporal dead zone.
  const connect = (name) => {
    index.set(name, nextIndex);
    low.set(name, nextIndex);
    nextIndex += 1;
    stack.push(name);
    onStack.add(name);
    for (const dep of deps.get(name) ?? []) {
      if (!index.has(dep)) {
        connect(dep);
        low.set(name, Math.min(low.get(name), low.get(dep)));
      } else if (onStack.has(dep)) {
        low.set(name, Math.min(low.get(name), index.get(dep)));
      }
    }
    if (low.get(name) !== index.get(name)) return;
    const component = [];
    let member;
    do {
      member = stack.pop();
      onStack.delete(member);
      component.push(member);
    } while (member !== name);
    if (component.length > 1 || (deps.get(name) ?? []).includes(name)) {
      for (const member of component) cyclic.add(member);
    }
  };
  for (const name of deps.keys()) if (!index.has(name)) connect(name);
  return cyclic;
}

function definitionOrder(definitions) {
  const deps = definitionDependencies(definitions);
  const byName = new Map(Object.entries(definitions).map(([rawName, schema]) => {
    const name = pascal(rawName);
    return [name, { name, schema }];
  }));
  if (byName.size !== Object.keys(definitions).length) throw new Error('definition name collision after pascalization');
  const ordered = [];
  const state = new Set();
  const visit = (name) => {
    if (state.has(name)) return;
    state.add(name);
    for (const dep of deps.get(name) ?? []) visit(dep);
    ordered.push(byName.get(name));
  };
  for (const name of byName.keys()) visit(name);
  return ordered;
}

// Guard against a future generator regression: every non-lazy reference must
// point at a schema declared earlier in the emitted module.
function assertNoEagerForwardRefs(definitions, order, cyclic) {
  const positions = new Map(order.map((entry, index) => [entry.name, index]));
  const deps = definitionDependencies(definitions);
  for (const { name } of order) {
    for (const dep of deps.get(name) ?? []) {
      if (positions.get(dep) > positions.get(name) && !cyclic.has(dep)) {
        throw new Error(`${name}Schema references ${dep}Schema before its declaration without z.lazy`);
      }
    }
  }
}

function descriptionComment(text) {
  if (typeof text !== 'string' || text.trim() === '') return '';
  const lines = text.replaceAll('*/', '* /').split('\n').map((line) => line.trim());
  return `/**\n${lines.map((line) => ` * ${line}`).join('\n')}\n */\n`;
}

function isNullSchema(schema) {
  if (!schema || typeof schema !== 'object') return false;
  return schema.type === 'null' || (Array.isArray(schema.type) && schema.type.length === 1 && schema.type[0] === 'null');
}

function schemaExpr(schema, ctx) {
  if (!schema || typeof schema !== 'object') return 'z.unknown()';

  // OpenAPI 3.1 expresses nullability as a type union or `anyOf`/`oneOf` with
  // a null branch. Collapse the common two-branch form to Zod `.nullable()`.
  const union = Array.isArray(schema.anyOf) ? schema.anyOf : Array.isArray(schema.oneOf) ? schema.oneOf : null;
  if (union && union.length > 0) {
    const nonNull = union.filter((part) => !isNullSchema(part));
    const hasNull = nonNull.length !== union.length;
    if (nonNull.length === 0) return 'z.null()';
    let expr = nonNull.length === 1 ? schemaExpr(nonNull[0], ctx) : `z.union([${nonNull.map((part) => schemaExpr(part, ctx)).join(', ')}])`;
    return hasNull ? `${expr}.nullable()` : expr;
  }

  const rawType = schema.type;
  const typeList = Array.isArray(rawType) ? rawType : null;
  const nullable = (typeList && typeList.includes('null')) || schema['x-nullable'] === true || schema.nullable === true;
  const nonNullTypes = typeList ? typeList.filter((type) => type !== 'null') : null;
  let expr;
  if (nonNullTypes && nonNullTypes.length === 1) {
    expr = schemaExprInner({ ...schema, type: nonNullTypes[0] }, ctx);
  } else if (nonNullTypes && nonNullTypes.length > 1) {
    const parts = nonNullTypes.map((type) => schemaExprInner({ ...schema, type }, ctx));
    expr = parts.length === 1 ? parts[0] : `z.union([${parts.join(', ')}])`;
  } else {
    expr = schemaExprInner(schema, ctx);
  }
  return nullable ? `${expr}.nullable()` : expr;
}

function schemaExprInner(schema, ctx) {
  if (!schema || typeof schema !== 'object') return 'z.unknown()';

  if (Array.isArray(schema.allOf) && schema.allOf.length > 0) {
    const parts = schema.allOf.map((part) => schemaExpr(part, ctx));
    return parts.slice(1).reduce((acc, part) => `z.intersection(${acc}, ${part})`, parts[0]);
  }

  if (typeof schema.$ref === 'string') {
    const name = refName(schema.$ref);
    const target = `${ctx.refPrefix ?? ''}${name}Schema`;
    return ctx.cyclic.has(name) ? `z.lazy(() => ${target})` : target;
  }

  if (Array.isArray(schema.enum) && schema.enum.length > 0) {
    return `z.enum([${schema.enum.map(str).join(', ')}])`;
  }

  if (schema.type === 'array') {
    return `z.array(${schemaExpr(schema.items ?? {}, ctx)})`;
  }

  if (schema.type === 'object' || schema.properties || schema.additionalProperties) {
    const properties = schema.properties ?? {};
    const required = new Set(schema.required ?? []);
    const entries = Object.entries(properties).map(([key, value]) => {
      const base = schemaExpr(value, ctx);
      return `  ${str(key)}: ${required.has(key) ? base : `${base}.optional()`},`;
    });
    const additional = schema.additionalProperties;
    // catchall(z.unknown()) preserves additive wire fields (is_estimate, legs,
    // fare_currency, future fields) instead of silently stripping them.
    const rest = additional && typeof additional === 'object' ? schemaExpr(additional, ctx) : 'z.unknown()';
    if (entries.length === 0) return `z.record(z.string(), ${rest})`;
    return `z.object({\n${entries.join('\n')}\n}).catchall(${rest})`;
  }

  switch (schema.type) {
    case 'string': {
      let expr = 'z.string()';
      if (typeof schema.minLength === 'number') expr += `.min(${schema.minLength})`;
      if (schema.format === 'date-time' || schema.format === 'date') {
        // Go emits RFC3339 strings; keep them opaque rather than guessing a parser.
        return expr;
      }
      return expr;
    }
    case 'integer':
      return 'z.number().int()';
    case 'number':
      return 'z.number()';
    case 'boolean':
      return 'z.boolean()';
    case 'null':
      return 'z.null()';
    default:
      return 'z.unknown()';
  }
}

function tsType(param) {
  const rawType = param.schema?.type ?? param.type ?? 'string';
  const type = Array.isArray(rawType) ? (rawType.find((entry) => entry !== 'null') ?? 'string') : rawType;
  if (type === 'number' || type === 'integer') return 'number';
  if (type === 'boolean') return 'boolean';
  if (type === 'array') return 'Array<unknown>';
  if (type === 'object') return 'Record<string, unknown>';
  return 'string';
}

function bodyType(param) {
  const schema = param?.schema;
  if (schema?.$ref) return `types.${refName(schema.$ref)}`;
  if (schema?.type === 'object' && (schema.properties || schema.additionalProperties)) return 'Record<string, unknown>';
  return 'unknown';
}

function applyOverlays(spec) {
  const components = spec.components ?? {};
  const definitions = { ...(components.schemas ?? {}), ...overlayDefinitions };
  for (const [name, patch] of Object.entries(definitionPatches)) {
    if (!definitions[name]) throw new Error(`definition patch targets unknown definition: ${name}`);
    definitions[name] = patch(definitions[name]);
  }
  let patched = 0;
  for (const [operationId, patch] of Object.entries(overlayOperations)) {
    let found = false;
    for (const item of Object.values(spec.paths ?? {})) {
      for (const operation of Object.values(item)) {
        if (!operation || typeof operation !== 'object' || operation.operationId !== operationId) continue;
        const { responses: responsePatch, ...rest } = structuredClone(patch);
        Object.assign(operation, rest);
        if (responsePatch && typeof responsePatch === 'object') {
          operation.responses = { ...(operation.responses ?? {}), ...responsePatch };
        }
        found = true;
        patched += 1;
      }
    }
    if (!found) throw new Error(`overlay targets unknown operationId: ${operationId}`);
  }

  let errorDefaults = 0;
  for (const item of Object.values(spec.paths ?? {})) {
    for (const operation of Object.values(item)) {
      if (!operation || typeof operation !== 'object') continue;
      const responses = operation.responses ?? (operation.responses = {});
      const hasError = Object.keys(responses).some((code) => /^[45]\d\d$/.test(code));
      if (!hasError) {
        responses.default = {
          description: 'Error envelope (injected by client generation, not a server change)',
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/handler.ErrorResponse' },
            },
          },
        };
        errorDefaults += 1;
      }
    }
  }
  return { spec: { ...spec, components: { ...components, schemas: definitions } }, patched, errorDefaults };
}

function operationsFrom(spec) {
  const list = [];
  for (const [path, item] of Object.entries(spec.paths ?? {})) {
    for (const [method, raw] of Object.entries(item)) {
      if (!METHODS.has(method) || !raw || typeof raw !== 'object') continue;
      const rawId = raw.operationId ?? `${method}${pascal(path)}`;
      const name = methodName(rawId);
      list.push({ path, method: method.toUpperCase(), rawId, name, operation: raw });
    }
  }
  list.sort((a, b) => a.name.localeCompare(b.name));
  const seen = new Map();
  for (const op of list) {
    if (seen.has(op.name)) {
      throw new Error(`duplicate generated method name ${op.name}: ${seen.get(op.name)} and ${op.rawId}`);
    }
    seen.set(op.name, op.rawId);
  }
  return list;
}

function responseSchema(response) {
  const content = response?.content;
  if (!content || typeof content !== 'object') return null;
  const media = content['application/json'] ?? Object.values(content).find((entry) => entry?.schema);
  return media?.schema ?? null;
}

function successOf(operation) {
  const codes = Object.entries(operation.responses ?? {})
    .filter(([code]) => /^2\d\d$/.test(code))
    .map(([code, response]) => ({ code: Number(code), response }))
    .sort((a, b) => a.code - b.code);
  const withSchema = codes.find((entry) => responseSchema(entry.response));
  return {
    statuses: codes.map((entry) => entry.code),
    schema: responseSchema(withSchema?.response),
  };
}

function requestParts(operation) {
  const params = Array.isArray(operation.parameters) ? operation.parameters : [];
  const requestBody = operation.requestBody;
  const bodyContent = requestBody?.content ?? {};
  const bodyMedia = bodyContent['application/json'] ?? Object.values(bodyContent).find((entry) => entry?.schema);
  const body = bodyMedia?.schema ? { schema: bodyMedia.schema, required: requestBody.required === true } : null;
  const pathParams = params.filter((param) => param.in === 'path');
  const queryParams = paramFilter(params, 'query');
  const headerParams = paramFilter(params, 'header');
  return { body, pathParams, queryParams, headerParams };
}

function paramFilter(params, where) {
  return params.filter((param) => param.in === where && typeof param.name === 'string');
}

function argsType(parts) {
  const fields = [];
  for (const param of parts.pathParams) fields.push(`    ${str(param.name)}: ${tsType(param)},`);
  for (const param of parts.queryParams) {
    fields.push(`    ${str(param.name)}${param.required ? '' : '?'}: ${tsType(param)},`);
  }
  if (parts.body) fields.push(`    body: ${bodyType(parts.body)},`);
  if (parts.headerParams.length > 0) fields.push('    headers?: Record<string, string>,');
  if (fields.length === 0) return null;
  return `{\n${fields.join('\n')}\n  }`;
}

function renderSchemas(order, ctx, specHash) {
  const lines = [
    '// GENERATED FILE — DO NOT EDIT.',
    `// Source: docs/swagger.json (sha256 ${specHash.slice(0, 16)}…).`,
    '// Regenerate with: npm run api:generate. Verified by: npm run api:check.',
    '',
    "import { z } from 'zod';",
    '',
  ];
  for (const { name, schema } of order) {
    lines.push(descriptionComment(schema.description ?? ''));
    lines.push(`export const ${name}Schema = ${schemaExpr(schema, ctx)};`);
    lines.push('');
  }
  // Historical lower-camel imports (handlerEstimateSchema, etc.) are aliases
  // of the PascalCase exports, never separate schemas with separate state.
  const canonical = new Set(order.map(({ name }) => `${name}Schema`));
  for (const { name } of order) {
    const alias = `${name[0].toLowerCase()}${name.slice(1)}Schema`;
    if (canonical.has(alias)) throw new Error(`schema alias collides with a generated export: ${alias}`);
    lines.push(`export const ${alias} = ${name}Schema;`);
  }
  lines.push('');
  lines.push('// Stable alias used by the transport error parser.');
  lines.push('export const errorResponseSchema = HandlerErrorResponseSchema;');
  lines.push('');
  return lines.join('\n');
}

function renderTypes(order) {
  const lines = [
    '// GENERATED FILE — DO NOT EDIT.',
    '// Regenerate with: npm run api:generate. Verified by: npm run api:check.',
    '',
    "import type { z } from 'zod';",
    "import * as schemas from './schemas.js';",
    '',
  ];
  for (const { name } of order) {
    lines.push(`export type ${name} = z.infer<typeof schemas.${name}Schema>;`);
  }
  lines.push('');
  lines.push('// Convenience aliases for the domain names used by the thin loop.');
  const aliases = [
    ['Ride', 'ModelRide'],
    ['RideStop', 'ModelRideStop'],
    ['Estimate', 'HandlerEstimate'],
    ['EstimateLeg', 'HandlerEstimateLeg'],
    ['ErrorEnvelope', 'HandlerErrorResponse'],
    ['ErrorDetail', 'HandlerErrorDetail'],
    ['NavigationRoute', 'HandlerNavigationRouteResponse'],
    ['Eta', 'HandlerEstimatesETAResponse'],
    ['Receipt', 'HandlerRideReceiptResponse'],
    ['RideWithStops', 'HandlerRideWithStopsResponse'],
    ['Earnings', 'ClientEarnings'],
    ['EarningsSummary', 'ClientEarningsSummary'],
    ['WithdrawalResponse', 'ClientWithdrawalResponse'],
    ['PaymentMethod', 'ModelPaymentMethod'],
    ['RideTip', 'ModelRideTip'],
    ['PaymentMethodListResponse', 'HandlerPaymentMethodListResponse'],
    ['PaymentMethodResponse', 'HandlerPaymentMethodResponse'],
    ['PreferencesResponse', 'HandlerPreferencesResponse'],
    ['TipResponse', 'HandlerTipResponse'],
    ['PaymentAttemptResponse', 'HandlerPaymentAttemptResponse'],
  ];
  const names = new Set(order.map((entry) => entry.name));
  for (const [alias, target] of aliases) {
    if (names.has(target)) lines.push(`export type ${alias} = ${target};`);
  }
  lines.push('');
  return lines.join('\n');
}

function renderErrors(spec, specHash) {
  const registry = spec['x-error-registry'];
  if (!registry || !Array.isArray(registry.codes) || registry.codes.length === 0) {
    throw new Error('docs/swagger.json is missing x-error-registry.codes (run: go run ./cmd/openapi docs/swagger.json)');
  }
  const entries = [...registry.codes].sort((a, b) => String(a.code).localeCompare(String(b.code)));
  const lines = [
    '// GENERATED FILE — DO NOT EDIT.',
    `// Source: docs/swagger.json x-error-registry (version ${registry.version}, sha256 ${specHash.slice(0, 16)}…).`,
    '// Regenerate with: npm run api:generate. Verified by: npm run api:check.',
    '',
    `export const ERROR_REGISTRY_VERSION = ${str(registry.version)};`,
    '',
    'export const ERROR_REGISTRY = {',
  ];
  for (const entry of entries) {
    lines.push(`  ${str(entry.code)}: {`);
    lines.push(`    httpStatus: ${Number(entry.http_status)},`);
    lines.push(`    retryable: ${entry.retryable ? 'true' : 'false'},`);
    lines.push(`    messageShape: ${str(entry.message_shape)},`);
    lines.push(`    description: ${str(entry.description)},`);
    lines.push(`    metadataSchema: ${JSON.stringify(entry.metadata_schema ?? { type: 'object', additionalProperties: false })},`);
    lines.push('  },');
  }
  lines.push('} as const;');
  lines.push('');
  lines.push('export type ErrorCode = keyof typeof ERROR_REGISTRY;');
  lines.push('');
  lines.push('export function isRegisteredErrorCode(code: string): code is ErrorCode {');
  lines.push('  return Object.prototype.hasOwnProperty.call(ERROR_REGISTRY, code);');
  lines.push('}');
  lines.push('');
  lines.push('/** Registry-driven retryability; undefined means the code is not registered (caller may fall back to status). */');
  lines.push('export function isRetryableErrorCode(code: string): boolean | undefined {');
  lines.push('  if (!isRegisteredErrorCode(code)) return undefined;');
  lines.push('  return ERROR_REGISTRY[code].retryable;');
  lines.push('}');
  lines.push('');
  return lines.join('\n');
}

function idempotencyKeyRequired(operation) {
  const params = Array.isArray(operation.parameters) ? operation.parameters : [];
  return params.some((param) => param && param.in === 'header' && param.name === 'Idempotency-Key' && param.required === true);
}

function renderOperations(spec, ops, ctx) {
  const opCtx = { ...ctx, refPrefix: 'schemas.' };
  const lines = [
    '// GENERATED FILE — DO NOT EDIT.',
    '// Regenerate with: npm run api:generate. Verified by: npm run api:check.',
    '',
    "import { z } from 'zod';",
    "import { ApiClientBase, defineOperation } from '../client.js';",
    "import type { ApiClientConfig, CallArgs, OperationDescriptor } from '../client.js';",
    "import * as schemas from './schemas.js';",
    "import type * as types from './types.js';",
    '',
    '/** Exact registered paths, keyed by generated method name. Intended for MSW handlers. */',
    'export const API_PATHS = {',
  ];
  for (const op of ops) lines.push(`  ${op.name}: ${str(operationPath(op.path))},`);
  lines.push('} as const;');
  lines.push('');
  lines.push('export const OPERATIONS = {');
  for (const op of ops) {
    const success = successOf(op.operation);
    const parts = requestParts(op.operation);
    const response = success.schema ? schemaExpr(success.schema, opCtx) : 'z.unknown()';
    const request = parts.body?.schema ? schemaExpr(parts.body.schema, opCtx) : null;
    const errorCodes = Object.keys(op.operation.responses ?? {})
      .filter((code) => /^[45]\d\d$/.test(code))
      .map(Number);
    const auth = Array.isArray(op.operation.security) && op.operation.security.length > 0;
    lines.push(`  /** ${op.method} ${op.path} — spec operationId: ${op.rawId} */`);
    lines.push(`  ${op.name}: defineOperation({`);
    lines.push(`    id: ${str(op.name)},`);
    lines.push(`    specOperationId: ${str(op.rawId)},`);
    lines.push(`    method: ${str(op.method)},`);
    lines.push(`    path: ${str(operationPath(op.path))},`);
    lines.push(`    successStatuses: [${success.statuses.join(', ')}],`);
    lines.push(`    errorStatuses: [${errorCodes.join(', ')}],`);
    lines.push(`    auth: ${auth},`);
    if (idempotencyKeyRequired(op.operation)) lines.push('    idempotencyKeyRequired: true,');
    if (request) lines.push(`    requestBodySchema: ${request},`);
    lines.push(`    response: ${response},`);
    lines.push('  }),');
  }
  lines.push('} as const;');
  lines.push('');
  lines.push('export type OperationId = keyof typeof OPERATIONS;');
  lines.push('');
  lines.push('export class ApiClient {');
  lines.push('  private readonly base: ApiClientBase;');
  lines.push('');
  lines.push('  constructor(config: ApiClientConfig) {');
  lines.push('    this.base = new ApiClientBase(config);');
  lines.push('  }');
  lines.push('');
  for (const op of ops) {
    const parts = requestParts(op.operation);
    const success = successOf(op.operation);
    const responseType = success.schema ? refOrInlineType(success.schema, ctx) : 'unknown';
    const typeAlias = argsType(parts);
    const callArgs = [
      parts.body ? 'body: args.body' : null,
      parts.pathParams.length ? `path: { ${parts.pathParams.map((p) => `${str(p.name)}: String(args${propAccess(p.name)})`).join(', ')} }` : null,
      parts.queryParams.length ? `query: { ${parts.queryParams.map((p) => `${str(p.name)}: args${propAccess(p.name)}`).join(', ')} }` : null,
      parts.headerParams.length ? 'headers: args.headers' : null,
    ].filter(Boolean);
    lines.push(`  /** ${op.method} ${op.path} */`);
    if (typeAlias) {
      lines.push(`  ${op.name}(args: ${typeAlias}, init?: RequestInit): Promise<${responseType}> {`);
    } else {
      lines.push(`  ${op.name}(init?: RequestInit): Promise<${responseType}> {`);
    }
    lines.push(`    return this.call(OPERATIONS.${op.name}, { ${callArgs.join(', ')} }, init);`);
    lines.push('  }');
    lines.push('');
  }
  lines.push('  private call<T>(operation: OperationDescriptor<T>, args: CallArgs, init?: RequestInit): Promise<T> {');
  lines.push('    return this.base.call(operation, args, init);');
  lines.push('  }');
  lines.push('}');
  lines.push('');
  lines.push('export function createApiClient(config: ApiClientConfig): ApiClient {');
  lines.push('  return new ApiClient(config);');
  lines.push('}');
  lines.push('');
  return lines.join('\n');
}

function propAccess(name) {
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name) ? `.${name}` : `[${str(name)}]`;
}

function refOrInlineType(schema, ctx) {
  // z.infer types live in types.ts; qualify them so method signatures compile
  // in operations.ts instead of referencing bare, unimported type names.
  if (schema?.$ref) return `types.${refName(schema.$ref)}`;
  const rawType = schema?.type;
  const type = Array.isArray(rawType) ? rawType.find((entry) => entry !== 'null') : rawType;
  if (type === 'string') return 'string';
  if (type === 'number' || type === 'integer') return 'number';
  if (type === 'boolean') return 'boolean';
  if (type === 'array') return 'Array<unknown>';
  if (type === 'object') return 'Record<string, unknown>';
  // Inline untyped success schemas stay `unknown` until the server declares a
  // named definition (no invented contract).
  void ctx;
  return 'unknown';
}

export function generate(specText = readFileSync(SPEC_PATH, 'utf8')) {
  const specHash = sha256(specText);
  const overlayHash = sha256(readFileSync(OVERLAY_PATH, 'utf8'));
  const parsed = JSON.parse(specText);
  if (!String(parsed.openapi ?? '').startsWith('3.1')) {
    throw new Error(`expected OpenAPI 3.1 spec, got ${parsed.openapi ?? parsed.swagger ?? 'unknown'}`);
  }
  const { spec, patched, errorDefaults } = applyOverlays(parsed);
  const definitions = spec.components?.schemas ?? {};
  const ctx = { cyclic: cyclicDefinitions(definitions) };
  const order = definitionOrder(definitions);
  assertNoEagerForwardRefs(definitions, order, ctx.cyclic);
  const ops = operationsFrom(spec);
  const errorRegistry = spec['x-error-registry'] ?? {};
  const idempotencyRequiredOps = ops.filter((op) => idempotencyKeyRequired(op.operation)).map((op) => op.name);

  const files = {
    'errors.ts': renderErrors(spec, specHash),
    'schemas.ts': renderSchemas(order, ctx, specHash),
    'types.ts': renderTypes(order),
    'operations.ts': renderOperations(spec, ops, ctx),
    'manifest.json': `${JSON.stringify({
      generator: 'packages/api-client/scripts/generate.mjs',
      source: 'docs/swagger.json',
      sourceSha256: specHash,
      overlaysSha256: overlayHash,
      specVersion: parsed.openapi,
      definitionCount: Object.keys(definitions).length,
      operationCount: ops.length,
      errorRegistryVersion: errorRegistry.version ?? null,
      errorCodeCount: Array.isArray(errorRegistry.codes) ? errorRegistry.codes.length : 0,
      idempotencyRequiredOperations: idempotencyRequiredOps,
      overlayPatches: patched,
      injectedErrorDefaults: errorDefaults,
      cyclicDefinitionRefs: [...ctx.cyclic],
      knownGaps: KNOWN_SPEC_GAPS,
      generatedFiles: ['errors.ts', 'schemas.ts', 'types.ts', 'operations.ts'],
    }, null, 2)}\n`,
  };

  const byName = new Map(Object.entries(definitions).map(([raw, schema]) => [pascal(raw), schema]));
  if (byName.size !== Object.keys(definitions).length) throw new Error('definition name collision after pascalization');
  return files;
}

function main() {
  const files = generate();
  mkdirSync(OUT_DIR, { recursive: true });
  for (const [name, content] of Object.entries(files)) {
    writeFileSync(join(OUT_DIR, name), content, 'utf8');
    console.log(`generated packages/api-client/src/generated/${name}`);
  }
  const manifest = JSON.parse(files['manifest.json']);
  console.log(`openapi: ${manifest.operationCount} operations, ${manifest.definitionCount} definitions, ${manifest.errorCodeCount} error codes, ${manifest.idempotencyRequiredOperations.length} required-idempotency ops, ${manifest.overlayPatches} overlays, ${manifest.injectedErrorDefaults} error defaults`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
