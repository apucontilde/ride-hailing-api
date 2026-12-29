#!/usr/bin/env node
// Dependency-free guard for the generated client: catches stale output,
// hand-edits, and regressions in the error / additive-field contract.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { generate } from './generate.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..', '..', '..');
const OUT_DIR = join(HERE, '..', 'src', 'generated');
const sha256 = (text) => createHash('sha256').update(text).digest('hex');

const problems = [];
const expected = generate();

for (const [name, content] of Object.entries(expected)) {
  const path = join(OUT_DIR, name);
  let actual;
  try {
    actual = readFileSync(path, 'utf8');
  } catch {
    problems.push(`${name} is missing`);
    continue;
  }
  if (actual !== content) problems.push(`${name} is stale or hand-edited (run: npm run api:generate)`);
}

const manifest = JSON.parse(expected['manifest.json']);
const legacySpecs = ['swagger.json', 'swagger.yaml']
  .map((name) => join(ROOT, 'docs', name))
  .filter((path) => existsSync(path));
if (legacySpecs.length > 0) {
  problems.push(`legacy docs/swagger.{json,yaml} files remain (${legacySpecs.length}); use docs/openapi.{json,yaml}`);
}
const specHash = sha256(readFileSync(join(ROOT, 'docs', 'openapi.json'), 'utf8'));
const overlayHash = sha256(readFileSync(join(HERE, '..', 'src', 'generation', 'overlays.mjs'), 'utf8'));
if (manifest.sourceSha256 !== specHash) problems.push('docs/openapi.json changed since generation');
if (manifest.overlaysSha256 !== overlayHash) problems.push('overlays.mjs changed since generation');
if (manifest.specVersion !== '3.1.0') problems.push(`manifest specVersion = ${manifest.specVersion}, want 3.1.0`);

function expectContains(file, needle) {
  let content;
  try {
    content = readFileSync(join(HERE, '..', 'src', file), 'utf8');
  } catch {
    problems.push(`${file} is missing`);
    return;
  }
  if (!content.includes(needle)) problems.push(`${file} is missing required contract token: ${needle}`);
}

// No generated compatibility aliases: schemas are canonical PascalCase
// exports only, and types are pure z.infer aliases of those schemas.
const schemaExportNames = [...expected['schemas.ts'].matchAll(/^export const ([A-Za-z0-9_]+) =/gm)]
  .map((match) => match[1]);
for (const name of schemaExportNames) {
  if (!/^[A-Z][A-Za-z0-9]*Schema$/.test(name)) {
    problems.push(`generated/schemas.ts emits non-canonical schema export: ${name}`);
  }
}
if (schemaExportNames.includes('errorResponseSchema')) {
  problems.push('generated/schemas.ts still emits the legacy errorResponseSchema alias');
}
for (const line of expected['types.ts'].split('\n')) {
  if (!line.startsWith('export type ')) continue;
  if (!/^export type [A-Z][A-Za-z0-9]* = z\.infer<typeof schemas\.[A-Z][A-Za-z0-9]*Schema>;$/.test(line)) {
    problems.push(`generated/types.ts emits non-canonical type alias: ${line.trim()}`);
  }
}

