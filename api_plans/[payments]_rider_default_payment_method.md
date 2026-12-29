---
tag: payments
depends_on: ["landed [payments] rider payment-method metadata + ride payment recovery (api_plans/STATUS.md)", "landed [consistency] optimistic concurrency + outbox (api_plans/STATUS.md)", "landed [contract] OpenAPI 3.1 + idempotency registry (api_plans/STATUS.md)"]
status: open
---

# API: rider default payment method (chain head)

> **Unnumbered chain head.** Its prerequisites are landed capabilities, so it names no
> open plan. The rider-app half is
> `rider_app_plans/01_[payments]_rider_payments_menu.md`.

## Goal

Let a rider explicitly choose one of their saved payment methods as the **default**, persisted
server-side and exposed on the payment-method reads so the rider app can mark it and preselect it
for new ride requests.

Today (`api_plans/STATUS.md` `[payments]`) `rider_payment_methods` stores only safe display
metadata and supports rider-scoped list/create/delete (`internal/model/rider_services.go`,
`internal/repository/payment_method_repo.go`, `internal/handler/rider_services.go`,
`internal/router/router.go`). There is no default flag and ride payment updates explicitly say
"there is no default method" (`internal/service/payment.go:118`). The rider app manages methods
inside the Profile screen (`apps/rider/src/features/profile/ProfileScreen.tsx:326`) and the
request screen starts with no selected method (`apps/rider/App.tsx:177`).

## Locked product decisions

1. **One default per rider, server-owned.** A rider may have zero or one default method. The
   database enforces at most one default per rider; the API never returns two defaults.
2. **No implicit default.** Adding a method does not make it default. Deleting the default
   method leaves the rider with **no** default (no automatic promotion/substitution). Choosing a
   default is always an explicit rider action. Existing rows start with `is_default = false`.
3. **Default is a preference, not a silent booking fallback.** `POST /api/v1/rides` keeps its
   explicit optional `payment_method_id` contract; the server does **not** substitute the default
   when the client omits the field. The rider app reads the default and preselects it in the
   request UI, where the rider can still choose "No payment method". `PUT /api/v1/rides/:id/payment`
   with `null` still unlinks and does not fall back to the default.
4. **Deleting a method keeps existing money-safety rules.** Active rides and
   pending/failed-payment references still answer `409 CONFLICT`; a settled method can be deleted
   (including if default) and the default flag disappears with the row.
5. **Safe metadata only.** No PAN/CVV/provider token fields are added; default state is a single
   boolean on the existing safe projection.

## Schema and model

- Add migration `049_rider_payment_method_default.up.sql` (migration order locked 2026-12-29:
  048 stop progress, 049 payments, 050 driver vehicles — never reuse a prefix; coordinate with
  `api_plans/[rides]_pending_stop_progress.md` and
  `api_plans/[vehicles]_driver_vehicle_details.md`)
  - `ALTER TABLE rider_payment_methods ADD COLUMN is_default BOOLEAN NOT NULL DEFAULT FALSE;`
  - `CREATE UNIQUE INDEX ux_rider_payment_methods_one_default ON rider_payment_methods(rider_id) WHERE is_default;`
  - Fresh-start schema policy: append-only migration, no legacy backfill/promotion; existing rows
    remain non-default until the rider chooses.
- `model.PaymentMethod` (`internal/model/rider_services.go`) gains
  `IsDefault bool \`db:"is_default" json:"is_default"\``. Every existing list/create response
  includes it additively; create always returns `false`.
- `PaymentMethodRepository` (`internal/repository/payment_method_repo.go`) adds:
  - `SetDefaultPaymentMethod(riderID, id string) (*model.PaymentMethod, error)` — returns the
    owned method with `is_default: true`.
  - Shared columns/selects include `is_default`; list ordering stays newest-first
    (`ORDER BY created_at DESC, id DESC`) so existing order expectations do not change.

## Transaction and concurrency contract

`SetDefaultPaymentMethod` owns one transaction:

1. Serialize per-rider default mutations by locking the rider row
   (`SELECT user_id FROM riders WHERE user_id = $1 FOR UPDATE`) **before** touching payment-method
   rows. `DeletePaymentMethod` takes the same rider lock first (before its existing method
   `FOR UPDATE`) so concurrent delete-vs-set-default cannot race or deadlock. Keep the existing
   lock order documented in the repo.
2. Load the target method scoped by `(rider_id, id)`; unknown/foreign ids return
   `repository.ErrNotFound` (hidden as 404).
