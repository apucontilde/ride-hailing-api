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
expectContains('generated/operations.ts', 'errorStatuses: [404, 500]');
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
expectContains('client.ts', 'this.status >= 500 || this.status === 429');
expectContains('money.ts', 'cents / 100');
expectContains('ws.ts', 'etaSeconds !== 300');

if (manifest.operationCount < 70) problems.push('unexpectedly few generated operations');
if (!manifest.knownGaps.some((gap) => gap.id === 'money-units')) problems.push('manifest lost the money-unit gap');
if (!manifest.knownGaps.some((gap) => gap.id === 'money-units' && gap.detail.includes('receipt.breakdown'))) {
  problems.push('manifest money-unit gap lost the receipt.breakdown minor-unit note');
}

if (problems.length > 0) {
  for (const problem of problems) console.error(`api:check: ${problem}`);
  process.exitCode = 1;
} else {
  console.log(`api:check: OK — ${manifest.operationCount} operations, ${manifest.definitionCount} schemas, contract fields present`);
}