// Error contract, additive routing/price fields, and money units.
expectContains('generated/schemas.ts', 'export const HandlerErrorResponseSchema = z.object({');
expectContains('generated/errors.ts', 'export const ERROR_REGISTRY = {');
expectContains('generated/errors.ts', '"PAYMENT_UNAVAILABLE": {');
expectContains('generated/errors.ts', 'retryable: false');
expectContains('generated/errors.ts', 'export function isRetryableErrorCode');
expectContains('generated/schemas.ts', '"is_estimate": z.boolean().optional()');
expectContains('generated/schemas.ts', '"legs": z.array(HandlerEstimateLegSchema).optional()');
// ModelRide.FareCurrency is a *string: legacy rides carry JSON null here.
expectContains('generated/schemas.ts', '"fare_currency": z.string().nullable().optional()');
expectContains('generated/schemas.ts', '"total_ascent_m": z.number().optional()');
// Additive receipt breakdown (integer minor units) and optimistic versions.
expectContains('generated/schemas.ts', 'export const HandlerRideReceiptBreakdownSchema = z.object({');
expectContains('generated/schemas.ts', 'export const HandlerRideReceiptChargeLineSchema = z.object({');
expectContains('generated/schemas.ts', '"minor_unit_exponent": z.number().int()');
expectContains('generated/schemas.ts', '"lines": z.array(HandlerRideReceiptChargeLineSchema)');
expectContains('generated/schemas.ts', '"breakdown": HandlerRideReceiptBreakdownSchema.optional()');
expectContains('generated/schemas.ts', '"expected_version": z.number().int().nullable().optional()');
expectContains('generated/schemas.ts', '"version": z.number().int().optional()');
expectContains('generated/operations.ts', 'errorStatuses: [401, 404, 500]');
expectContains('generated/operations.ts', '"expected_version": args.expected_version');
expectContains('generated/operations.ts', '"/api/v1/navigation/route"');
expectContains('generated/operations.ts', '"/api/v1/estimates/price"');
expectContains('generated/operations.ts', 'response: schemas.HandlerNavigationRouteResponseSchema');
expectContains('generated/operations.ts', 'requestBodySchema: schemas.HandlerRideRequestSchema');
// Admin/support audit query (GET /api/v1/admin/audit-logs).
expectContains('generated/operations.ts', '"/api/v1/admin/audit-logs"');
expectContains('generated/operations.ts', 'errorStatuses: [401, 403, 422, 500]');
expectContains('generated/operations.ts', 'response: schemas.HandlerAuditLogListResponseSchema');
expectContains('generated/schemas.ts', 'export const HandlerAuditLogEntrySchema = z.object({');
expectContains('generated/schemas.ts', 'export const HandlerAuditLogListResponseSchema = z.object({');
expectContains('generated/schemas.ts', '"entries": z.array(HandlerAuditLogEntrySchema)');
expectContains('generated/schemas.ts', '"actor_id": z.string().nullable()');
expectContains('generated/schemas.ts', '"outcome": z.enum(["success", "denied", "failure", "system"])');
expectContains('generated/schemas.ts', '"metadata": z.record(z.string(), z.unknown())');
expectContains('client.ts', 'HandlerErrorResponseSchema.safeParse(body)');
expectContains('client.ts', 'isRetryableErrorCode(this.code)');
expectContains('client.ts', 'this.status >= 500 || this.status === 429');
expectContains('money.ts', 'cents / 100');
expectContains('ws.ts', 'etaSeconds !== 300');

