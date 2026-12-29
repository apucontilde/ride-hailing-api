# Production readiness checklist

Standalone owner-facing checklist for shipping the ride-hailing API and Expo rider/driver apps to
production. It is linked from the three domain `STATUS.md` files; it is **not** an open plan file.
Update status inline as items land and keep links to the authoritative domain plans/`STATUS.md`
evidence.

Status legend: **Landed** (present and verified), **Partial** (foundation landed, production work
remains), **Open** (not started), **Deferred** (deliberately waiting on data/product decision),
**External** (depends on a vendor/account/operator action).

| Area | Owner | Status | Production requirement / evidence |
| --- | --- | --- | --- |
| **Payments — provider adapter** | API + Finance/Platform | **Open** | Implement a real payment-provider adapter behind the existing payment-domain seams (charge attempts, webhooks/signature verification, refunds, disputes, reconciliation, settlement/vendor report formats, idempotency + late-failure recovery). `PaymentProviderAdapter` + the payment-domain repository are the sole charge path (the legacy charge-only processor seam is removed). A nil adapter leaves `payment_status=pending` honestly; `503 PAYMENT_UNAVAILABLE` is non-retryable. Evidence: `api_plans/STATUS.md` `[payments]`. |
| **Payments — cancellation-fee capture/retry** | API + Apps | **API + app UX landed; rollout deferred** | API stage 01 landed: cancellation options preview, configured-processor fee capture/retry/decline honesty, migration `047` per-payment active attempts, and explicit rider fee-attempt route (`api_plans/STATUS.md` `[rides]`). Rider/driver cancellation sheets, result/receipt/history UX and driver-safe disclosure landed (`rider_app_plans/STATUS.md` `[cancel]`, `driver_app_plans/STATUS.md` `[cancel]`). Remaining: production policy seeding/rollout remains a product decision. |
| **Payments — ops reconciliation** | API + Finance | **Partial** | Reconciliation/webhooks/disputes/refund APIs and ledger landed; production needs provider credentials, scheduled reconciliation jobs/runbook, vendor settlement import, alerting on unmatched/aged pending payments. |
| **Push notifications** | API + Rider/Driver + Platform | **Open** | Real FCM/APNs/web providers behind `push.Provider`/`MultiProvider`, real token acquisition/refresh, delivery receipts, retry and observability. Evidence/plan: `api_plans/STATUS.md` `[push]` and open plan `[push]_production_provider.md`. |
| **Observability — external export** | Platform/API | **Partial** | Structured logs, in-process metrics/tracing, `/metrics`, audit logs and trace propagation landed; external OTel SDK/OTLP exporter, log shipping, dashboards and pager alerts remain. Evidence: `docs/observability-and-audit.md`, `api_plans/STATUS.md` `[observability]`. |
| **Observability — alert runbooks** | Platform/API | **Partial** | Documented metric/label/alert contracts exist; provision real monitors for 5xx/latency, payment failure/pending age, outbox lag, rate-limit store errors, WS/state-store degradation, DB pool saturation; link to on-call runbooks. |
| **Identity — admin/support provisioning** | API + Security | **Open** | Admin/support accounts are JWT-role/database provisioned (no provisioning API); production needs an audited provisioning/rotation/deprovisioning procedure or minimal admin API, separate operator accounts (no shared credentials), and scope review. Evidence: `RIDER_API_GUIDE.md` `## Admin and Support Operations`. |
| **Security — secrets & transport** | Platform + Security | **Open** | Externalized secret management for DB/JWT/webhook/provider keys, key rotation/revocation drills, TLS termination/reverse-proxy config, CORS allowlist (replace `AllowAllOrigins`), HSTS, request-size/timeout limits, dependency/SAST scanning. |
| **Security — privacy & retention** | API + Security/Product | **Partial** | Authz/hidden-404/audit redaction landed; define PII retention/deletion SLAs, audit-log retention/export access, data-processing/consent policy, and log redaction verification in production. |
| **Data — Postgres operations** | Platform/DBA | **Partial** | Migration runner is append-only/self-healing; production needs managed Postgres/PostGIS with backups/PITR, restore drills, connection/pool budget sizing, disk/capacity alerts, least-privilege app role (no superuser/pgRouting dependency on default path), and a migration rollout/rollback runbook. |
| **Data — routing/fare seeding** | API + Platform | **Partial** | Region/fare cards (`make seed-fares`), places, OSM road import, elevation backfill and routing cache restart procedures exist; production needs per-region import/seed runbook, data freshness checks, and confirmation that `make import-elevation` follows every road re-import. |
| **Routing — elevation duration model** | API + Data | **Deferred** | Blocked on real completed-ride/probe calibration data (`api_plans/[elevation]_duration_calibration_data.md`); current duration remains distance/11 m/s. Do not invent constants. |
| **Routing — Valle Central** | API + Data | **Deferred** | Open input: confirmed Central Valley basin polygon/import (`api_plans/[routing]_valle_central.md`). Native A* is permanent default; pgRouting stays global-flag opt-in and needs its extension installed per opted-in datasource. |
| **Shared state — multi-instance** | Platform/API | **Partial** | `STATE_BACKEND=postgres` provides shared rate limits, leases, WS presence and LISTEN/NOTIFY fan-out; production must choose memory vs postgres explicitly, size Postgres for state traffic, and verify failover/lease behavior under multiple replicas. Only `memory`/`postgres` are accepted (unset defaults to `memory`; invalid values fail startup). Migrate retired aliases before upgrade: `shared` → `postgres`, `single`/`single-instance` → `memory`. Redis is not a dependency. |
| **Contract — OpenAPI/client gates** | API + Apps | **Landed** | Canonical OpenAPI 3.1 `docs/openapi.{json,yaml}`, generated client/Zod schemas, error registry, required-idempotency registry, request-fingerprint conflicts and `npm run api:check`; keep these gates in CI. |
| **Contract — release/deprecation policy** | API + Apps + Product | **Open** | Define API version/deprecation windows, additive-field/client-rollout policy, and compatibility ownership for new mobile releases. No legacy pagination exception: all list endpoints (promotions/admin plus history/ratings) use the shared cursor contract; `page`/`per_page` are rejected with `422 VALIDATION_ERROR` and both apps consume `limit`/`cursor` with `has_more`/`next_cursor`. |
| **CI/CD & release engineering** | Platform | **Open** | Automated CI for Go tests/vet/lint/integration, Expo lint/unit/design/visual/build/`api:check`; protected main/branch workflow, signed Android/iOS release pipelines, EAS/store credentials/signing, staged deployment and rollback. No CI/CD currently wired in-repo. |
| **Mobile release — native gates** | Rider/Driver + Platform | **Partial** | Expo web/static gates and Android location tooling exist; release needs native Windows/emulator Maestro gates as a required pre-release step, iOS verification, store signing/listing, privacy manifests, crash reporting/analytics, and OTA/versioning policy. |
| **Staging/E2E environment** | Platform + QA | **Partial** | `cmd/e2eserver`/Playwright/Maestro harnesses and `scripts/dev-all.sh` exist; production needs a persistent staging environment with seeded regions/fares/accounts, synthetic monitoring, and a release smoke suite. |
| **Product — region policies & promo contract** | Product + API | **Deferred (promo)** | Seed/approve cancellation fee policies per region only after product sign-off (default currently free/no policies); pre-booking promo code on estimates/ride creation is deferred (`api_plans/[promotions]_rider_promotions.md`, owner decision 2026-12-29); review refund/dispute/cancellation-fee UX. |
| **Operations — support/admin tooling** | API + Support | **Partial** | Admin/support APIs and audit stream landed; production needs operator onboarding, support runbooks (lost ride/payment stuck/refund/dispute/cancellation escalation), rate-limit and outbox DLQ handling procedures, and secret-free support diagnostics. |
| **Stubbed features — explicit scope** | API + Product | **Open** | Driver documents/vehicle, heatmap/isochrone, driver queue/rider-info stubs remain placeholders; either implement behind plans or remove/hide from production surfaces before launch. Evidence: `api_plans/STATUS.md` known gaps. |

## Launch gate checklist (condensed)

- [ ] Real payment processor + cancellation-fee capture/retry + reconciliation runbook verified.
- [ ] Real push provider and token lifecycle verified on physical devices.
- [ ] OTLP/log shipping, dashboards and pager alerts live.
- [ ] Managed Postgres/PostGIS backups, PITR and restore drill completed; least-privilege role.
- [ ] Secrets manager, TLS/reverse proxy, CORS allowlist, key rotation and vulnerability scanning.
- [ ] Admin/support accounts provisioned with audited lifecycle and support runbooks.
- [ ] Regions/fares/places/road/elevation import + cache-restart runbook executed in staging.
- [ ] CI/CD, signed mobile releases, staging smoke suite and rollback plan approved.
- [ ] Deferred items (elevation duration calibration, Valle Central basin) explicitly accepted as
      non-blocking for the target launch scope; stubs hidden/removed.
