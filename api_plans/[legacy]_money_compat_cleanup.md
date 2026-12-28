---
tag: legacy
depends_on: []
status: open
---

# API: remove legacy money representation, fare fallbacks, and payment seams

Covers owner-selected legacy items:
1. legacy receipt float fields alongside integer `receipt.breakdown`;
2. pre-043 legacy ride zero-tax/fee breakdown derivation + pre-019 missing-currency USD fallback;
3. `rides.cancellation_fee` float mirror;
4. `ride_tips.amount` float mirror + `legacy:*` payment/ledger backfill keys;
5. legacy charge-only `PaymentProcessor` seam and nil payment-domain repository attempt-only path.

## 1. Receipt: integer minor units only

- Remove legacy major-unit float receipt fields (`base_fare`, `distance_fare`, `time_fare`,
  `total`, `tip_amount`) from `RideReceiptResponse` / `RideReceiptCancellation` where duplicated,
  keeping `receipt.breakdown` (currency, minor_unit_exponent, integer components, lines, tax/fee,
  discount, tip, grand_total) and non-money metadata.
- Migrate rider/driver receipt screens and helpers (`apps/rider/src/features/ride/ReceiptScreen.tsx`,
  `receiptBreakdown.ts`, `apps/rider/src/features/payments/*`, `apps/driver/src/features/payment/*`,
  `apps/driver/src/core/receipt.ts`) to format minor units with `minor_unit_exponent`/currency;
  update `packages/api-client` generated schema, contract tests, test-kit fixtures/e2e assertions,
  `RIDER_API_GUIDE.md`, OpenAPI. No client may read the removed float fields.

## 2. Remove legacy ride fare fallback logic

- `internal/service/fare.go`, `internal/service/promotion.go`, `internal/repository/promotion_repo.go`,
  `internal/handler/ride.go`, `internal/handler/responses.go`: remove `deriveLegacyFareBreakdown`
  and receipt-boundary synthesis of zero-tax/fee breakdowns for pre-043 rides, and remove the
  pre-019 missing-`fare_currency` → `USD` default.
- Add an append-only data audit/backfill migration strategy for existing pre-043/pre-019 rides
  (snapshot a reconciling integer breakdown/currency where defensible from stored booking data);
  rides that cannot be priced must fail closed with the documented internal/validation envelope
  rather than fabricating USD or zero tax/fees. Coordinate with `FareTaxFeeRule`/fare history
  snapshots and promotion redemption paths.
- Replace legacy-ride compatibility tests with backfill/fail-closed coverage and update docs.

## 3. Remove `rides.cancellation_fee` float mirror

- Stop reading/writing `Ride.CancellationFee` / `rides.cancellation_fee`; make
  `cancellation_fee_cents` (integer minor) the sole fee field on API/DB reads; remove the legacy
  reach in `internal/repository/cancellation_repo.go`, `internal/handler/cancellation.go`,
  `internal/model/ride.go`, OpenAPI/client, rider/driver cancellation/history/receipt code and
  tests. Append a cleanup migration after data verification (preserve migration history).
- Keep receipt cancellation fields sourced from integer cents; update contract/guide examples.

## 4. Remove tip float mirror and legacy ledger backfill keys

- Remove legacy major-unit `ride_tips.amount` from API/model/apps in favor of `amount_cents`
  (and currency) in integer minor units; update `internal/handler/tip.go`,
  `internal/repository/ride_repo.go`/tip persistence, `packages/api-client`, rider tip UI/tests,
  guide/OpenAPI; append cleanup migration for the legacy column after verification.
- Remove runtime `legacy:capture:` backfill branch in `internal/repository/payment_domain_repo.go`
  (migration 035 remains historical SQL); remove/rename legacy payment/attempt/tip backfill
  compatibility code if still reachable, add tests proving new obligations/tips create canonical
  ledger entries only.

## 5. Remove legacy payment seams

- Remove `PaymentProcessor`/`ProviderAdapterProcessor` legacy charge-only bridge from
  `internal/service/payment.go`/`payment_provider.go`; make `PaymentProviderAdapter` (authorize/
  capture/refund/void/status/webhook verification) + payment-domain repository the sole production
  path. Keep honest nil-provider `pending` behavior through an explicit no-op/absent adapter.
- Remove nil-domain attempt-only harness fallback in `PaymentService`; update tests/fakes to wire
  a mock payment-domain repository and adapter, preserve CAS/retry/idempotency semantics; update
  config wiring (`internal/router/router.go`, `cmd/server/main.go`), docs,
  `docs/production-readiness.md` as needed.

## Acceptance / verification

- No API/app/OpenAPI field exposes legacy float money duplicates; integer minor units are the only
  contract and all consumers format via currency/exponent.
- Legacy ride backfill/fail-closed behavior is documented and covered; no fabricated USD/zero
  breakdown on unpriceable rides.
- `cancellation_fee_cents`/`amount_cents` are authoritative only; old mirror/backfill code removed.
- Only the provider-adapter + payment-domain path remains; tests cover pending/failed/retry/CAS.
- Go tests/vet/lint, targeted DB integration, `api:generate`/`api:check`, Expo lint/unit/design/
  build/visual gates pass.
