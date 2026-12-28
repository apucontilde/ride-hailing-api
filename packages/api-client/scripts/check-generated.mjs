#!/usr/bin/env node
// Dependency-free guard for the generated client: catches stale output,
// hand-edits, and regressions in the error / additive-field contract.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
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
const specHash = sha256(readFileSync(join(ROOT, 'docs', 'swagger.json'), 'utf8'));
const overlayHash = sha256(readFileSync(join(HERE, '..', 'src', 'generation', 'overlays.mjs'), 'utf8'));
if (manifest.sourceSha256 !== specHash) problems.push('docs/swagger.json changed since generation');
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

// Error contract, additive routing/price fields, and money units.
expectContains('generated/schemas.ts', 'export const errorResponseSchema = HandlerErrorResponseSchema;');
expectContains('generated/errors.ts', 'export const ERROR_REGISTRY = {');
expectContains('generated/errors.ts', '"PAYMENT_UNAVAILABLE": {');
expectContains('generated/errors.ts', 'retryable: false');
expectContains('generated/errors.ts', 'export function isRetryableErrorCode');
expectContains('generated/schemas.ts', '"is_estimate": z.boolean().optional()');
expectContains('generated/schemas.ts', '"legs": z.array(HandlerEstimateLegSchema).optional()');
// model.Ride.FareCurrency is a *string: legacy rides carry JSON null here.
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
expectContains('client.ts', 'errorResponseSchema.safeParse(body)');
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
const spec = JSON.parse(readFileSync(join(ROOT, 'docs', 'swagger.json'), 'utf8'));
if (spec.openapi !== '3.1.0') problems.push(`docs/swagger.json openapi = ${spec.openapi ?? 'missing'}, want 3.1.0`);
if (spec.swagger || spec.definitions) problems.push('docs/swagger.json still carries Swagger 2.0 top-level fields');
if (!spec.components?.schemas || Object.keys(spec.components.schemas).length === 0) {
  problems.push('docs/swagger.json is missing components.schemas');
}
const registry = spec['x-error-registry'];
if (!registry || registry.version !== manifest.errorRegistryVersion) {
  problems.push('x-error-registry version missing or mismatched with generated manifest');
}
if (Array.isArray(registry?.codes) && registry.codes.length !== manifest.errorCodeCount) {
  problems.push('x-error-registry code count drifted from generated manifest');
}
const idemRoutes = spec['x-idempotency-registry']?.routes;
if (!Array.isArray(idemRoutes)) {
  problems.push('docs/swagger.json is missing x-idempotency-registry.routes');
} else {
  for (const route of idemRoutes) {
    const op = spec.paths?.[route.path]?.[String(route.method).toLowerCase()];
    if (!op) {
      problems.push(`idempotency registry route missing from swagger paths: ${route.method} ${route.path}`);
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
