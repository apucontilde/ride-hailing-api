---
tag: payments
status: open
depends_on: ["02_[payments]_payment_security_correctness.md"]
---

# API: Payment contract sync (stage 03)

## Goal

Close open API issues **#36, #37, #38, #39** and bring the public HTTP contract, OpenAPI, generated
client, and guide in sync with the finalized pre-release design. Nothing here should preserve
obsolete stub shapes: the payment/ride API is unreleased.

## Scope boundary (parallelization)

- **Owns:** route renames, handler annotations/DTOs, OpenAPI generation, generated client/overlays,
  `RIDER_API_GUIDE.md`, error-code docs, and client retryability behavior. Runs **after** stages
  01–02 (and after `01_[routing]_pgrouting_opt_in.md` if version/route config edits overlap; keep
  routing-engine files untouched otherwise).
- Does not edit persistence/locking logic owned by stage 01 or plan/status cleanup owned by stage 04.
- **Cross-plan:** payment contract changes follow the broad contract rules in
  `[contract]_openapi_errors_and_idempotency.md`; if that plan lands first, reuse its annotations/
  error-registry/idempotency conventions; otherwise stage 03 must not create conflicting conventions.

## Final route/status contract

- `PUT /api/v1/rides/:id/payment`
  - Body: `{"payment_method_id": "<uuid>" | null}`.
  - `null` unlinks the method on an allowed ride; no default-method concept.
  - Allowed for open statuses and completed non-paid rides per stage 02; closed/paid rides →
    `409 CONFLICT`; malformed/missing field → `422 VALIDATION_ERROR`; foreign/unknown method →
    `404 NOT_FOUND`.
  - Replaces `PUT /api/v1/rides/:id/payment-method` (remove old route).
- `POST /api/v1/rides/:id/payment/attempts`
  - Explicit retry/attempt creation; each call claims/creates a new attempt (stage 01/02 service).
  - No request body required; honor the existing `Idempotency-Key` middleware semantics.
  - Returns `200` with the ride outcome (selected decision): `payment_status=failed` plus public
    failure code on a decline; `paid` on success; `409 CONFLICT` if not allowed/in progress;
    `503 PAYMENT_UNAVAILABLE` when no processor is configured; `500 INTERNAL` for write failures.
  - Replaces `POST /api/v1/rides/:id/payment/retry` (remove old route).
- `POST /api/v1/rides/:id/tip`
  - Returns `201 Created` on first creation and `200 OK` on idempotent replay (update repository
    result/handler to distinguish created vs replayed).
  - Keep the existing body `{amount, payment_method_id?}` and `Idempotency-Key` middleware.
- No new WebSocket events for payment-method changes/retries (HTTP response only). Completion
  `ride.updated` continues to carry additive `payment_status`.

## Swagger / generated client / guide

1. Add real Swagger annotations and explicit request/response DTOs for every handler in
   `internal/handler/rider_services.go` and `internal/handler/tip.go` (list/create/delete payment
   methods, preferences get/put, tip). Remove the stale `StubPayment` annotations for those routes
   (including the duplicate `/rider/me/preferences [get]` annotation in `platform.go`).
2. Document `POST /rider/payment-methods` with `201 Created` + response schema; add error responses
   where applicable.
3. Update `docs/swagger.json` / `docs/swagger.yaml` through the normal pipeline:
   `swag init` then `go run ./cmd/openapi docs/swagger.json`. Never hand-edit generated output.
4. Add/adjust `packages/api-client` generation overlays and shared code:
   - nullable `payment_method_id` on ride-create and `PUT /payment` bodies;
   - required UUID/body shape for `PUT /rides/:id/payment`;
   - `payment_status` enum (`pending`, `paid`, `failed`);
   - typed receipt `tip_amount` (additive optional field; still omit when no tip);
   - typed `PaymentMethod`, `RideTip`, preferences response, payment-attempt/retry response;
   - `payment_status` on `packages/api-client/src/ws.ts` `RideUpdatedMessage` if exposed there.
5. Update `RIDER_API_GUIDE.md` completely:
   - remove stale stub claims (places geocode/details, social login, tips, etc.);
   - document new payment routes, unlink/null semantics, tip `201`/`200`, `PAYMENT_UNAVAILABLE`
     non-retryable semantics, receipt `tip_amount`, and WebSocket `payment_status`;
   - document error codes in the `## Errors` table.
6. Update `packages/api-client/src/client.ts` `ApiError.isRetryable` (or the shared error helper) so
   `PAYMENT_UNAVAILABLE` is explicitly non-retryable even though it is 503; add a contract test.
7. Regenerate `references` with `npm run api:generate` and verify `npm run api:check` passes.

## Acceptance criteria

- OpenAPI operation IDs, request bodies, response schemas, required/nullable fields, and status
  codes match the Go handlers and the guide.
- Old payment route names no longer exist; generated client calls compile for every new body/field;
  `PAYMENT_UNAVAILABLE` is documented and non-retryable in the shared client.
- `npm run api:check`, client unit tests, and Go handler/router tests pass.

## Verification

```bash
go test -count=1 ./...
go vet ./...
# regenerate spec from annotations + route reconciliation:
swag init -g cmd/server/main.go --parseInternal --output docs --outputTypes json --quiet
go run ./cmd/openapi docs/swagger.json
npm run api:generate
npm run api:check
npm run lint && npm run test:unit
```