3. Clear the previous default for that rider and set the target row's `is_default = TRUE`;
   increment the `version` column on every row whose `is_default` changes (the demoted previous
   default and the promoted target) as server-side change tracking. The route requires **no**
   `expected_version`/CAS input and never returns a 409 for a stale version — default selection
   is last-write-wins, serialized by the rider lock, and guarded by the partial unique index. If
   the target is already the sole default, return the current method as an idempotent no-op
   without another version bump. Repeat calls for the same target succeed idempotently with no
   error.
4. Return the updated method. Any SQL failure uses `wrapDB` and maps through the standard error
   envelope (`500 INTERNAL`, cause attached server-side only).

A method cannot be defaulted after it was deleted (404). There is no cross-rider effect.

## HTTP contract

Add to the rider group (`internal/router/router.go`, with the existing rider role middleware):

- `PUT /api/v1/rider/payment-methods/{id}/default`
  - No body endpoint: an absent/empty body is accepted; **any non-empty body is rejected with
    `400 BAD_REQUEST`** using the standard error envelope (including malformed JSON or `{}`).
  - `idempotencyMw` enabled; add the route to `internal/apicontract/idempotency.go` as a
    **required** payment-method mutation (same category as create/delete), so the generated
    client sends one `Idempotency-Key` per explicit default action and replays the stored result.
  - Auth: authenticated rider self only (`authz.CanAccessRiderSelf` plus ownership through
    `FindByRiderAndID` and `authz.CanManagePaymentMethod`); another rider's id is
    indistinguishable from unknown (`404 NOT_FOUND`), non-rider gets `403`.
  - Invalid UUID path → `422 VALIDATION_ERROR` naming `payment method id`.
  - Success `200`:
    ```json
    {
      "message": "default payment method updated",
      "payment_method": {
        "id": "…", "method_type": "card", "brand": "visa", "last4": "4242",
        "exp_month": 12, "exp_year": 2030, "created_at": "…", "is_default": true
      }
    }
    ```
  - Repeating the same request returns `200` with the same method (idempotent even without a
    key replay; an already-default target is a no-op); setting a different owned method
    atomically moves the default and bumps version on the rows whose default flag changed.
  - Audit hooks follow the existing payment-method actions (`payment_method.default` success /
    denied / failure, non-sensitive metadata only).
- `GET /api/v1/rider/payment-methods` keeps its `{payment_methods: [...]}` envelope and adds
  `is_default` per item.
- `POST /api/v1/rider/payment-methods` creates `is_default: false`; `DELETE` removes the row and
  therefore any default flag, with existing `409`/`404` semantics unchanged.
- Update the stale "there is no default method" comments/descriptions in
  `internal/service/payment.go` and ride-payment handler/docs to say that unlinking does not
  fall back to the rider default (the default still exists as a preference, but ride creation
  remains explicit).

## Contract sync and docs

- Add real swag annotations/DTOs for the new route and `is_default` field; regenerate
  `docs/openapi.{json,yaml}` through `swag init` + `cmd/openapi`; regenerate the generated client
  with `npm run api:generate`; update `RIDER_API_GUIDE.md` (payment methods section, error
  behavior, idempotency route list, default preference semantics); keep `npm run api:check`
  green. Do not hand-edit generated files.
- Keep all existing payment-method routes/selectors/response keys stable; `is_default` is purely
  additive.

## Tests and acceptance criteria

- Unit/handler contract tests:
  - default UUID/404/422/403/500 envelopes; `is_default` present on list/create responses;
  - idempotency required-key behavior and replay for `PUT .../default`;
  - deleting default returns success and subsequent list has no default; deleting an in-use
    method still returns `409`.
- DB-backed integration tests (`internal/repository/payment_method_integration_test.go` or the
  existing payment integration suite):
  - setting default A then default B leaves exactly one default (B), A false, and increments
    version on both changed rows;
  - repeat set-default is idempotent and leaves an already-default method/version unchanged;
    another rider's method/missing id returns not found;
  - deleting the default clears the flag; concurrent set-default and delete serialize without
    unique-index violations or a deleted default;
  - unique partial index rejects a direct second default insert/update;
  - list stays rider-scoped and newest-first.
- Update existing fixtures/mocks implementing `PaymentMethodRepository` so `make test`,
  `go vet ./...`, `make lint`, and the DB-backed integration suite stay green.
- Update `docs/openapi.*` + generated client and verify `npm run api:check`; update
  `internal/apicontract` route/authz tests if they enumerate payment-method routes.

## Out of scope

- Real card vault/tokenization or provider charges; auto-charging the default; default
  refund/payout destination; admin/support editing a rider's default; automatic promotion when
  deleting; changing `POST /rides` to infer a method when omitted.