// Error registry + idempotency contract gates.
if (!manifest.errorRegistryVersion) problems.push('manifest is missing the error registry version');
if (!(manifest.errorCodeCount > 0)) problems.push('manifest has no registered error codes');
for (const code of ['BAD_REQUEST', 'VALIDATION_ERROR', 'PAYMENT_UNAVAILABLE', 'RATE_LIMITED', 'INTERNAL']) {
  expectContains('generated/errors.ts', `"${code}": {`);
}
if (!Array.isArray(manifest.idempotencyRequiredOperations) || manifest.idempotencyRequiredOperations.length === 0) {
  problems.push('manifest has no required-idempotency operations');
}
expectContains('generated/operations.ts', 'idempotencyKeyRequired: true');
const spec = JSON.parse(readFileSync(join(ROOT, 'docs', 'openapi.json'), 'utf8'));
if (spec.openapi !== '3.1.0') problems.push(`docs/openapi.json openapi = ${spec.openapi ?? 'missing'}, want 3.1.0`);
if (spec.swagger || spec.definitions) problems.push('docs/openapi.json still carries Swagger 2.0 top-level fields');
if (!spec.components?.schemas || Object.keys(spec.components.schemas).length === 0) {
  problems.push('docs/openapi.json is missing components.schemas');
}
const specSchemaNames = new Set(Object.keys(spec.components?.schemas ?? {}));
for (const name of specSchemaNames) {
  if (name.includes('.') || !/^[A-Z][A-Za-z0-9]*$/.test(name)) {
    problems.push(`docs/openapi.json has non-canonical component schema name: ${name}`);
  }
}
const checkSchemaRefs = (node) => {
  if (!node || typeof node !== 'object') return;
  if (typeof node.$ref === 'string' && node.$ref.startsWith('#/components/schemas/')) {
    const target = node.$ref.slice('#/components/schemas/'.length);
    if (!specSchemaNames.has(target)) {
      problems.push(`docs/openapi.json has dangling schema ref: ${node.$ref}`);
    }
  }
  for (const value of Object.values(node)) checkSchemaRefs(value);
};
checkSchemaRefs(spec);
const registry = spec['x-error-registry'];
if (!registry || registry.version !== manifest.errorRegistryVersion) {
  problems.push('x-error-registry version missing or mismatched with generated manifest');
}
if (Array.isArray(registry?.codes) && registry.codes.length !== manifest.errorCodeCount) {
  problems.push('x-error-registry code count drifted from generated manifest');
}
const idemRoutes = spec['x-idempotency-registry']?.routes;
if (!Array.isArray(idemRoutes)) {
  problems.push('docs/openapi.json is missing x-idempotency-registry.routes');
} else {
  for (const route of idemRoutes) {
    const op = spec.paths?.[route.path]?.[String(route.method).toLowerCase()];
    if (!op) {
      problems.push(`idempotency registry route missing from openapi paths: ${route.method} ${route.path}`);
      continue;
    }
    const header = (op.parameters ?? []).find((param) => param?.in === 'header' && param?.name === 'Idempotency-Key');
    if (!header) problems.push(`missing Idempotency-Key header parameter on ${route.method} ${route.path}`);
    else if (Boolean(header.required) !== Boolean(route.required)) {
      problems.push(`Idempotency-Key required mismatch on ${route.method} ${route.path}`);
    }
  }
}
// Every request body and response schema must use OpenAPI 3.1 content maps,
// never Swagger 2.0 top-level `schema`/`definitions`.
for (const [path, item] of Object.entries(spec.paths ?? {})) {
  for (const [method, op] of Object.entries(item ?? {})) {
    if (!op || typeof op !== 'object') continue;
    const params = Array.isArray(op.parameters) ? op.parameters : [];
    if (params.some((param) => param?.in === 'body')) {
      problems.push(`Swagger 2.0 body parameter remains on ${method.toUpperCase()} ${path}`);
    }
    for (const [code, response] of Object.entries(op.responses ?? {})) {
      if (response && typeof response === 'object' && 'schema' in response) {
        problems.push(`Swagger 2.0 response schema remains on ${method.toUpperCase()} ${path} ${code}`);
      }
    }
  }
}

// No synthesized/untyped route may remain (except the documented WebSocket 101 upgrade).
for (const [path, item] of Object.entries(spec.paths ?? {})) {
  for (const [method, op] of Object.entries(item ?? {})) {
    if (!op || typeof op !== 'object') continue;
    if (/^(GET|POST|PUT|DELETE|PATCH) \/api/.test(String(op.summary ?? ''))) {
      problems.push(`synthesized summary remains on ${method.toUpperCase()} ${path}`);
    }
    if (path === '/ws') continue;
    const success = Object.entries(op.responses ?? {}).find(([code]) => /^2\d\d$/.test(code));
    const noContent = success && success[0] === '204';
    const successSchema = success && Object.values(success[1]?.content ?? {}).some((media) => media?.schema);
    if (!success || (!noContent && !successSchema)) {
      problems.push(`success response missing content schema on ${method.toUpperCase()} ${path}`);
    }
  }
}

if (manifest.operationCount < 70) problems.push('unexpectedly few generated operations');
if (!manifest.knownGaps.some((gap) => gap.id === 'money-units')) problems.push('manifest lost the money-unit gap');
if (!manifest.knownGaps.some((gap) => gap.id === 'money-units' && gap.detail.includes('receipt.breakdown'))) {
  problems.push('manifest money-unit gap lost the receipt.breakdown minor-unit note');
}

if (problems.length > 0) {
  for (const problem of problems) console.error(`api:check: ${problem}`);
  process.exitCode = 1;
} else {
  console.log(`api:check: OK — ${manifest.operationCount} operations, ${manifest.definitionCount} schemas, ${manifest.errorCodeCount} error codes, ${manifest.idempotencyRequiredOperations.length} required-idempotency ops, contract fields present`);
}
